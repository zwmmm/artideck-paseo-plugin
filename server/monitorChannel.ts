import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { artifactTypes } from "../shared/artifacts.js";

const artifactPattern = new RegExp(`^(${[...artifactTypes, "preview"].join("|")})/[a-z0-9][a-z0-9-]*$`);

export type MonitorBinding = { project: string; artifact: string };
export type MonitorEvent = MonitorBinding & {
  type: "ryugi-comments" | "ryugi-choices" | "ryugi-answers";
  [key: string]: unknown;
};
type Subscription = MonitorBinding & { host: "paseo"; session: string };
type Options = {
  agentId: string;
  bindings: readonly MonitorBinding[];
  onEvent: (event: MonitorEvent, id: unknown) => Promise<void>;
  onError?: (error: Error) => void;
  socketPath?: string;
  serverHome?: string;
  retryMs?: number;
  subscribe?: (subscription: Subscription) => Promise<void>;
};

function defaultServerHome() {
  const home = os.homedir();
  const store = !fs.existsSync(path.join(home, ".artideck")) && fs.existsSync(path.join(home, ".ryugi"))
    ? path.join(home, ".ryugi")
    : path.join(home, ".artideck");
  return path.join(store, "server");
}

export function monitorSocketPath(serverHome = process.env.RYUGI_SERVER_HOME || defaultServerHome()) {
  if (process.env.RYUGI_HUB_SOCKET) return process.env.RYUGI_HUB_SOCKET;
  const home = path.resolve(serverHome);
  const own = home === defaultServerHome()
    ? ""
    : `-${createHash("sha256").update(home).digest("hex").slice(0, 12)}`;
  return path.join(process.env.RYUGI_RUNTIME_DIR || `/tmp/ryugi-${process.getuid?.() ?? 0}`, `hub${own}.sock`);
}

const invalidSubscription = "needs {host, session, project, artifact}";
const safeReasons = [invalidSubscription, "no such project directory"];

export async function subscribeMonitor(serverHome: string, subscription: Subscription) {
  const info = JSON.parse(await fs.promises.readFile(path.join(serverHome, "server-info"), "utf8"));
  const url = new URL(info.url);
  const key = url.searchParams.get("key") || "";
  url.pathname = "/api/agent/subscribe";
  url.search = "";
  url.searchParams.set("key", key);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ryugi-Project": encodeURIComponent(subscription.project) },
      body: JSON.stringify(subscription),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const reason = safeReasons.find((value) => value === body?.error);
      throw new Error(`Artideck subscription failed: ${response.status}${reason ? " " + reason : ""}`);
    }
  } finally { clearTimeout(timeout); }
}

export function startMonitorChannel(options: Options) {
  const home = path.resolve(options.serverHome || process.env.RYUGI_SERVER_HOME || defaultServerHome());
  const retryMs = options.retryMs ?? 1000;
  const subscribe = options.subscribe || ((subscription: Subscription) => subscribeMonitor(home, subscription));
  let bindings = [...options.bindings];
  let socket: net.Socket | undefined;
  let closed = false;
  let welcomed = false;
  let connectingFailures = 0;
  let deliveryFailures = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let deliveryTimer: ReturnType<typeof setTimeout> | undefined;
  type Attempt = { failures: number; timer?: ReturnType<typeof setTimeout> };
  const subscriptions = new Map<string, Attempt>();
  const resetSubscriptions = () => {
    for (const state of subscriptions.values()) clearTimeout(state.timer);
    subscriptions.clear();
  };
  let processing = false;
  const completed = new Set<string>();
  const queue: Array<{ event: MonitorEvent; id: unknown; token: string }> = [];
  const report = (error: unknown) => options.onError?.(error instanceof Error ? error : new Error(String(error)));
  const bindingKey = (value: MonitorBinding) => JSON.stringify([value.project, value.artifact]);
  const matches = (value: MonitorBinding) => bindings.some((binding) => bindingKey(binding) === bindingKey(value));
  const send = (value: unknown) => {
    if (welcomed && socket && !socket.destroyed) socket.write(`${JSON.stringify(value)}\n`);
  };
  const backoff = (failures: number) => Math.min(retryMs * 2 ** Math.min(failures, 10), 30000);

  const syncSubscriptions = () => {
    if (closed || !welcomed) return;
    const active = new Set(bindings.map(bindingKey));
    for (const [key, state] of subscriptions) {
      if (active.has(key)) continue;
      clearTimeout(state.timer);
      subscriptions.delete(key);
    }
    for (const binding of bindings) {
      const key = bindingKey(binding);
      if (subscriptions.has(key)) continue;
      const state: Attempt = { failures: 0 };
      subscriptions.set(key, state);
      const attempt = async () => {
        try {
          await subscribe({ ...binding, host: "paseo", session: options.agentId });
        } catch (error) {
          if (subscriptions.get(key) !== state) return;
          const message = error instanceof Error ? error.message : "";
          const status = /^Artideck subscription failed: (\d{3})/.exec(message)?.[1];
          const reason = safeReasons.find((value) => message.endsWith(value));
          const rejected = status === "400" && reason === invalidSubscription && binding.artifact.startsWith("verify/");
          if (state.failures === 0 || state.failures === 5 || rejected) {
            const project = createHash("sha256").update(binding.project).digest("hex").slice(0, 12);
            const artifact = artifactPattern.test(binding.artifact) ? binding.artifact.slice(0, 96) : "invalid";
            const detail = status || (error instanceof Error && error.name === "AbortError" ? "timeout" : "transport");
            report(new Error(`Artideck subscription failed: ${detail} ${reason || ""} project=${project} artifact=${artifact} attempt=${state.failures + 1}${rejected ? " retry on reconnect" : ""}`));
          }
          if (!rejected) state.timer = setTimeout(attempt, backoff(state.failures++));
        }
      };
      void attempt();
    }
  };

  const drain = async () => {
    if (closed || processing || deliveryTimer || !queue.length) return;
    processing = true;
    const item = queue[0];
    try {
      await options.onEvent(item.event, item.id);
      completed.add(item.token);
      if (completed.size > 4096) completed.delete(completed.values().next().value!);
      const index = queue.indexOf(item);
      if (index >= 0) queue.splice(index, 1);
      if (!closed) send({ t: "delivered", id: item.id });
      deliveryFailures = 0;
    } catch (error) {
      report(error);
      if (!closed && queue.includes(item)) {
        deliveryTimer = setTimeout(() => {
          deliveryTimer = undefined;
          void drain();
        }, backoff(deliveryFailures++));
      }
    } finally {
      processing = false;
      if (!closed) void drain();
    }
  };

  const close = () => {
    closed = true;
    clearTimeout(reconnectTimer);
    clearTimeout(deliveryTimer);
    resetSubscriptions();
    socket?.destroy();
    queue.length = 0;
  };
  const connect = () => {
    if (closed) return;
    const connection = net.createConnection(options.socketPath || monitorSocketPath(home));
    connection.setEncoding("utf8");
    connection.setTimeout(5000, () => connection.destroy(new Error("Artideck monitor handshake timed out")));
    socket = connection;
    welcomed = false;
    let buffer = "";
    connection.on("connect", () => {
      let version = "";
      try { version = fs.readFileSync(path.join(home, "server-version"), "utf8").trim(); } catch {}
      connection.write(`${JSON.stringify({ t: "hello", protocol: 1, version, host: "paseo", session: options.agentId, agent: "Paseo" })}\n`);
    });
    connection.on("data", (chunk) => {
      buffer += chunk.toString();
      if (buffer.length > 4 * 1024 * 1024) { connection.destroy(new Error("Artideck monitor frame too large")); return; }
      for (let newline = buffer.indexOf("\n"); newline >= 0; newline = buffer.indexOf("\n")) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (!message || typeof message !== "object") continue;
        if (message.t === "welcome") {
          connection.setTimeout(0);
          welcomed = true;
          connectingFailures = 0;
          syncSubscriptions();
        } else if (message.t === "bye" && message.reason === "replaced") {
          close();
        } else if (message.t === "refuse") {
          connection.destroy();
        } else if (message.t === "retract") {
          for (let index = queue.length - 1; index >= 0; index--) {
            const event = queue[index].event;
            if (event.project === message.project && event.artifact === message.artifact && event.type === message.type) queue.splice(index, 1);
          }
        } else if (message.t === "event" && welcomed) {
          const event = message.event;
          if (!event || !["ryugi-comments", "ryugi-choices", "ryugi-answers"].includes(event.type)
            || typeof event.project !== "string" || !path.isAbsolute(event.project)
            || typeof event.artifact !== "string" || !artifactPattern.test(event.artifact)
            || !matches(event) || message.id === undefined || message.id === null) continue;
          const token = JSON.stringify([message.id, event]);
          if (completed.has(token)) send({ t: "delivered", id: message.id });
          else if (!queue.some((item) => item.token === token)) {
            queue.push({ event, id: message.id, token });
            void drain();
          }
        }
      }
    });
    connection.on("error", report);
    connection.on("close", () => {
      if (socket !== connection) return;
      welcomed = false;
      resetSubscriptions();
      if (!closed) reconnectTimer = setTimeout(connect, backoff(connectingFailures++));
    });
  };
  connect();
  return {
    close,
    updateBindings(next: readonly MonitorBinding[]) {
      bindings = [...next];
      for (let index = queue.length - 1; index >= 0; index--) if (!matches(queue[index].event)) queue.splice(index, 1);
      syncSubscriptions();
    },
  };
}
