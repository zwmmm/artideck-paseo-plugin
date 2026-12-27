const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

test("自定义宿主仅将 feedback 原文排入指定 Paseo 会话，并向 Artideck 返回投递结果", (t) => {
  const cwd = path.resolve(__dirname, "../scripts/integration");
  const manifest = require(path.join(cwd, "integration.json"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-feedback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, "args");
  fs.writeFileSync(path.join(dir, "paseo"), `#!/usr/bin/env node
    require("fs").appendFileSync(process.env.LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
    if (process.env.FAIL) { console.error("unavailable"); process.exitCode = 1; }
  `, { mode: 0o755 });
  const data = { conversation: "test-beta", context: { home: path.join(dir, "local home") },
    artifact: "document/design", prompt: "[Artideck] document/design in /project has new comments.\nRead `comment list`." };
  const run = (event, input = data, fail = "") => spawnSync(manifest.command[0], [...manifest.command.slice(1), event], {
    cwd, input: JSON.stringify(input), encoding: "utf8", env: { PATH: dir + path.delimiter + path.dirname(process.execPath), LOG: log, FAIL: fail },
  });
  for (const event of ["waiting", "settled", "checked"]) assert.equal(run(event).status, 0);
  assert.equal(run("feedback", { ...data, conversation: "" }).status, 1);
  assert.equal(run("feedback").status, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(log, "utf8")), [
    "send", "--home", data.context.home, "--behavior", "queue", "--no-wait", data.conversation, "--prompt", data.prompt,
  ]);
  const failed = run("feedback", data, "yes");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /unavailable/);
});
