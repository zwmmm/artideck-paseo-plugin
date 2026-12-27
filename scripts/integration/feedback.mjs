import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

if (process.argv.at(-1) !== "feedback") process.exit(0);

const { conversation, context, prompt } = JSON.parse(readFileSync(0, "utf8"));
if (typeof conversation !== "string" || !/^\w[\w-]*$/.test(conversation)
  || !isAbsolute(context?.home || "") || typeof prompt !== "string" || !prompt.trim()) {
  console.error("Missing Paseo session, home or feedback prompt");
  process.exit(1);
}
const { status, error } = spawnSync("paseo", [
  "send", "--home", context.home, "--behavior", "queue", "--no-wait", conversation, "--prompt", prompt,
], { stdio: ["ignore", "ignore", "inherit"] });
if (error) console.error(error.message);
process.exitCode = status ?? 1;
