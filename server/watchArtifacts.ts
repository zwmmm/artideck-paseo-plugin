import fs from "node:fs";
import path from "node:path";
import { artifactFiles } from "../shared/artifacts.js";

const watchedFiles = new Set<string>([...Object.values(artifactFiles).flat(), "comments.json", ".artifact-id"]);

export function watchArtifacts(projectDir: string, onChange: () => void) {
  const store = path.join(projectDir, ".artideck");
  const targets = [projectDir, store, path.join(store, "artifacts")];

  function matches(dir: string, event: string, file?: string) {
    if (!file) return true;
    const parts = file.split(/[\\/]/);
    if (dir === projectDir) return parts[0] === ".artideck";
    if (dir === store) return parts[0] === "artifacts";
    if (parts[0] === ".state") return false;
    if (parts[2] === "pages" && (parts[0] === "artboard" || parts[0] === "document")) return true;
    return event === "rename" || watchedFiles.has(parts.at(-1)!);
  }

  const watchers: Array<fs.FSWatcher | undefined> = [];
  const inodes: Array<number | undefined> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const statIno = (dir: string) => {
    try { return fs.statSync(dir).ino; } catch { return undefined; }
  };

  const refresh = () => {
    for (let index = 0; index < targets.length; index++) {
      const target = targets[index];
      const nextIno = statIno(target);
      if (watchers[index] && nextIno === inodes[index]) continue;
      watchers[index]?.close();
      watchers[index] = undefined;
      inodes[index] = undefined;
      try {
        const watcher = fs.watch(target, { recursive: index === 2 }, (event, name) => {
          if (closed || watchers[index] !== watcher) return;
          if (!matches(target, event, name?.toString())) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            refresh();
            onChange();
          }, 150);
        });
        watchers[index] = watcher;
        inodes[index] = nextIno;
        watcher.on("error", (error) => {
          if (watchers[index] !== watcher) return;
          watcher.close();
          watchers[index] = undefined;
          inodes[index] = undefined;
          console.error("[Artideck] 文件监听失败", error);
        });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") console.error("[Artideck] 文件监听失败", error);
      }
    }
  };

  refresh();
  return () => {
    closed = true;
    clearTimeout(timer);
    for (const watcher of watchers) watcher?.close();
  };
}
