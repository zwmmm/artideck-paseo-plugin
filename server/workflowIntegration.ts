import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { getPrivateRuntime } from "./privateRuntime.js";

const exec = promisify(execFile);
type Runtime = ReturnType<typeof getPrivateRuntime>;

export function artideckInstructions(runtime: Runtime, projectDir: string, cwd: string) {
  const siblings = fs.readdirSync(runtime.skillsDir)
    .filter((name) => name !== "route" && fs.existsSync(path.join(runtime.skillsDir, name, "SKILL.md")))
    .map((name) => `adeck:${name}`);
  return [
    `adeck:route: ${path.join(runtime.skillsDir, "route", "SKILL.md")}`,
    "Read this first every conversation. Follow routing automatically for requirements, design, implementation and debugging. Plain questions and read-only checks need no workflow. Read selected skills directly, resolving references relative to each skill.",
    ...(siblings.length ? [`Replace the route directory with the unprefixed skill name for ${siblings.join(" ")}`] : []),
    `Source workspace: ${cwd}. Inspect its reusable components, layouts and design rules.`,
    `Run all adeck commands unchanged via the local artideck tool (private CLI and environment). Use returned native paths and the project shared across worktrees ${projectDir}`,
    'Before UI, artboard or document design or edits, run ["get"] across sessions. Match topics or pages within boards via get --artifact <type>/<id> --detail and inspect relevant HTML/CSS. Ask if ambiguous.',
    "Use start with the exact matching ID. Edit in place, preserving links, other pages and feedback. Add dialogs and states there. Create only for new subjects or explicitly requested separate versions. New pages reuse workspace design and approved local styles and layouts.",
    "Edit board HTML/CSS for content. For structure send minimal JSON patches via stdin to canvas patch --artifact artboard/<id>. Omit --purpose for new tables. Read subpages with get --artifact document/<id> --page <page>. Return the actual start URL.",
    "Last start/check session per artifact receives feedback. Read it fully via artideck. Acknowledge receipts only after applying evidence. Never invent choices or acceptance. User and project rules take priority. Respect user and host permissions for publishing, browsing and system changes.",
  ].join("\n");
}

export function createArtideckTool(runtime: Runtime, projectDir: string, onStart: (output: string) => void) {
  return defineAgentTool({
    name: "artideck",
    title: "Artideck",
    description: "Local Artideck CLI with optional text stdin. start defaults to --background --no-open.",
    input: z.object({ args: z.array(z.string()), stdin: z.string().optional() }),
    async execute({ args, stdin }, { signal }) {
      for (const [i, arg] of args.entries()) {
        if (arg === "--") break;
        if (arg !== "--project-dir" && !arg.startsWith("--project-dir=")) continue;
        const dir = arg === "--project-dir" ? args[i + 1] : arg.slice("--project-dir=".length);
        if (!dir || path.resolve(projectDir, dir) !== projectDir) {
          return { text: `请使用当前 Paseo 项目目录 ${projectDir}，或省略 --project-dir。`, isError: true };
        }
      }
      const command = [...args];
      if (args[0] === "start" && !args.includes("--")) {
        if (!args.some((arg) => /^--(foreground|background)(=|$)/.test(arg))) command.push("--background");
        if (!args.some((arg) => /^--(open|no-open)(=|$)/.test(arg))) command.push("--no-open");
      }
      let output: string;
      let isError = false;
      try {
        const run = exec("node", [runtime.cliPath, ...command], { cwd: projectDir, env: runtime.env, signal, maxBuffer: Infinity });
        run.child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "EPIPE") console.error("[Artideck] 写入标准输入失败", error);
        });
        run.child.stdin?.end(stdin);
        const result = await run;
        output = [result.stdout, result.stderr].filter(Boolean).join("\n");
      } catch (error) {
        const failure = error as Error & { stdout?: string; stderr?: string; code?: number | string };
        output = [failure.stdout, failure.stderr].filter(Boolean).join("\n") || failure.message;
        // The CLI uses these exit codes for actionable/pending workflow outcomes.
        isError = ![2, 3, 4].includes(Number(failure.code));
      }
      if (args[0] === "start" && !isError && !signal.aborted) onStart(output);
      return { text: output, isError };
    },
  });
}
