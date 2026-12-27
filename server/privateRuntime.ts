import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const compareVersions = new Intl.Collator("en", { numeric: true }).compare;

export function readRuntimeRelease(dir: string, version: string) {
  const packageDir = path.join(dir, "node_modules", "artideck");
  const cliPath = path.join(packageDir, "dist", "cli.cjs");
  const skillsDir = path.join(dir, "workflow", "skills");
  const pkg = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
  if (pkg.version !== version || !fs.statSync(cliPath).isFile() || !fs.statSync(path.join(skillsDir, "route", "SKILL.md")).isFile()) {
    throw new Error("Artideck release is incomplete or has a version mismatch");
  }
  return { version, cliPath, skillsDir };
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
  return path.resolve(process.env.PASEO_ARTIDECK_RUNTIME_DIR || path.join(os.homedir(), ".paseo", "artideck-runtime"));
}

type PaseoProject = { projectId: string; projectDisplayName: string };

function projectDirFor(runtimeDir: string, project: PaseoProject) {
  if (!project.projectId?.trim()) throw new Error("缺少 Paseo 项目 ID");
  const key = `paseo:${project.projectId}`;
  const root = path.join(runtimeDir, "projects", createHash("sha256").update(key).digest("hex").slice(0, 16));
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });

  // Keep the first display name so renaming a project never changes its Artideck path.
  const existing = fs.readdirSync(root, { withFileTypes: true }).find((entry) => entry.isDirectory());
  if (existing) return path.join(root, existing.name);
  const name = (project.projectDisplayName || "").replace(/[^\p{L}\p{N} ._-]/gu, "_").slice(0, 64).replace(/^[. ]+|[. ]+$/g, "");
  const dir = path.join(root, name || "project");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function getPrivateRuntime(agentId?: string) {
  const runtimeDir = privateRuntimeDir();
  const release = getRuntimeRelease(runtimeDir);
  const serverHome = path.join(runtimeDir, "state", "server");
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("RYUGI_") && !key.startsWith("PASEO_ARTIDECK_")));
  if (agentId) {
    env.PASEO_ARTIDECK_SESSION = agentId;
    env.PASEO_ARTIDECK_HOME = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
  }
  Object.assign(env, {
    RYUGI_SERVER_HOME: serverHome,
    RYUGI_CLI_PATH: release.cliPath,
    RYUGI_ARTIFACTS_PORTS: "27419,27420,27421",
    RYUGI_ARTIFACTS_BOARD_PORTS: "27429,27430,27431",
  });
  fs.mkdirSync(serverHome, { recursive: true, mode: 0o700 });
  return {
    ...release,
    runtimeDir,
    getProjectDir: (project: PaseoProject) => projectDirFor(runtimeDir, project),
    serverHome,
    env,
  };
}
