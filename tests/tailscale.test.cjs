const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { startTailscaleServe } = require("../server/tailscaleServe.ts");

test("Serve 仅开放预定 HTTPS 端口，并在停止时关闭转发代理", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-tailscale-"));
  const binary = path.join(dir, "tailscale");
  const route = path.join(dir, "route");
  const controller = new AbortController();
  t.after(() => {
    controller.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.writeFileSync(binary, `#!/usr/bin/env node
const fs = require("node:fs");
const route = ${JSON.stringify(route)};
const args = process.argv.slice(2);
const host = "machine.example.ts.net:8443";
if (args[0] === "status") {
  console.log(JSON.stringify({ BackendState: "Running", Version: "1.104.7-fixture", Self: { DNSName: "machine.example.ts.net." }, CertDomains: ["machine.example.ts.net"] }));
} else if (args[1] === "status") {
  const proxy = fs.existsSync(route) && fs.readFileSync(route, "utf8");
  console.log(JSON.stringify(proxy ? { Foreground: { session: { TCP: { 8443: { HTTPS: true } }, Web: { [host]: { Handlers: { "/": { Proxy: proxy } } } } } } } : {}));
} else {
  if (args.length !== 3 || args[0] !== "serve" || args[1] !== "--https=8443" || !/^http:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(args[2])) process.exit(3);
  fs.writeFileSync(route, args[2]);
  setInterval(() => {}, 1000);
}
`, { mode: 0o700 });

  const http = require("node:http");
  const upstream = http.createServer((req, res) => {
    assert.equal(req.headers.host, "localhost:" + upstream.address().port);
    res.end("Artideck");
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => upstream.close());
  const origin = await startTailscaleServe(new URL("http://localhost:" + upstream.address().port), controller, binary);
  assert.equal(origin, "https://machine.example.ts.net:8443");
  const proxy = fs.readFileSync(route, "utf8");
  const request = (headers) => new Promise((resolve, reject) => {
    http.get(proxy, { headers }, async (res) => {
      resolve({ status: res.statusCode, body: await require("node:stream/consumers").text(res) });
    }).on("error", reject);
  });
  assert.deepEqual(await request({ Host: new URL(origin).host }), { status: 200, body: "Artideck" });
  assert.equal((await request({ Host: "other.example.ts.net:8443" })).status, 403);
  assert.equal((await request({ Host: new URL(origin).host, Origin: "https://other.example" })).status, 403);
  assert.equal((await request({ Host: new URL(origin).host, "Tailscale-Funnel-Request": "?1" })).status, 403);
  controller.abort();
  await assert.rejects(fetch(proxy));
});

test("Serve 缺少证书域名时报告前置条件", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-tailscale-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "tailscale");
  fs.writeFileSync(binary, `#!/usr/bin/env node
console.log(JSON.stringify({ BackendState: "Running", Version: "1.104.7-fixture", Self: { DNSName: "machine.example.ts.net." }, CertDomains: null }));
`, { mode: 0o700 });
  await assert.rejects(
    startTailscaleServe(new URL("http://localhost:27523"), new AbortController(), binary),
    /HTTPS/
  );
});

test("Serve 拒绝无法标记 Funnel 请求的旧版守护进程", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "artideck-tailscale-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "tailscale");
  fs.writeFileSync(binary, `#!/usr/bin/env node
console.log(JSON.stringify({ BackendState: "Running", Version: "1.70.0", Self: { DNSName: "machine.example.ts.net." }, CertDomains: ["machine.example.ts.net"] }));
`, { mode: 0o700 });
  await assert.rejects(
    startTailscaleServe(new URL("http://localhost:27523"), new AbortController(), binary),
    /1\.72\.0/
  );
});
