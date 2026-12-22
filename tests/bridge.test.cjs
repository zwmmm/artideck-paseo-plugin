const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { RealArtideckBridge, realArtideckBridge } = require("../server/realArtideckBridge.ts");
const Module = require("node:module");
const originalLoad = Module._load;
let serverHome;
const bound = new Map();
const remoteOpens = [];
Module._load = function (name, ...args) {
  if (name === "./server/privateRuntime.js") return { getPrivateRuntime: () => ({ runtimeDir: "/private", serverHome, legacyProjectDir: (cwd) => cwd, getProjectDir: (project) => typeof project === "string" ? project : serverHome + "/" + project.projectId }) };
  if (name === "./server/quickTunnel.js") {
    const actual = originalLoad.call(this, name, ...args);
    return {
      ...actual,
      createQuickTunnel: () => {
        const activePorts = new Map();
        return {
          stop() { const had = activePorts.size > 0; activePorts.clear(); return had; },
          subscribe() { return () => {}; },
          open: async (url, password) => {
            remoteOpens.push([url, password]);
            const parsed = new URL(url);
            activePorts.set(parsed.port, "https://fixture.trycloudflare.com");
            return "https://fixture.trycloudflare.com" + parsed.pathname + parsed.search + parsed.hash;
          },
          resolve: async (url) => {
            const parsed = new URL(url);
            const origin = activePorts.get(parsed.port);
            return origin ? origin + parsed.pathname + parsed.search + parsed.hash : undefined;
          },
        };
      },
    };
  }
  if (name === "./server/workflowIntegration.js") return { artideckInstructions: () => "", createArtideckTool: (_, dir, start) => start };
  if (name === "./server/monitorSessions.js") return { createMonitorSessions: () => ({ bind(id, ws, bindings) { bound.set(id, bindings); }, remove() {}, close() {} }) };
  return originalLoad.call(this, name, ...args);
};
const server = require("../index.server.ts").default;
Module._load = originalLoad;

test("只将会话交付的工件归属给该会话", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-session-"));
  const oldArtifacts = realArtideckBridge.sessionArtifacts;
  try {
    serverHome = dir;
    const artDir = path.join(dir, "prj_a/.ryugi/artifacts/artboard/login");
    fs.mkdirSync(artDir, { recursive: true });
    fs.writeFileSync(path.join(artDir, ".artifact-id"), "actual-id");
    const cli = path.join(dir, "fake.cjs");
    fs.writeFileSync(cli, `const a=process.argv.slice(2);console.log(JSON.stringify({outcome:'success',data:a[0]==='get'?{items:[{artifact:'artboard/login'}]}:{url:'http://localhost:27319/artboard/actual-id'}}));`);
    const bridge = new RealArtideckBridge(cli);
    realArtideckBridge.sessionArtifacts = bridge.sessionArtifacts.bind(bridge);
    let handler;
    const cleanup = server({ registerSettings: () => ({ subscribe: () => () => {} }), addHook: () => () => {}, handle: (contract, fn) => { if (contract.name === "artideck.session-data") handler = fn; } });
    const agent = { current: () => ({ workspaceId: "ws" }), timeline: { refetch: async () => ({ entries: [{ item: { type: "assistant_message", text: "[画板](http://localhost:27319/artboard/actual-id?view=canvas#login)" } }], hasOlder: false }) } };
    const context = { paseo: { workspaces: { ref: () => ({ current: () => ({ id: "ws", projectId: "prj_a", workspaceDirectory: "/worktree", projectRootPath: "/repo" }) }) }, agents: { ref: () => agent } } };
    const readSession = () => handler({ agentId: "session", workspaceId: "ws" }, context);
    const canvas = path.join(artDir, "canvas.json");
    const page = path.join(artDir, "pages/login.html");
    assert.deepEqual((await readSession()).artifacts, []);
    fs.writeFileSync(canvas, '{"boards":');
    assert.deepEqual((await readSession()).artifacts, []);
    fs.writeFileSync(canvas, JSON.stringify({ boards: { login: { file: "pages/login.html" }, logo: { type: "image", src: "pages/logo.png" } } }));
    assert.deepEqual((await readSession()).artifacts, []);
    fs.mkdirSync(path.dirname(page));
    fs.writeFileSync(page, "");
    assert.deepEqual((await readSession()).artifacts, []);
    fs.writeFileSync(page, "<main>登录</main>");
    const result = await readSession();
    assert.equal(result.artifacts[0].artifact, "artboard/login");
    const probe = await fetch(result.localProbe);
    assert.equal(await probe.text(), new URL(result.localProbe).pathname.slice(1));
    fs.unlinkSync(page);
    fs.writeFileSync(path.join(artDir, "pages/logo.png"), Buffer.from([137, 80, 78, 71]));
    assert.equal((await readSession()).artifacts[0].artifact, "artboard/login");

    const references = [
      "/artboard/actual-id",
      "https://localhost:27319/artboard/actual-id",
      "http://localhost.example:27319/artboard/actual-id",
      "http://localhost:27319/artboard/actual-id-extra",
      "http://localhost:27319/artboard/actual-id/extra",
    ];
    agent.timeline.refetch = async () => ({ entries: [{ item: { type: "assistant_message", text: references.join("\n") } }], hasOlder: false });
    assert.deepEqual((await handler({ agentId: "other", workspaceId: "ws" }, context)).artifacts, []);
    await cleanup();
  } finally {
    realArtideckBridge.sessionArtifacts = oldArtifacts;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("未在设置开启隧道时远程入口返回原地址，开启后返回隧道地址，关闭后恢复原地址", async (t) => {
  serverHome = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-port-"));
  const previous = realArtideckBridge.startUrl;
  t.after(() => {
    realArtideckBridge.startUrl = previous;
    fs.rmSync(serverHome, { recursive: true, force: true });
  });
  const cli = path.join(serverHome, "fixture.cjs");
  fs.writeFileSync(cli, `console.log(JSON.stringify({ outcome: "success", data: { url: "http://localhost:27523/?key=fixture-secret" } }));`);
  const bridge = new RealArtideckBridge(cli);
  realArtideckBridge.startUrl = bridge.startUrl.bind(bridge);
  let password = "";
  let open;
  let start;
  let stop;
  const cleanup = server({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { password } }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle(contract, fn) {
      if (contract.name === "artideck.remote-artifact") open = fn;
      if (contract.name === "artideck.start-tunnel") start = fn;
      if (contract.name === "artideck.stop-tunnel") stop = fn;
    },
  });
  t.after(cleanup);
  const opensBefore = remoteOpens.length;
  const localUrl = "http://127.0.0.1:27523/document/another-session?view=full";
  assert.deepEqual(await open({ url: localUrl }), { url: localUrl });
  assert.equal(remoteOpens.length, opensBefore, "未开启隧道时不得从页面入口启动隧道");

  password = "fixture-password";
  assert.deepEqual(await start({}), { url: "https://fixture.trycloudflare.com/" });
  assert.deepEqual(await open({ url: localUrl }), { url: "https://fixture.trycloudflare.com/document/another-session?view=full" });
  assert.deepEqual(await open({ url: "http://localhost:27524/document/other" }), { url: "http://localhost:27524/document/other" });

  assert.deepEqual(await stop({}), { stopped: true });
  assert.deepEqual(await open({ url: localUrl }), { url: localUrl });
});

test("发现全部八类工件，仅打开当前会话引用的本地页面", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-types-"));
  try {
    const kinds = ['document', 'artboard', 'html', 'slides', 'whiteboard', 'verify', 'report', 'storyboard'];
    const items = kinds.map((kind) => ({ artifact: `${kind}/example` }));
    items.push({ artifact: 'html/unreferenced' });
    for (const { artifact } of items) {
      const folder = path.join(dir, '.artideck/artifacts', artifact);
      fs.mkdirSync(folder, { recursive: true });
      if (artifact === 'artboard/example') {
        fs.mkdirSync(path.join(folder, 'pages'));
        fs.writeFileSync(path.join(folder, 'canvas.json'), JSON.stringify({ boards: { home: { file: 'pages/home.html' } } }));
        fs.writeFileSync(path.join(folder, 'pages/home.html'), '<main>Home</main>');
      }
      fs.writeFileSync(path.join(folder, '.artifact-id'), artifact === 'html/unreferenced' ? 'other-id' : `${artifact.split('/')[0]}-id`);
    }
    const cli = path.join(dir, 'fake.cjs');
    fs.writeFileSync(cli, `const args=process.argv.slice(2);const type=args[args.indexOf('--artifact')+1]?.split('/')[0];console.log(JSON.stringify({outcome:'success',data:args[0]==='get'?{items:${JSON.stringify(items)}}:{url:'http://localhost:27419/'+type+'/'+type+'-id?key=test'}}));`);
    const bridge = new RealArtideckBridge(cli);
    const references = kinds.map((kind) => `http://localhost:27419/${kind}/${kind}-id?key=test#section`);
    const found = await bridge.sessionArtifacts(dir, references);
    assert.deepEqual(found, kinds.map((kind) => ({ artifact: `${kind}/example`, url: `http://localhost:27419/${kind}/${kind}-id?key=test` })));
    assert.deepEqual(await bridge.sessionArtifacts(dir, ['http://localhost:27419/html/html-id/extra', 'https://localhost:27419/slides/slides-id']), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("设置可以在没有会话和 server-info 时启动 Artideck 隧道", async (t) => {
  serverHome = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-manual-port-"));
  const previous = realArtideckBridge.startUrl;
  t.after(() => {
    realArtideckBridge.startUrl = previous;
    fs.rmSync(serverHome, { recursive: true, force: true });
  });
  let start;
  const cli = path.join(serverHome, "fixture.cjs");
  const calls = path.join(serverHome, "calls.json");
  fs.writeFileSync(cli, `
    require("node:fs").writeFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)));
    console.log(JSON.stringify({ outcome: "success", data: { url: "http://localhost:27525/?key=fixture-secret" } }));
  `);
  const bridge = new RealArtideckBridge(cli);
  realArtideckBridge.startUrl = bridge.startUrl.bind(bridge);
  const cleanup = server({
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { password: "fixture-password" } }), subscribe: () => () => {} }),
    addHook: () => () => {},
    handle(contract, fn) { if (contract.name === "artideck.start-tunnel") start = fn; },
  });
  t.after(cleanup);
  assert.equal(typeof start, "function");
  assert.deepEqual(await start({}), { url: "https://fixture.trycloudflare.com/" });
  assert.deepEqual(JSON.parse(fs.readFileSync(calls, "utf8")), ["start", "--background", "--no-open", "--project-dir", "/private", "--json"]);
  assert.deepEqual(remoteOpens.at(-1), ["http://localhost:27525/", "fixture-password"]);
});

test("旧工作区与共享项目同名文档按链接隔离，显式打开在刷新后保留", async (t) => {
  serverHome = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-binding-"));
  const old = realArtideckBridge.sessionArtifacts;
  t.after(() => {
    realArtideckBridge.sessionArtifacts = old;
    fs.rmSync(serverHome, { recursive: true, force: true });
  });
  const [current, legacy, explicit] = ["current", "legacy", "explicit"].map(name => {
    const project = path.join(serverHome, name);
    const dir = path.join(project, ".artideck/artifacts/document/plan");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, ".artifact-id"), name);
    return project;
  });
  const cli = path.join(serverHome, "fake.cjs");
  fs.writeFileSync(cli, `const args=process.argv.slice(2);
    const id=require('node:path').basename(args[args.indexOf('--project-dir')+1]);
    if(require('node:fs').existsSync(require('node:path').join(__dirname, id+'.offline'))) process.exit(1);
    console.log(JSON.stringify({outcome:'success',data:args[0]==='get'?{items:[{artifact:'document/plan'}]}:{url:'http://localhost/document/'+id}}));`);
  const bridge = new RealArtideckBridge(cli);
  realArtideckBridge.sessionArtifacts = bridge.sessionArtifacts.bind(bridge);
  let read, open;
  const load = () => server({
    registerSettings: () => ({ subscribe: () => () => {} }),
    addHook(name, fn) { if (name === "agent.open.before") open = fn; return () => {}; },
    handle(contract, fn) { if (contract.name === "artideck.session-data") read = fn; },
  });
  let cleanup = load();
  t.after(() => cleanup());
  let extra = "";
  const context = { paseo: {
    workspaces: { ref: () => ({ current: () => ({ projectId: "current", workspaceDirectory: legacy }) }) },
    agents: { ref: id => ({ current: () => ({ workspaceId: "ws" }), timeline: {
      refetch: async () => ({ entries: [{ item: { type: "assistant_message", text: id === "a"
        ? "http://localhost/document/current http://localhost/document/legacy" + extra : "http://localhost/document/current" } }] }),
    } }) },
  } };
  const input = { agentId: "a", workspaceId: "ws" };
  const projects = id => bound.get(id).map(x => x.project).sort();
  await read(input, context);
  assert.deepEqual(projects("a"), [current, legacy]);
  const request = { ...input, purpose: "interactive", tools: [] };
  const { tools } = await open({ request }, context);
  await tools[0]("http://localhost/document/explicit", explicit);
  await read(input, context);
  assert.deepEqual(projects("a"), [current, explicit, legacy]);
  await read({ ...input, agentId: "b" }, context);
  assert.deepEqual(projects("b"), [current]);
  await cleanup();
  fs.writeFileSync(path.join(serverHome, "agent-subscriptions.json"), JSON.stringify({
    "paseo:a": { items: [{ project: explicit, artifact: "document/plan" }] },
  }));
  extra = " http://localhost/document/explicit";
  cleanup = load();
  await read(input, context);
  assert.deepEqual(projects("a"), [current, explicit, legacy]);
  fs.writeFileSync(path.join(serverHome, "legacy.offline"), "");
  await read({ ...input, agentId: "c" }, context);
  assert.deepEqual(projects("c"), [current]);
});
