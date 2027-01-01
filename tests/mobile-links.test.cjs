const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");
const { artifactTypes } = require("../shared/artifacts.ts");

// Paseo evaluates the plugin from source. Hermes can share a loop binding between
// callbacks in dynamically evaluated code, even when Node gives each one its own.
function exercisePills(source, kinds) {
  const buttons = new Map();
  const opened = [];
  const modules = {
    "@getpaseo/plugin/client": { openExternalUrl: (url) => opened.push(url) },
    "./client/messages.js": { messages: { message: (key) => key } },
    "./shared/artifacts.js": { artifactTypes: kinds },
    "./shared/browserSettings.js": { defaultArtifactBrowser: "system" },
  };
  globalThis.AbortController = function () { this.signal = { aborted: false }; };
  globalThis.setInterval = () => {};
  if (typeof print === "undefined") globalThis.print = console.log;
  const plugin = {};
  new Function("exports", "require", source)(plugin, (name) => modules[name] || {});
  const agent = { id: "test", workspaceId: "workspace" };
  const artifacts = [
    { artifact: "document/brief", url: "https://example.org/document/one" },
    { artifact: "artboard/design", url: "https://example.org/artboard/two" },
    { artifact: "html/demo", url: "https://example.org/html/three" },
  ];
  const ignore = () => {};
  let ready;
  const registered = new Promise((resolve) => { ready = resolve; });
  plugin.default({
    addScreen: ignore, addSettingsScreen: ignore, addTimelineTransformer: ignore, addTimelineRenderer: ignore,
    subscribe: () => Object.assign(ignore, { ready: Promise.resolve() }),
    paseo: { agents: { list: () => Promise.resolve({
      subscription: { subscribe: (observer) => observer.snapshot({ entries: [{ agent }] }) },
    }) } },
    rpc: () => Promise.resolve({ artifacts }),
    addComposerPill({ id, button }) {
      buttons.set(id, button);
      if (buttons.size === 3) ready();
    },
  });
  const press = (id) => buttons.get(id).behavior.onPress();
  registered
    .then(() => press("artideck-document"))
    .then(() => press("artideck-artboard"))
    .then(() => press("artideck-html"))
    .then(() => press("artideck-document"))
    .then(() => print(JSON.stringify(opened)))
    .catch((error) => print(error.stack));
}

test("同一次注册的手机入口分别向系统浏览器传递自己的链接", () => {
  const fileName = path.resolve(__dirname, "../index.client.tsx");
  const { outputText } = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
    fileName,
    // Lower async functions but retain block bindings, as in the Paseo client bundle.
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2016, jsx: ts.JsxEmit.ReactJSX },
  });
  // React Native includes the standalone VM on macOS. Other platforms can supply HERMES_BIN.
  const bundled = path.join(path.dirname(require.resolve("react-native/package.json")), "sdks/hermesc/osx-bin/hermes");
  const hermes = process.env.HERMES_BIN || (process.platform === "darwin" && bundled);
  const input = `(${exercisePills})(${JSON.stringify(outputText)}, ${JSON.stringify(artifactTypes)});`;
  const result = spawnSync(hermes || process.execPath, ["-"], { input, encoding: "utf8", timeout: 10000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.ok(result.stdout.trim(), "Expected three registered buttons and their click results");
  assert.deepEqual(JSON.parse(result.stdout), [
    "https://example.org/document/one",
    "https://example.org/artboard/two",
    "https://example.org/html/three",
    "https://example.org/document/one",
  ]);
});
