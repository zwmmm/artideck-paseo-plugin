import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { URL } from "node:url";

import { getPrivateRuntime } from "./privateRuntime.js";
import { artifactTypes } from "../shared/artifacts.js";

const execFileAsync = promisify(execFile);

type Artifact = { artifact: string; url: string; pending?: boolean };

function hasBoardContent(dir: string) {
  try {
    const canvas = JSON.parse(fs.readFileSync(path.join(dir, "canvas.json"), "utf8"));
    return Object.values<{ file?: string; src?: string }>(canvas.boards).some((board) => {
      const source = board?.file || board?.src;
      if (typeof source !== "string") return false;
      const file = path.resolve(dir, source);
      if (!file.startsWith(dir + path.sep)) return false;
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      return stat?.isFile() && stat.size > 0;
    });
  } catch { return false; }
}

export async function subscriptionProjects(serverHome: string, agentId: string) {
  const projects = new Map<string, Set<string>>();
  try {
    const file = path.join(serverHome, "agent-subscriptions.json");
    const registry = JSON.parse(await fs.promises.readFile(file, "utf8"));
    for (const { project, artifact } of registry[`paseo:${agentId}`]?.items ?? []) {
      if (typeof project !== "string" || !path.isAbsolute(project)
        || typeof artifact !== "string" || !/^[a-z]+\/[a-z0-9][a-z0-9-]*$/.test(artifact)) continue;
      if (!projects.has(project)) projects.set(project, new Set());
      projects.get(project)!.add(artifact);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("[Artideck] 无法读取会话订阅索引");
  }
  return projects;
}

export class RealArtideckBridge {
  constructor(private readonly cli?: string) {}

  private async run(args: string[]) {
    const runtime = this.cli ? undefined : getPrivateRuntime();
    const cli = this.cli || runtime!.cliPath;
    const options = { maxBuffer: 8 * 1024 * 1024, env: runtime?.env };
    const result = cli.endsWith(".js") || cli.endsWith(".cjs")
      ? await execFileAsync("node", [cli, ...args], options)
      : await execFileAsync(cli, args, options);
    const parsed = JSON.parse(result.stdout);
    if (parsed.outcome !== "success") throw new Error(parsed.error?.message || "Artideck 命令失败");
    return parsed;
  }

  async startUrl(projectDir: string, artifact?: string): Promise<string> {
    const args = ["start", "--background", "--no-open", "--project-dir", projectDir];
    if (artifact) args.push("--artifact", artifact);
    const { data } = await this.run([...args, "--json"]);
    return data.url;
  }

  async sessionArtifacts(projectDir: string, texts: string[], candidates?: ReadonlySet<string>) {
    const artifactDirs = [".artideck", ".ryugi"]
      .map((folder) => path.join(projectDir, folder, "artifacts"))
      .filter((dir) => fs.existsSync(dir));
    if (!artifactDirs.length) return [];
    const paths = new Set<string>();
    for (const text of texts) {
      for (const match of text.matchAll(/\bhttp:\/\/(?:\[[\da-f:]+\]|[^\s/()[\]<>"'`（）【】“”‘’，。；！？]+)[^\s()[\]<>"'`（）【】“”‘’，。；！？]*/gi)) {
        const url = URL.parse(match[0]);
        if (url && !url.username && !url.password && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
          paths.add(url.pathname);
        }
      }
    }
    const artifacts: Artifact[] = [];
    if (!paths.size) return artifacts;
    const items = candidates || (await this.run(["get", "--project-dir", projectDir, "--json"])).data.items
      .map(({ artifact }: { artifact: string }) => artifact);
    for (const artifact of items) {
      if (!artifactTypes.some((type) => artifact.startsWith(`${type}/`))) continue;
      const idFile = artifactDirs
        .map((dir) => path.join(dir, artifact, ".artifact-id"))
        .find((file) => fs.existsSync(file));
      if (!idFile) continue;
      const id = fs.readFileSync(idFile, "utf8").trim();
      const type = artifact.split("/")[0];
      if (!id || !paths.has(`/${type}/${id}`)) continue;
      const item: Artifact = { artifact, url: await this.startUrl(projectDir, artifact) };
      if (type === "artboard" && !hasBoardContent(path.dirname(idFile))) item.pending = true;
      artifacts.push(item);
    }
    return artifacts;
  }

}

export const realArtideckBridge = new RealArtideckBridge();
