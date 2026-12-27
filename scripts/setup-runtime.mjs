import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupCloudflared } from "./setup-cloudflared.mjs";

export const ARTIDECK_PACKAGE = "artideck";
export const ARTIDECK_REPOSITORY = "https://github.com/Innei/artideck.git";
const workflowCommit = "5142c03c2603fd2a85dc3f240bf51bae4598018a";
const runtimeManifestDir = new URL("./runtime/", import.meta.url);
const npmRegistry = "--registry=https://registry.npmjs.org/";

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function packageReady(runtimeDir, version) {
  const packageDir = path.join(runtimeDir, "node_modules", ARTIDECK_PACKAGE);
  const cliPath = path.join(packageDir, "dist", "cli.cjs");
  const pkg = readJson(path.join(packageDir, "package.json"));
  if (pkg?.version !== version) return false;
  try {
    return fs.statSync(cliPath).isFile();
  } catch { return false; }
}

export function setupRuntime({
  runtimeDir = process.env.PASEO_ARTIDECK_RUNTIME_DIR || path.join(os.homedir(), ".paseo", "artideck-runtime"),
  run = (command, args, options) => execFileSync(command, args, { ...options, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }),
} = {}) {
  runtimeDir = path.resolve(runtimeDir);
  fs.mkdirSync(runtimeDir, { recursive: true });
  const manifestPath = path.join(runtimeDir, "runtime.json");
  const manifest = readJson(manifestPath);
  const packagePath = new URL("package.json", runtimeManifestDir);
  const lockPath = new URL("package-lock.json", runtimeManifestDir);
  const version = JSON.parse(fs.readFileSync(packagePath, "utf8")).dependencies[ARTIDECK_PACKAGE];
  const packageLockDigest = createHash("sha256").update(fs.readFileSync(lockPath)).digest("hex");
  if (manifest?.packageLockDigest !== packageLockDigest || !packageReady(runtimeDir, version)) {
    fs.copyFileSync(packagePath, path.join(runtimeDir, "package.json"));
    fs.copyFileSync(lockPath, path.join(runtimeDir, "package-lock.json"));
    fs.rmSync(manifestPath, { force: true });
    run("npm", ["ci", "--prefix", runtimeDir, "--ignore-scripts", "--no-audit", "--no-fund", npmRegistry]);
  }
  if (!packageReady(runtimeDir, version)) throw new Error("Artideck 安装结果不完整或版本不匹配");

  const workflowDir = path.join(runtimeDir, "workflow");
  const git = (...args) => run("git", ["-c", "core.hooksPath=/dev/null", "-C", workflowDir, ...args]);
  fs.mkdirSync(workflowDir, { recursive: true });
  let commit;
  if (!fs.existsSync(path.join(workflowDir, ".git"))) git("init");
  else {
    try { commit = String(git("rev-parse", "--verify", "--quiet", "HEAD")).trim(); } catch {}
  }
  if (commit !== workflowCommit) {
    git("fetch", "--depth", "1", ARTIDECK_REPOSITORY, workflowCommit);
    git("checkout", "--detach", workflowCommit);
    commit = String(git("rev-parse", "HEAD")).trim();
  }
  if (commit !== workflowCommit) {
    throw new Error(`Artideck workflow commit 不匹配：${commit}`);
  }
  const cli = path.join(runtimeDir, "node_modules", ARTIDECK_PACKAGE, "dist", "cli.cjs");
  run("node", [cli, "integration", "add", fileURLToPath(new URL("./integration", import.meta.url))], {
    env: { ...process.env, RYUGI_SERVER_HOME: path.join(runtimeDir, "state", "server") },
  });
  fs.writeFileSync(manifestPath, `${JSON.stringify({ package: ARTIDECK_PACKAGE, version, workflowCommit, packageLockDigest }, null, 2)}\n`);
  return runtimeDir;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const runtimeDir = setupRuntime();
    await setupCloudflared(runtimeDir);
    console.log(`Artideck 插件专用运行时已就绪：${runtimeDir}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
