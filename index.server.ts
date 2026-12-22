import { createHash } from "node:crypto";
import path from "node:path";
import { URL } from "node:url";
import { remoteAccessSettings, remoteArtifactRpc, startTunnelRpc, stopTunnelRpc, tunnelStatus } from "./shared/remoteAccess.js";
import { startTailscaleServe } from "./server/tailscaleServe.js";
import { createLocalProbe, createQuickTunnel } from "./server/quickTunnel.js";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { sessionDataRpc, workspaceChanges } from "./shared/contracts.js";
import { browserChanges, browserSettings, defaultArtifactBrowser } from "./shared/browserSettings.js";
import { realArtideckBridge, subscriptionProjects } from "./server/realArtideckBridge.js";
import { createMonitorSessions } from "./server/monitorSessions.js";
import { getPrivateRuntime } from "./server/privateRuntime.js";
import { registerRuntimeUpdates } from "./server/runtimeUpdate.js";
import { artideckInstructions, createArtideckTool } from "./server/workflowIntegration.js";
import { watchArtifacts } from "./server/watchArtifacts.js";

export default function contribute(server: PluginServerContext) {
  const preferences = server.registerSettings(browserSettings);
  server.handle(browserChanges, async (_input, { push, signal }) => {
    let changed = false;
    const unsubscribe = preferences.subscribe((state) => {
      changed = true;
      return push({ browser: state.status === "ready" ? state.values.browser : defaultArtifactBrowser });
    });
    try {
      const state = await preferences.read();
      if (!changed) await push({ browser: state.status === "ready" ? state.values.browser : defaultArtifactBrowser });
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      await unsubscribe();
    }
  });
  const runtime = getPrivateRuntime();
  const stopRuntimeUpdates = registerRuntimeUpdates(server, runtime.runtimeDir);
  const remoteSettings = server.registerSettings(remoteAccessSettings);
  const localProbe = createLocalProbe();
  const tunnel = createQuickTunnel(path.join(runtime.runtimeDir, "bin", process.platform === "win32" ? "cloudflared.exe" : "cloudflared"));
  const startTailnet = (target: URL, controller: AbortController) => startTailscaleServe(target, controller);
  let tunnelGeneration = 0;
  const stopTunnel = () => {
    tunnelGeneration++;
    return tunnel.stop();
  };
  const unsubscribeRemote = remoteSettings.subscribe(() => { stopTunnel(); });
  server.handle(stopTunnelRpc, () => ({ stopped: stopTunnel() }));
  server.handle(tunnelStatus, async (_input, { push, signal }) => {
    if (signal.aborted) return;
    const unsubscribe = tunnel.subscribe((active, origin) => {
      void push({ active, origin }).catch((error) => {
        if (!signal.aborted) console.error("[Artideck] 隧道状态推送失败", error);
      });
    });
    try {
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve(), { once: true });
      });
    } finally {
      unsubscribe();
    }
  });
  const monitors = createMonitorSessions(undefined, runtime);
  type Item = { project: string; artifact: string; url: string; pending?: boolean };
  const openedArtifacts = new Map<string, Item[]>();
  const merge = (items: Item[]) => [...new Map(items.map((item) => [JSON.stringify([item.project, item.artifact]), item])).values()];
  const resolveArtifacts = async (project: string, texts: string[], candidates?: ReadonlySet<string>) =>
    (await realArtideckBridge.sessionArtifacts(project, texts, candidates)).map((item) => ({ ...item, project }));
  const bindings = (items: Item[]) => items.map(({ project, artifact }) => ({ project, artifact }));
  let disposed = false;
  server.handle(workspaceChanges, async ({ workspaceId }, { paseo, push, signal }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    const ws = workspace.current() || await workspace.refresh();
    if (!ws) throw new Error("工作区不可用");
    if (signal.aborted) return;
    const stop = watchArtifacts(runtime.getProjectDir(ws), () => {
      void push({ changed: true }).catch((error) => console.error("[Artideck] 推送失败", error));
    });
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => { stop(); resolve(); }, { once: true });
      if (signal.aborted) { stop(); resolve(); }
    });
  });
  const sessionData = async ({ agentId, workspaceId }: { agentId: string; workspaceId: string }, { paseo }: PluginHandlerContext) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    const ws = workspace.current() || await workspace.refresh();
    if (!ws) throw new Error("工作区不可用");
    const agent = paseo.agents.ref(agentId);
    const snapshot = agent.current() || (await agent.refresh())?.agent;
    if (!snapshot || snapshot.workspaceId !== workspaceId) throw new Error("会话不属于当前工作区");
    const texts: string[] = [];
    let cursor: { epoch: string; seq: number } | undefined;
    do {
      const page = await agent.timeline.refetch({ direction: cursor ? "before" : "tail", cursor, limit: 200 });
      for (const entry of page.entries) {
        if (entry.item.type === "assistant_message") texts.push(entry.item.text);
      }
      cursor = page.hasOlder && page.startCursor ? page.startCursor : undefined;
    } while (cursor);
    const projects = new Map<string, Set<string> | undefined>();
    if (!openedArtifacts.has(agentId)) {
      for (const [project, items] of await subscriptionProjects(runtime.serverHome, agentId)) projects.set(project, items);
    }
    projects.set(runtime.getProjectDir(ws), undefined);
    const cwd = ws.workspaceDirectory || ws.projectRootPath;
    if (cwd) projects.set(runtime.legacyProjectDir(cwd), undefined);
    const opened = openedArtifacts.get(agentId) || [];
    for (const item of opened) {
      if (!projects.has(item.project)) projects.set(item.project, new Set());
      projects.get(item.project)?.add(item.artifact);
    }
    const resolved = await Promise.all([...projects].map(async ([project, candidates]) => {
      const previous = opened.filter((item) => item.project === project);
      try {
        return await resolveArtifacts(project, [...texts, ...previous.map((item) => item.url)], candidates);
      } catch (error) {
        const id = createHash("sha256").update(project).digest("hex").slice(0, 12);
        console.error(`[Artideck] 工件读取失败 project=${id} error=${error instanceof Error ? error.name : "unknown"}`);
        return previous;
      }
    }));
    const concurrent = (openedArtifacts.get(agentId) || []).filter((item) => !opened.includes(item));
    const artifacts = merge([...resolved.flat(), ...concurrent]);
    if (!disposed) {
      openedArtifacts.set(agentId, artifacts);
      monitors.bind(agentId, workspaceId, bindings(artifacts), paseo);
    }
    return { artifacts: artifacts.filter((item) => !item.pending).map(({ artifact, url }) => ({ artifact, url })) };
  };
  server.handle(sessionDataRpc, async (input, context) => {
    const { artifacts } = await sessionData(input, context);
    return artifacts.length ? { artifacts, localProbe: await localProbe.url() } : { artifacts };
  });
  async function openTunnel(resolveUrl: () => Promise<string>) {
    const generation = tunnelGeneration;
    const settings = await remoteSettings.read();
    if (settings.status !== "ready" || (settings.values.method !== "tailscale" && !settings.values.password)) {
      throw new Error("请先在插件的「远程访问」里设置访问密码。");
    }
    const url = await resolveUrl();
    if (disposed || generation !== tunnelGeneration) throw new Error("Artideck tunnel was closed. Open it again to start a new tunnel.");
    const { method, password } = settings.values;
    return { url: await tunnel.open(url, method === "tailscale" ? "" : password, method === "tailscale" ? startTailnet : undefined) };
  }
  server.handle(startTunnelRpc, () => openTunnel(async () => {
    const projectDir = runtime.getProjectDir(runtime.runtimeDir);
    const local = new URL(await realArtideckBridge.startUrl(projectDir));
    return new URL("/", local).href;
  }));
  server.handle(remoteArtifactRpc, async ({ url }) => {
    const tunneled = await tunnel.resolve(url);
    return { url: tunneled ?? url };
  });
  const refresh = (agentId: string, workspaceId: string | null, context: PluginHandlerContext) => {
    if (workspaceId && !disposed) void sessionData({ agentId, workspaceId }, context).catch((error) => console.error("[Artideck] monitor 绑定失败", error));
  };
  const removeTurnHook = server.addHook("agent.turn.after", async ({ agent }, context) => { refresh(agent.id, agent.workspaceId, context); });
  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => { monitors.remove(agent.id); openedArtifacts.delete(agent.id); });
  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, context) => {
    if (request.purpose !== "interactive" || !request.workspaceId) return;
    const workspace = context.paseo.workspaces.ref(request.workspaceId);
    const ws = workspace.current() || await workspace.refresh();
    if (!ws) throw new Error("Artideck 工作区不可用");
    const sessionRuntime = getPrivateRuntime();
    const projectDir = sessionRuntime.getProjectDir(ws);
    setTimeout(() => refresh(request.agentId, request.workspaceId, context), 0);
    const tool = createArtideckTool(sessionRuntime, projectDir, async (output, project) => {
      const artifacts = await resolveArtifacts(project, [output]);
      const existing = openedArtifacts.get(request.agentId) || [];
      const merged = merge([...existing, ...artifacts]);
      openedArtifacts.set(request.agentId, merged);
      if (!disposed) monitors.bind(request.agentId, request.workspaceId!, bindings(merged), context.paseo);
    });
    return { ...request, tools: [...request.tools, tool], appendSystemPrompt: [...(request.appendSystemPrompt || []), artideckInstructions(sessionRuntime, projectDir, request.cwd)] };
  });
  return async () => { disposed = true; stopRuntimeUpdates(); localProbe.close(); tunnel.stop(); await unsubscribeRemote(); removeTurnHook(); removeArchiveHook(); removeOpenHook(); monitors.close(); };
}
