import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";
import { promisify } from "node:util";
import { startArtifactProxy } from "./artifactProxy.js";

const run = promisify(execFile);
const port = "8443";
const macAppBinary = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

type ServeConfig = {
  TCP?: Record<string, { HTTPS?: boolean }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
};

export async function startTailscaleServe(target: URL, controller: AbortController, binary?: string) {
  // The macOS CLI launcher can spawn a child without passing signals through.
  const executable = binary ?? (process.platform === "darwin" && existsSync(macAppBinary) ? macAppBinary : "tailscale");
  const { signal } = controller;
  const options = { signal, timeout: 5000, windowsHide: true, env: { ...process.env, TAILSCALE_BE_CLI: "1" } };
  async function read<T>(args: string[]): Promise<T> {
    try {
      const { stdout } = await run(executable, args, options);
      return JSON.parse(stdout) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      throw new Error("Tailscale CLI is not installed.");
    }
  }

  const status = await read<{ BackendState?: string; Version?: string; Self?: { DNSName?: string }; CertDomains?: string[] }>(["status", "--json"]);
  if (status.BackendState !== "Running") throw new Error("Connect the Paseo host to Tailscale first.");
  // Older daemons do not mark Funnel requests at the HTTP proxy boundary.
  const version = /^(\d+)\.(\d+)\.\d+/.exec(status.Version ?? "");
  if (!version || (Number(version[1]) < 2 && (Number(version[1]) !== 1 || Number(version[2]) < 72))) {
    throw new Error("Tailscale Serve requires Tailscale 1.72.0 or later.");
  }
  const dns = status.Self?.DNSName?.replace(/\.$/, "").toLowerCase();
  if (!dns || !/^(?:[a-z0-9][a-z0-9-]*\.)+ts\.net$/.test(dns) || !status.CertDomains?.includes(dns)) {
    throw new Error("Enable HTTPS certificates in the Tailscale admin console first.");
  }
  const host = dns + ":" + port;
  const origin = "https://" + host;
  const statusArgs = ["serve", "status", "--json"];
  const configs = (config: ServeConfig) => [config, ...Object.values(config.Foreground ?? {})];
  const isPublic = (config: ServeConfig) => Object.entries(config.AllowFunnel ?? {}).some(([address, allowed]) => allowed && address.endsWith(":" + port));
  if (configs(await read<ServeConfig>(statusArgs)).some((entry) => entry.TCP?.[port] || isPublic(entry))) {
    throw new Error("Tailscale port 8443 is already in use.");
  }

  const proxy = await startArtifactProxy(target, () => origin, undefined, host);
  const childOptions = { env: options.env, windowsHide: true } as const;
  let child: ReturnType<typeof spawn> | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    proxy.close();
    child?.kill();
  };
  signal.addEventListener("abort", close, { once: true });
  let failure: Error | undefined;
  let diagnostic = "";
  const exited = (error: Error) => {
    failure = error;
    controller.abort();
  };

  try {
    if (signal.aborted) throw new Error("Tailscale Serve stopped.");
    child = spawn(executable, ["serve", "--https=" + port, proxy.url], { ...childOptions, stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (chunk: Buffer) => { diagnostic = (diagnostic + chunk).slice(-1000); });
    child.once("error", exited);
    child.once("close", (code) => exited(new Error(diagnostic.trim() || "Tailscale Serve exited (" + code + ").")));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const config = await read<ServeConfig>(statusArgs);
      if (configs(config).some(isPublic)) throw new Error("Tailscale port 8443 is shared by Funnel.");
      if (Object.values(config.Foreground ?? {}).some((entry) =>
        entry.TCP?.[port]?.HTTPS && entry.Web?.[host]?.Handlers?.["/"]?.Proxy === proxy.url
      )) {
        if (signal.aborted) throw new Error("Tailscale Serve stopped.");
        return origin;
      }
      await delay(250, undefined, { signal });
    }
    throw new Error("Tailscale Serve did not register the Artideck route.");
  } catch (error) {
    if (signal.aborted) close();
    else controller.abort();
    throw failure ?? error;
  }
}
