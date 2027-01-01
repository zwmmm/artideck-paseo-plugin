import path from "node:path";
import { URL } from "node:url";
import { remoteAccessSettings, remoteArtifactRpc, startTunnelRpc, stopTunnelRpc, tunnelStatus } from "./shared/remoteAccess.js";
import { startTailscaleServe } from "./server/tailscaleServe.js";
import { createLocalProbe, createQuickTunnel } from "./server/quickTunnel.js";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { sessionDataRpc, workspaceChanges } from "./shared/contracts.js";
import { browserChanges, browserSettings, defaultArtifactBrowser } from "./shared/browserSettings.js";
import { artifactLinks, realArtideckBridge } from "./server/realArtideckBridge.js";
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
  const openedArtifacts = new Map<string, Set<string>>();
  let disposed = false;
  server.handle(workspaceChanges, async ({ workspaceId }, { paseo, push, signal }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    const ws = workspace.current() || await workspace.refresh();
    if (ws?.projectId == null || signal.aborted) return;
    const stop = watchArtifacts(runtime.getProjectDir(ws), () => {
      void push({ changed: true }).catch((error) => console.error("[Artideck] 推送失败", error));
    });
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => { stop(); resolve(); }, { once: true });
      if (signal.aborted) { stop(); resolve(); }
    });
  });
  server.handle(sessionDataRpc, async ({ agentId, workspaceId }, { paseo }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    const ws = workspace.current() || await workspace.refresh();
    if (ws?.projectId == null) return { artifacts: [] };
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
    const projectDir = runtime.getProjectDir(ws);
    const artifacts = await realArtideckBridge.sessionArtifacts(projectDir, [...texts, ...(openedArtifacts.get(agentId) || [])]);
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
    const local = new URL(await realArtideckBridge.startUrl(runtime.runtimeDir));
    return new URL("/", local).href;
  }));
  server.handle(remoteArtifactRpc, async ({ url }) => {
    const tunneled = await tunnel.resolve(url);
    return { url: tunneled ?? url };
  });
  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => { openedArtifacts.delete(agent.id); });
  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, context) => {
    if (request.purpose !== "interactive" || !request.workspaceId) return;
    // Older hosts omit capabilities. Keep their original tool and prompt delivery.
    const { capabilities } = request as typeof request & {
      capabilities?: { tools?: boolean; disabledTools?: readonly string[]; appendSystemPrompt?: boolean };
    };
    if (capabilities?.tools === false || capabilities?.disabledTools?.includes("artideck")) return;
    const workspace = context.paseo.workspaces.ref(request.workspaceId);
    const ws = workspace.current() || await workspace.refresh();
    if (ws?.projectId == null) return;
    const sessionRuntime = getPrivateRuntime(request.agentId);
    const projectDir = sessionRuntime.getProjectDir(ws);
    const tool = createArtideckTool(sessionRuntime, projectDir, (output) => {
      const urls = openedArtifacts.get(request.agentId) ?? new Set<string>();
      for (const url of artifactLinks(output)) urls.add(url);
      openedArtifacts.set(request.agentId, urls);
    });
    const tools = [...request.tools, tool];
    if (capabilities?.appendSystemPrompt === false) return { ...request, tools };
    return { ...request, tools, appendSystemPrompt: [...(request.appendSystemPrompt || []), artideckInstructions(sessionRuntime, projectDir, request.cwd)] };
  });
  return async () => { disposed = true; stopRuntimeUpdates(); localProbe.close(); tunnel.stop(); await unsubscribeRemote(); removeArchiveHook(); removeOpenHook(); };
}
