const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createArtideckTool, artideckInstructions } = require('../server/workflowIntegration.ts');

test('私有工具透传命令、参数和标准输入，保留启动默认值和 CLI 待处理结果', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artideck-tool-'));
  try {
    const cliPath = path.join(dir, 'fake.cjs');
    fs.writeFileSync(cliPath, `
      const args = process.argv.slice(2);
      const stdin = args[0] === 'canvas' ? require('node:fs').readFileSync(0, 'utf8') : undefined;
      console.log(JSON.stringify({args, stdin, cwd:process.cwd(), home:process.env.RYUGI_SERVER_HOME}));
      if (args[0] === 'check') process.exitCode = 4;
    `);
    const runtime = { cliPath, env: { ...process.env, RYUGI_SERVER_HOME: dir } };
    const starts = [];
    const tool = createArtideckTool(runtime, dir, async (out, project) => starts.push(project));
    const context = { signal: new AbortController().signal };
    const result = await tool.execute({ args: ['start', '--artifact', 'document/test'] }, context);
    assert.equal(result.isError, false);
    const data = JSON.parse(result.text);
    assert.deepEqual(data.args, ['start', '--artifact', 'document/test', '--background', '--no-open']);
    assert.equal(data.home, dir);
    assert.equal(data.cwd, fs.realpathSync(dir));
    assert.deepEqual(starts, [dir]);
    await tool.execute({ args: ['start', '--project-dir=../old'] }, context);
    await tool.execute({ args: ['start', '--project-dir', '/explicit'] }, context);
    assert.deepEqual(starts, [dir, path.resolve(dir, '../old'), '/explicit']);
    const patch = ['canvas', 'patch', '--artifact', 'artboard/login'];
    const stdin = '{"boards":{"login":{"title":"登录"}}}';
    const updated = await tool.execute({ args: patch, stdin }, context);
    assert.equal(updated.isError, false);
    assert.deepEqual(JSON.parse(updated.text).args, patch);
    assert.equal(JSON.parse(updated.text).stdin, stdin);
    const earlyExit = await tool.execute({ args: ['--help'], stdin: 'x'.repeat(1024 * 1024) }, context);
    assert.equal(earlyExit.isError, false);
    assert.deepEqual(JSON.parse(earlyExit.text).args, ['--help']);
    const pending = await tool.execute({ args: ['check'] }, context);
    assert.equal(pending.isError, false);
    assert.match(pending.text, /check/);
    for (const args of [
      [], ['--version'], ['project-board', '--json'], ['get', '--project-dir=/other', '--format', 'brief'],
      ['start', '--foreground', '--open', '--port=1234', '--host', 'localhost', '--project-dir', '/other'],
      ['future-command', '--', 'one argument', '$HOME'],
    ]) {
      const response = await tool.execute({ args }, context);
      assert.equal(response.isError, false);
      assert.deepEqual(JSON.parse(response.text).args, args);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('route 入口 skill 使用 adeck 前缀并注入会话工具', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artideck-route-skills-'));
  try {
    for (const name of ['route', 'brainstorming', 'artifacts', 'executing-specs']) {
      fs.mkdirSync(path.join(dir, name));
      fs.writeFileSync(path.join(dir, name, 'SKILL.md'), name);
    }
    const runtime = { runtimeDir: dir, skillsDir: dir, getProjectDir: () => '/private-project' };
    const prompt = artideckInstructions(runtime, '/private-project', '/source');
    assert.match(prompt, /route\/SKILL\.md/);
    assert.match(prompt, new RegExp(`adeck:route: ${path.join(dir, 'route', 'SKILL.md')}`));
    assert.match(prompt, new RegExp(`adeck:brainstorming: ${path.join(dir, 'brainstorming', 'SKILL.md')}`));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('full skills 使用私有绝对路径且注入会话工具，不改其他启动配置', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artideck-skills-'));
  const Module = require('node:module');
  const originalLoad = Module._load;
  try {
    for (const name of ['using-adeck', 'brainstorming', 'artifacts', 'executing-specs']) {
      fs.mkdirSync(path.join(dir, name));
      fs.writeFileSync(path.join(dir, name, 'SKILL.md'), name);
    }
    const runtime = { runtimeDir: dir, skillsDir: dir, getProjectDir: () => '/private-project' };
    const prompt = artideckInstructions(runtime, '/private-project', '/source');
    assert.match(prompt, /using-adeck\/SKILL\.md/);
    assert.match(prompt, new RegExp(`adeck:brainstorming: ${path.join(dir, 'brainstorming', 'SKILL.md')}`));
    assert.match(prompt, /Source workspace: \/source/);
    Module._load = function (name, ...args) {
      if (name === './server/privateRuntime.js') return { getPrivateRuntime: () => runtime };
      if (name === './server/monitorSessions.js') return { createMonitorSessions: () => ({ bind() {}, close() {} }) };
      return originalLoad.call(this, name, ...args);
    };
    const contribute = require('../index.server.ts').default;
    Module._load = originalLoad;
    const hooks = {};
    let settingsListener;
    let browserChanges;
    const cleanup = contribute({
      handle(contract, fn) {
        if (contract.name === "artideck.browser-changes") browserChanges = fn;
      },
      registerSettings(definition) {
        return {
          read: async () => ({ status: "ready", values: definition.schema.parse({}) }),
          subscribe(listener) { if (definition.id !== "browser") return () => {}; settingsListener = listener; return () => { settingsListener = undefined; }; },
        };
      },
      addHook(name, fn) { hooks[name] = fn; return () => {}; },
    });
    const browserEvents = [];
    const subscription = new AbortController();
    try {
      assert.ok(browserChanges, "插件应提供浏览器设置订阅");
      const listening = browserChanges({}, { push: async (event) => browserEvents.push(event), signal: subscription.signal });
      await new Promise((resolve) => setImmediate(resolve));
      await settingsListener({ status: "ready", values: { browser: "system" } });
      subscription.abort();
      await listening;
      assert.deepEqual(browserEvents, [{ browser: "paseo" }, { browser: "system" }]);
      assert.equal(settingsListener, undefined);
    } finally { subscription.abort(); }
    const context = { paseo: { workspaces: { ref: () => ({ current: () => ({ projectId: 'prj_a', projectDisplayName: 'App', workspaceDirectory: '/source' }) }) } } };
    const request = { purpose: 'interactive', agentId: 'a', workspaceId: 'w', cwd: '/source', tools: [{ name: 'existing' }], appendSystemPrompt: ['existing prompt'], env: { KEEP: 'yes' } };
    const updated = await hooks['agent.open.before']({ request }, context);
    assert.deepEqual(updated.tools.map(t => t.name), ['existing', 'artideck']);
    assert.equal(updated.appendSystemPrompt[0], 'existing prompt');
    assert.equal(updated.appendSystemPrompt[1], prompt);
    assert.equal(updated.env, request.env);
    assert.deepEqual(request.tools, [{ name: 'existing' }]);
    assert.equal(await hooks['agent.open.before']({ request: { ...request, purpose: 'history' } }, context), undefined);
    await cleanup();
  } finally { Module._load = originalLoad; fs.rmSync(dir, { recursive: true, force: true }); }
});
