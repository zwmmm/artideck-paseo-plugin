const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { getPrivateRuntime, getProjectDir, getRuntimeRelease, readRuntimeRelease } = require("../server/privateRuntime.ts");

const FIXTURE_VERSION = "1.117.1";
const FIXTURE_COMMIT = "1234567890abcdef1234567890abcdef12345678";

function fixture(dir, {
  packageName = "artideck",
  entrySkill = "using-adeck",
  version = FIXTURE_VERSION,
  workflowCommit = FIXTURE_COMMIT,
} = {}) {
  const pkg = path.join(dir, "node_modules", packageName);
  fs.mkdirSync(path.join(pkg, "dist"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(pkg, "dist", "cli.cjs"), "");
  for (const name of [entrySkill, "brainstorming", "artifacts", "executing-specs"]) {
    const skills = path.join(dir, "workflow", "skills", name);
    fs.mkdirSync(skills, { recursive: true });
    fs.writeFileSync(path.join(skills, "SKILL.md"), `# ${name}`);
  }
  fs.writeFileSync(path.join(dir, "runtime.json"), JSON.stringify({ package: packageName, version, workflowCommit }));
}

test("专用运行时使用底层 CLI 和隔离服务状态，不改变当前进程环境", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-runtime-test-"));
  const previous = process.env.PASEO_RYUGI_RUNTIME_DIR;
  const originalCli = process.env.RYUGI_CLI_PATH;
  const originalHome = process.env.RYUGI_SERVER_HOME;
  const customKeys = ["RYUGI_HUB_SOCKET", "RYUGI_ARTIFACTS_PORTS", "RYUGI_ARTIFACTS_BOARD_PORTS", "RYUGI_INSTALL_ROOT", "RYUGI_MANAGED_RUNTIME", "RYUGI_CUSTOM_USER_CONFIG"];
  const originals = Object.fromEntries(customKeys.map((key) => [key, process.env[key]]));
  for (const key of customKeys) process.env[key] = "user-custom";
  let socketDir;
  try {
    fixture(dir);
    process.env.PASEO_RYUGI_RUNTIME_DIR = dir;
    const runtime = getPrivateRuntime();
    socketDir = runtime.env.RYUGI_RUNTIME_DIR;
    assert.equal(runtime.cliPath, path.join(dir, "node_modules/artideck/dist/cli.cjs"));
    assert.equal(runtime.skillsDir, path.join(dir, "workflow/skills"));
    assert.equal(runtime.serverHome, path.join(dir, "state/server"));
    assert.equal(runtime.env.RYUGI_CLI_PATH, runtime.cliPath);
    assert.equal(runtime.env.RYUGI_SERVER_HOME, runtime.serverHome);
    assert.equal(runtime.env.PATH, process.env.PATH);
    assert.equal(runtime.env.HOME, process.env.HOME);
    assert.equal(runtime.runtimeDir, dir);
    assert.equal(runtime.env.RYUGI_HUB_SOCKET, runtime.socketPath);
    assert.match(path.basename(runtime.socketPath), /^hub-[a-f0-9]{12}\.sock$/);
    assert.equal(runtime.env.RYUGI_ARTIFACTS_PORTS, "27419,27420,27421");
    assert.equal(runtime.env.RYUGI_ARTIFACTS_BOARD_PORTS, "27429,27430,27431");
    for (const key of ["RYUGI_INSTALL_ROOT", "RYUGI_MANAGED_RUNTIME", "RYUGI_CUSTOM_USER_CONFIG"]) assert.equal(runtime.env[key], undefined);
    for (const key of customKeys) assert.equal(process.env[key], "user-custom");
    const workspace = path.join(dir, "user-workspace");
    const legacy = runtime.legacyProjectDir(workspace);
    assert.equal(fs.existsSync(legacy), false);
    const project = getProjectDir(workspace);
    assert.equal(legacy, project);
    assert.equal(project, runtime.getProjectDir(workspace));
    assert.match(project, new RegExp(`/projects/[a-f0-9]{16}$`));
    assert.equal(fs.statSync(project).isDirectory(), true);
    assert.equal(fs.existsSync(workspace), false);
    assert.notEqual(project, getProjectDir(`${workspace}-other`));
    assert.equal(process.env.RYUGI_CLI_PATH, originalCli);
    assert.equal(process.env.RYUGI_SERVER_HOME, originalHome);
    assert.ok(Buffer.byteLength(runtime.socketPath) < 104);
    assert.equal(getPrivateRuntime().env.RYUGI_RUNTIME_DIR, socketDir);
    fs.writeFileSync(path.join(dir, "node_modules/artideck/package.json"), JSON.stringify({ version: "0.0.0" }));
    assert.throws(getPrivateRuntime, /npm run setup:runtime/);
    fixture(dir);
    fs.writeFileSync(path.join(dir, "runtime.json"), JSON.stringify({ workflowCommit: "other" }));
    assert.throws(getPrivateRuntime, /未就绪/);
  } finally {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (previous === undefined) delete process.env.PASEO_RYUGI_RUNTIME_DIR;
    else process.env.PASEO_RYUGI_RUNTIME_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
    if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
  }
});

test("同一 Paseo 项目的会话跨 worktree 共享工件，改名保持目录，同名项目隔离", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-project-"));
  const previous = process.env.PASEO_ARTIDECK_RUNTIME_DIR;
  process.env.PASEO_ARTIDECK_RUNTIME_DIR = dir;
  fixture(dir);
  const runtime = getPrivateRuntime();
  t.after(() => {
    if (previous === undefined) delete process.env.PASEO_ARTIDECK_RUNTIME_DIR;
    else process.env.PASEO_ARTIDECK_RUNTIME_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(runtime.env.RYUGI_RUNTIME_DIR, { recursive: true, force: true });
  });
  fs.writeFileSync(runtime.cliPath, 'console.log(process.cwd())');
  const hooks = {};
  const cleanup = require("../index.server.ts").default({
    registerSettings: () => ({ subscribe: () => () => {} }),
    handle() {},
    addHook(name, fn) { hooks[name] = fn; return () => {}; },
  });
  t.after(cleanup);
  const open = async (projectId, cwd, projectDisplayName = "用户中心") => {
    const ws = { projectId, projectDisplayName, workspaceDirectory: cwd, projectRootPath: "/repo" };
    const request = { purpose: "interactive", workspaceId: cwd, agentId: cwd, cwd, tools: [] };
    const agent = { current: () => ({ workspaceId: cwd }), timeline: { refetch: async () => ({ entries: [] }) } };
    const paseo = { workspaces: { ref: () => ({ current: () => ws }) }, agents: { ref: () => agent } };
    const session = await hooks["agent.open.before"]({ request }, { paseo });
    assert.ok(session.appendSystemPrompt[0].includes(`Source workspace: ${cwd}.`));
    const result = await session.tools[0].execute({ args: ["get"] }, { signal: new AbortController().signal });
    assert.equal(result.isError, false);
    return result.text.trim();
  };
  const main = await open("prj_a", "/repo");
  assert.equal(await open("prj_a", "/worktrees/feature"), main);
  assert.equal(path.basename(main), "用户中心");
  assert.equal(await open("prj_a", "/repo", "新名称"), main);
  assert.notEqual(await open("prj_b", "/repo"), main);
  const special = await open("../outside", "/other", "../../outside");
  assert.ok(special.startsWith(path.join(fs.realpathSync(dir), "projects") + path.sep));
  await assert.rejects(open("", "/missing-id"), /项目 ID/);
});

test("兼容旧版 ryugi-artifacts 与 using-ryugi 运行时布局", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ryugi-legacy-runtime-"));
  try {
    fixture(dir, { packageName: "ryugi-artifacts", entrySkill: "using-ryugi", version: "1.108.1" });
    const release = readRuntimeRelease(dir, "1.108.1");
    assert.equal(release.cliPath, path.join(dir, "node_modules/ryugi-artifacts/dist/cli.cjs"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("运行时校验只认版本号，不依赖 skill 布局", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-version-only-"));
  try {
    fixture(dir, { entrySkill: "route", version: "1.121.0" });
    fs.rmSync(path.join(dir, "workflow", "skills"), { recursive: true, force: true });
    const release = readRuntimeRelease(dir, "1.121.0");
    assert.equal(release.version, "1.121.0");
    assert.equal(release.cliPath, path.join(dir, "node_modules/artideck/dist/cli.cjs"));
    assert.equal(release.skillsDir, path.join(dir, "workflow/skills"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const PINNED_VERSION = "1.122.0";
const PINNED_COMMIT = "b29b7dae01c118718093d40426aaefa1967b3516";
const NEWER_RELEASE = "1.200.0";

async function setupFixture(t) {
  const { setupRuntime } = await import("../scripts/setup-runtime.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-setup-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workflow = path.join(dir, "workflow");
  const manifestPath = path.join(dir, "runtime.json");
  const calls = [];
  let head;
  const options = { checkoutCommit: PINNED_COMMIT };
  function run(command, args) {
    calls.push([command, ...args]);
    if (command === "npm") {
      assert.equal(args[0], "ci");
      for (const file of ["package.json", "package-lock.json"]) {
        assert.equal(
          fs.readFileSync(path.join(dir, file), "utf8"),
          fs.readFileSync(path.join(__dirname, "../scripts/runtime", file), "utf8"),
        );
      }
      const packageDir = path.join(dir, "node_modules/artideck");
      fs.mkdirSync(path.join(packageDir, "dist"), { recursive: true });
      fs.writeFileSync(path.join(packageDir, "package.json"), JSON.stringify({ version: PINNED_VERSION }));
      fs.writeFileSync(path.join(packageDir, "dist/cli.cjs"), "locked package");
      if (options.installError) throw options.installError;
    } else {
      assert.deepEqual(args.slice(0, 4), ["-c", "core.hooksPath=/dev/null", "-C", workflow]);
      switch (args[4]) {
        case "init": fs.mkdirSync(path.join(workflow, ".git")); break;
        case "checkout": head = options.checkoutCommit; break;
        case "rev-parse":
          if (!head) throw new Error("missing HEAD");
          return `${head}
`;
      }
    }
    return "";
  }
  return { dir, manifestPath, calls, options, setup: () => setupRuntime({ runtimeDir: dir, run }) };
}

test("首次设置只从锁文件安装，并按完整提交设置 workflow，成功后可复用", async (t) => {
  const { dir, manifestPath, calls, setup } = await setupFixture(t);
  assert.equal(setup(), dir);
  const git = ["git", "-c", "core.hooksPath=/dev/null", "-C", path.join(dir, "workflow")];
  assert.deepEqual(calls, [
    ["npm", "ci", "--prefix", dir, "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org/"],
    [...git, "init"],
    [...git, "rev-parse", "HEAD"],
    [...git, "fetch", "--depth", "1", "https://github.com/Innei/artideck.git", PINNED_COMMIT],
    [...git, "checkout", "--detach", PINNED_COMMIT],
    [...git, "rev-parse", "HEAD"],
  ]);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.package, "artideck");
  assert.equal(manifest.version, PINNED_VERSION);
  assert.equal(manifest.workflowCommit, PINNED_COMMIT);
  calls.length = 0;
  setup();
  assert.deepEqual(calls, [[...git, "rev-parse", "HEAD"]]);
});

test("首次设置替换同版本的旧安装，并继续选择已手动更新的更高版本", async (t) => {
  const { dir, calls, setup } = await setupFixture(t);
  fixture(dir, { version: PINNED_VERSION, workflowCommit: PINNED_COMMIT });
  const manualDir = path.join(dir, "releases", NEWER_RELEASE);
  fixture(manualDir, { version: NEWER_RELEASE });
  const manualManifest = fs.readFileSync(path.join(manualDir, "runtime.json"), "utf8");
  const { cliPath: manualCli } = getRuntimeRelease(dir);
  assert.equal(manualCli, path.join(manualDir, "node_modules/artideck/dist/cli.cjs"));
  fs.writeFileSync(manualCli, "manually updated package");

  setup();
  assert.equal(calls[0][1], "ci");
  assert.equal(fs.readFileSync(path.join(dir, "node_modules/artideck/dist/cli.cjs"), "utf8"), "locked package");
  assert.equal(getRuntimeRelease(dir).version, NEWER_RELEASE);
  assert.equal(getRuntimeRelease(dir).cliPath, manualCli);
  assert.equal(fs.readFileSync(manualCli, "utf8"), "manually updated package");
  assert.equal(fs.readFileSync(path.join(manualDir, "runtime.json"), "utf8"), manualManifest);
});

test("workflow checkout 不匹配时不写入运行时清单，并可重试", async (t) => {
  const { dir, manifestPath, options, setup } = await setupFixture(t);
  options.checkoutCommit = FIXTURE_COMMIT;
  assert.throws(setup, /workflow commit 不匹配/);
  assert.equal(fs.existsSync(manifestPath), false);
  options.checkoutCommit = PINNED_COMMIT;
  assert.equal(setup(), dir);
  assert.equal(getRuntimeRelease(dir).version, PINNED_VERSION);
});

test("修复安装失败后会重新运行 npm ci，即使 CLI 已写入", async (t) => {
  const { dir, manifestPath, calls, options, setup } = await setupFixture(t);
  setup();
  fs.rmSync(path.join(dir, "node_modules/artideck/dist/cli.cjs"));
  options.installError = new Error("npm ci failed after writing CLI");
  assert.throws(setup, options.installError);

  options.installError = undefined;
  calls.length = 0;
  setup();
  assert.equal(calls[0][1], "ci");
  assert.equal(JSON.parse(fs.readFileSync(manifestPath, "utf8")).version, PINNED_VERSION);
});

test("手动更新同时启用新 CLI 和工作流，并保留原有工件及服务状态", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-update-test-"));
  const previous = process.env.PASEO_RYUGI_RUNTIME_DIR;
  const release = "1.200.0";
  let socketDir;
  let breakWorkflow = true;
  let publishedVersion = release;
  let installs = 0;
  const run = async (command, args, cwd) => {
    if (command === "npm" && args[0] === "view") return JSON.stringify(publishedVersion);
    if (command === "npm") {
      installs++;
      assert.ok(args.includes(`artideck@${release}`));
      assert.ok(args.includes("--ignore-scripts"));
      fixture(cwd, { version: release });
      assert.equal(getPrivateRuntime().version, FIXTURE_VERSION, "安装期间继续使用旧版本");
    } else if (args.includes("fetch")) {
      assert.ok(args.includes("https://github.com/Innei/artideck.git"));
      assert.ok(args.includes(`refs/tags/v${release}`));
      if (breakWorkflow) throw new Error("fetch failed");
    }
    return "";
  };
  try {
    fixture(dir);
    process.env.PASEO_RYUGI_RUNTIME_DIR = dir;
    const original = getPrivateRuntime();
    socketDir = original.env.RYUGI_RUNTIME_DIR;
    assert.equal(original.version, FIXTURE_VERSION);
    const { updatePrivateRuntime } = require("../server/runtimeUpdate.ts");
    const workspace = path.join(dir, "workspace");
    const project = original.getProjectDir(workspace);
    const artifact = path.join(project, "existing.txt");
    fs.writeFileSync(artifact, "original artifact");

    await assert.rejects(updatePrivateRuntime(dir, new AbortController().signal, run), /fetch failed/);
    assert.equal(getPrivateRuntime().cliPath, original.cliPath);
    assert.deepEqual(fs.readdirSync(path.join(dir, "releases")), []);

    breakWorkflow = false;
    assert.equal(await updatePrivateRuntime(dir, new AbortController().signal, run), "updated");
    const updated = getPrivateRuntime();
    assert.equal(updated.version, release);
    assert.equal(updated.cliPath, path.join(dir, "releases", release, "node_modules/artideck/dist/cli.cjs"));
    assert.equal(updated.skillsDir, path.join(dir, "releases", release, "workflow/skills"));
    assert.equal(updated.serverHome, original.serverHome);
    assert.equal(updated.socketPath, original.socketPath);
    assert.equal(updated.getProjectDir(workspace), project);
    assert.equal(fs.readFileSync(artifact, "utf8"), "original artifact");
    assert.ok(fs.existsSync(original.cliPath), "已打开的会话仍可使用原运行时");

    assert.equal(await updatePrivateRuntime(dir, new AbortController().signal, run), "current");
    publishedVersion = FIXTURE_VERSION;
    assert.equal(await updatePrivateRuntime(dir, new AbortController().signal, run), "current");
    assert.equal(installs, 2);
    assert.equal(getPrivateRuntime().version, release);
  } finally {
    if (previous === undefined) delete process.env.PASEO_RYUGI_RUNTIME_DIR;
    else process.env.PASEO_RYUGI_RUNTIME_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
    if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true });
  }
});
