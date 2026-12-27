import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { URL } from "node:url";

import { getPrivateRuntime } from "./privateRuntime.js";
import { artifactTypes } from "../shared/artifacts.js";

const execFileAsync = promisify(execFile);

type Artifact = { artifact: string; url: string };

export function artifactLinks(text: string) {
  return text.match(/\bhttp:\/\/(?:\[[\da-f:]+\]|[^\s/()[\]<>"'`（）【】“”‘’，。；！？]+)[^\s()[\]<>"'`（）【】“”‘’，。；！？]*/gi) ?? [];
}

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

export class RealArtideckBridge {
  constructor(private readonly cli?: string) {}

  private async run(args: string[]) {
    const runtime = this.cli ? undefined : getPrivateRuntime();
    const cli = this.cli ?? runtime!.cliPath;
    const result = await execFileAsync("node", [cli, ...args, "--json"], { maxBuffer: 8 * 1024 * 1024, env: runtime?.env });
    const { outcome, data, error } = JSON.parse(result.stdout);
    if (outcome === "success" || (args[0] === "start" && outcome === "attention" && data?.status === "running")) return data;
    throw new Error(error?.message || "Artideck 命令失败");
  }

  async startUrl(projectDir: string): Promise<string> {
    const data = await this.run(["start", "--background", "--no-open", "--project-dir", projectDir]);
    return data.localUrl ?? data.url;
  }

  async sessionArtifacts(projectDir: string, texts: string[]) {
    const root = path.join(projectDir, ".artideck", "artifacts");
    if (!fs.existsSync(root)) return [];
    const paths = new Map<string, string>();
    for (const text of texts) {
      for (const link of artifactLinks(text)) {
        if (!URL.canParse(link)) continue;
        const url = new URL(link);
        if (!url.username && !url.password && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
          const page = /^(\/document\/[^/]+)(\/[a-z0-9][a-z0-9-]*)$/.exec(url.pathname);
          const key = page?.[1] ?? url.pathname;
          if (!paths.has(key)) paths.set(key, page?.[2] ?? "");
        }
      }
    }
    if (!paths.size) return [];
    const data = await this.run(["get", "--project-dir", projectDir]);
    const artifacts: Artifact[] = [];
    let local: URL | undefined;
    for (const { artifact } of data.items as Array<{ artifact: string }>) {
      if (!artifactTypes.some((type) => artifact.startsWith(`${type}/`))) continue;
      const idFile = path.join(root, artifact, ".artifact-id");
      if (!fs.existsSync(idFile)) continue;
      const id = fs.readFileSync(idFile, "utf8").trim();
      const type = artifact.split("/")[0];
      const page = paths.get(`/${type}/${id}`);
      if (!id || page === undefined) continue;
      if (type === "artboard" && !hasBoardContent(path.dirname(idFile))) continue;
      local ??= new URL(await this.startUrl(projectDir));
      local.pathname = `/${type}/${id}${page}`;
      artifacts.push({ artifact, url: local.href });
    }
    return artifacts;
  }
}

export const realArtideckBridge = new RealArtideckBridge();
