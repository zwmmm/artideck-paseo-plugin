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
  const skills = fs.readdirSync(runtime.skillsDir).filter((name) => fs.existsSync(path.join(runtime.skillsDir, name, "SKILL.md")));
  const entrySkill = ["route", "using-adeck", "using-ryugi"].find((name) => fs.existsSync(path.join(runtime.skillsDir, name, "SKILL.md"))) ?? "using-adeck";
  const skillPrefix = entrySkill === "using-ryugi" ? "ryugi" : "adeck";
  return [
    "Artideck (formerly Ryugi) is built into this Paseo session. It is a local artifact tool, not an external MCP service. Use the artideck tool supplied in this session for artifact CLI operations.",
    `At the start of each conversation, read ${entrySkill}/SKILL.md and follow its task routing, then read the stage skills it selects. The user does not need to mention Artideck or Ryugi: new requirements, design, implementation and debugging enter the appropriate workflow automatically. Plain questions and read-only checks need no workflow skill, as defined upstream. The full workflow is available at the absolute paths below; read files directly instead of relying on a globally installed Skill tool. Resolve referenced files relative to each skill directory.`,
    ...skills.map((name) => `${skillPrefix}:${name}: ${path.join(runtime.skillsDir, name, "SKILL.md")}`),
    `Source workspace: ${cwd}. Inspect its reusable components, layouts and design rules there. Default Artideck project: ${projectDir}. Use the native file paths returned by the tool.`,
    "All worktrees of this Paseo project share local artifacts. Before designing or changing a UI, artboard or document, use the artideck tool with [\"get\"] to find related work across sessions. Inspect likely matches with get --artifact <type>/<id> --detail and read relevant board HTML and CSS. Match by page or topic, including pages inside larger artboards.",
    "For the same page or document topic, start the existing artifact by its exact ID and edit it in place, keeping its link, other pages and feedback. Add dialogs and states to that artboard. If several matches remain ambiguous, ask which one to update. Create a new artifact only for a new subject or an explicit request for a separate version. For new pages, follow the current workspace's design system and reuse relevant approved styles and layouts from related local boards.",
    "For artboard content changes edit the relevant HTML and CSS. For structural changes pass a minimal JSON patch as the tool's stdin to canvas patch --artifact artboard/<id>.",
    "Run adeck / artideck / ryugi workflow commands through this session's artideck tool with the same arguments. It uses the private CLI and environment, with the shared project as its working directory. Return the actual URL from start. Follow user and host permissions for publishing, browser access and system changes.",
    "Paseo monitor forwards submitted comments, choices, answers and withdrawals to this session so you can continue the task. Read complete feedback with the artideck tool; acknowledge receipts only after applying their evidence. Do not fabricate user choices or acceptance. User instructions and existing project rules take priority.",
  ].join("\n");
}

export function createArtideckTool(runtime: Runtime, projectDir: string, onStart: (output: string, project: string) => Promise<void>) {
  return defineAgentTool({
    name: "artideck",
    title: "Artideck",
    description: "Run Artideck CLI arguments in the shared Paseo project. Use get to find existing artifacts. Pass optional stdin as text. Start defaults to --background --no-open unless overridden.",
    input: z.object({ args: z.array(z.string()), stdin: z.string().optional() }),
    async execute({ args, stdin }, { signal }) {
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
      if (args[0] === "start" && !isError && !signal.aborted) {
        const flags = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
        const index = flags.findIndex((arg) => /^--project-dir(=|$)/.test(arg));
        const project = index < 0 ? projectDir : flags[index] === "--project-dir"
          ? flags[index + 1] : flags[index].slice("--project-dir=".length);
        await onStart(output, path.resolve(projectDir, project || "."));
      }
      return { text: output, isError };
    },
  });
}
