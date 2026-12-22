import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const runtimePackages = ["artideck", "ryugi-artifacts"] as const;
export const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const compareVersions = new Intl.Collator("en", { numeric: true }).compare;

export function readRuntimeRelease(dir: string, version: string) {
  for (const pkgName of runtimePackages) {
    const packageDir = path.join(dir, "node_modules", pkgName);
    const cliPath = path.join(packageDir, "dist", "cli.cjs");
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
      if (pkg.version !== version || !fs.statSync(cliPath).isFile()) continue;
      return { version, cliPath, skillsDir: path.join(dir, "workflow", "skills") };
    } catch {}
  }
  throw new Error("Artideck release is incomplete or has a version mismatch");
}

export function getRuntimeRelease(runtimeDir: string) {
  let base: ReturnType<typeof readRuntimeRelease> | undefined;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(runtimeDir, "runtime.json"), "utf8"));
    if (typeof manifest?.version === "string" && stableVersion.test(manifest.version)
      && typeof manifest?.workflowCommit === "string" && manifest.workflowCommit.length > 0) {
      base = readRuntimeRelease(runtimeDir, manifest.version);
    }
  } catch {}
  const releasesDir = path.join(runtimeDir, "releases");
  const releases = fs.existsSync(releasesDir) ? fs.readdirSync(releasesDir, { withFileTypes: true }) : [];
  const versions = releases.filter((entry) => entry.isDirectory() && stableVersion.test(entry.name)
    && (!base || compareVersions(entry.name, base.version) > 0)).map((entry) => entry.name).sort(compareVersions);
  for (const version of versions.reverse()) {
    try { return readRuntimeRelease(path.join(runtimeDir, "releases", version), version); } catch {}
  }
  if (base) return base;
  throw new Error(`Artideck 插件专用运行时未就绪：${runtimeDir}。请运行 npm run setup:runtime。`);
}

function privateRuntimeDir() {
  return path.resolve(process.env.PASEO_ARTIDECK_RUNTIME_DIR || process.env.PASEO_RYUGI_RUNTIME_DIR || path.join(os.homedir(), ".paseo", "artideck-runtime"));
}

type PaseoProject = { projectId: string; projectDisplayName: string };

function projectRoot(runtimeDir: string, key: string) {
  return path.join(runtimeDir, "projects", createHash("sha256").update(key).digest("hex").slice(0, 16));
}

function projectDirFor(runtimeDir: string, project: PaseoProject | string) {
  if (typeof project !== "string" && !project.projectId?.trim()) throw new Error("缺少 Paseo 项目 ID");
  const key = typeof project === "string" ? path.resolve(project) : `paseo:${project.projectId}`;
  const root = projectRoot(runtimeDir, key);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (typeof project === "string") return root;

  // Keep the first display name so renaming a project never changes its Artideck path.
  const existing = fs.readdirSync(root, { withFileTypes: true }).find((entry) => entry.isDirectory());
  if (existing) return path.join(root, existing.name);
  const name = (project.projectDisplayName || "").replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 64).replace(/^[. ]+|[. ]+$/g, "");
  const dir = path.join(root, name || "project");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getProjectDir(project: PaseoProject | string) {
  return projectDirFor(privateRuntimeDir(), project);
}

export function getPrivateRuntime() {
  const runtimeDir = privateRuntimeDir();
  const release = getRuntimeRelease(runtimeDir);
  const serverHome = path.join(runtimeDir, "state", "server");
  const runtimeHash = createHash("sha256").update(runtimeDir).digest("hex").slice(0, 16);
  const socketName = `hub-${createHash("sha256").update(serverHome).digest("hex").slice(0, 12)}.sock`;
  let socketDir = path.join(os.tmpdir(), `paseo-artideck-${runtimeHash}`);
  if (Buffer.byteLength(path.join(socketDir, socketName)) >= 104) {
    socketDir = path.join("/tmp", `paseo-artideck-${process.getuid?.() ?? 0}-${runtimeHash}`);
  }
  const socketPath = path.join(socketDir, socketName);
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("RYUGI_")));
  Object.assign(env, {
    RYUGI_SERVER_HOME: serverHome,
    RYUGI_RUNTIME_DIR: socketDir,
    RYUGI_HUB_SOCKET: socketPath,
    RYUGI_CLI_PATH: release.cliPath,
    RYUGI_ARTIFACTS_PORTS: "27419,27420,27421",
    RYUGI_ARTIFACTS_BOARD_PORTS: "27429,27430,27431",
  });
  fs.mkdirSync(serverHome, { recursive: true, mode: 0o700 });
  fs.mkdirSync(socketDir, { recursive: true, mode: 0o700 });
  return {
    ...release,
    runtimeDir,
    socketPath,
    legacyProjectDir: (cwd: string) => projectRoot(runtimeDir, path.resolve(cwd)),
    getProjectDir: (project: PaseoProject | string) => projectDirFor(runtimeDir, project),
    serverHome,
    env,
  };
}
