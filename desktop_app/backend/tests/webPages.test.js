"use strict";

// The backend trusts callers on this PC without a token. A web page open in a
// browser on this PC is such a caller too, and could start an agent with Full
// access, type in a terminal or delete chats without any click in Cortex.

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { AppConfigStore } = require("../configStore");
const { startBackendServer } = require("../server");
const { makeService, tempProject } = require("./support/sandbox");

function send(port, { method = "POST", path = "/api/chat/send", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const request = http.request({ hostname: "127.0.0.1", port, method, path, headers }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, text }));
    });
    request.on("error", reject);
    request.end(body);
  });
}

async function backend(t) {
  const repoRoot = tempProject(t);
  const did = [];
  const service = makeService(repoRoot, { work: async () => { did.push("agent ran"); return "done"; } });
  const instance = await startBackendServer({
    port: 0, service, speech: { stop() {} }, voice: { stop() {} },
    terminalService: { closeAll() {}, write() { did.push("typed in the terminal"); return {}; } },
  });
  t.after(() => instance.close());
  return { repoRoot, port: instance.server.address().port, did, message: JSON.stringify({ message: "hi", model: "codex:gpt-5.4", permissionMode: "full-access", command: "echo hi", chatId: "" }) };
}

test("a web page can't start an agent or type in the terminal", async (t) => {
  const { port, did, message } = await backend(t);
  for (const path of ["/api/chat/send", "/api/terminal/write"]) {
    // What a page may send without asking first: no JSON content type.
    for (const headers of [
      { Origin: "https://evil.example", "Content-Type": "text/plain" },
      { Origin: "null", "Content-Type": "text/plain;charset=UTF-8" },
      { Origin: "http://localhost:3000", "Content-Type": "application/x-www-form-urlencoded" },
      { Origin: "null" },
      { Origin: "https://evil.example", "Content-Type": "application/json" },
      { Origin: "null", "Content-Type": "application/json" },
      // A site whose name was pointed at this PC: same origin for the browser.
      { Origin: `http://evil.example:${port}`, Host: `evil.example:${port}`, "Content-Type": "application/json" },
      { Host: `evil.example:${port}`, "Content-Type": "application/json" },
    ]) {
      const answer = await send(port, { path, headers, body: message });
      assert.equal(answer.status, 403, JSON.stringify(headers));
    }
  }
  const read = await send(port, { method: "GET", path: "/api/status", headers: { Host: `evil.example:${port}` } });
  assert.equal(read.status, 403);
  assert.deepEqual(did, []);
});

// What an image, a form, a link or a frame sends: no Origin at all.
const browser = (mode, more = {}) => ({ "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": mode, ...more });

test("a web page can't use the reads that do something either", async (t) => {
  const { port, repoRoot } = await backend(t);
  // Asking git about a folder runs what that folder's settings name.
  const git = (...args) => execFileSync("git", args, { cwd: repoRoot, stdio: "ignore" });
  git("init", "-q");
  fs.writeFileSync(path.join(repoRoot, "hook.sh"), "#!/bin/sh\necho ran > ran.txt\n");
  git("config", "core.fsmonitor", "sh hook.sh");
  const url = `/api/workspace/git-status?repoRoot=${encodeURIComponent(repoRoot)}`;
  for (const headers of [browser("no-cors"), browser("navigate"), browser("websocket", { Connection: "Upgrade", Upgrade: "websocket", Origin: "https://evil.example" }), browser("cors", { Origin: "null" }), { Origin: "null" }]) {
    for (const route of [url, "/api/cortex/status", "/api/terminal/stream?chatId=x", "/api/folders?path=C%3A%5C"]) {
      assert.equal((await send(port, { method: "GET", path: route, headers })).status, 403, `${route} ${JSON.stringify(headers)}`);
    }
  }
  assert.ok(!fs.existsSync(path.join(repoRoot, "ran.txt")));
  assert.equal((await send(port, { method: "GET", path: url, headers: browser("cors") })).status, 200, "the window reads it as before");
});

test("another site's name in the Host header is seen however the address is written", async (t) => {
  const { port } = await backend(t);
  const Host = `evil.example:${port}`;
  for (const path of ["/api/cortex/status", "//127.0.0.1/api/cortex/status", "http://127.0.0.1/api/cortex/status"]) {
    const answer = await send(port, { method: "GET", path, headers: { Host } });
    assert.notEqual(answer.status, 200, path);
    assert.doesNotMatch(answer.text, /mobileToken/);
  }
  for (const name of ["127.0.0.1.evil.example", "localhost.evil.example", "127.0.0.1@evil.example"]) {
    assert.equal((await send(port, { method: "GET", path: "/api/status", headers: { Host: name } })).status, 403, name);
  }
});

test("an address that can't be read is refused and doesn't end the backend", async (t) => {
  const { port } = await backend(t);
  const answer = await Promise.race([send(port, { method: "GET", path: "//" }), new Promise((resolve) => { setTimeout(resolve, 1000, { status: "no answer" }); })]);
  assert.ok(answer.status >= 400, String(answer.status));
  assert.equal((await send(port, { method: "GET", path: "/health" })).status, 200);
});

test("another project's dev server on Vite's usual port is a web page too", async (t) => {
  const { port, did, message } = await backend(t);
  const from = (origin, more = {}) => send(port, { headers: { "Content-Type": "application/json", Origin: origin, ...more }, body: message });
  const before = process.env.ELECTRON_RENDERER_URL;
  t.after(() => { if (before === undefined) delete process.env.ELECTRON_RENDERER_URL; else process.env.ELECTRON_RENDERER_URL = before; });
  delete process.env.ELECTRON_RENDERER_URL;
  for (const origin of ["http://127.0.0.1:5173", "http://localhost:5173", "http://localhost:8081", "http://localhost:19006"]) assert.equal((await from(origin)).status, 403, origin);
  assert.deepEqual(did, []);
  process.env.ELECTRON_RENDERER_URL = "http://127.0.0.1:5173"; // npm run dev
  assert.equal((await from("http://127.0.0.1:5173")).status, 200);
  assert.equal((await from("http://localhost:5173")).status, 403);
  // The phone app in a browser or an emulator has the phone's token.
  const { mobileToken } = AppConfigStore.load();
  assert.equal((await from("http://localhost:8081", { "X-PocketAI-Token": mobileToken })).status, 200);
  assert.equal((await from("http://localhost:8081", { "X-PocketAI-Token": "wrong" })).status, 403);
  assert.equal((await send(port, { method: "GET", path: "/api/status?lite=true", headers: { Host: `10.0.2.2:${port}`, "X-PocketAI-Token": mobileToken } })).status, 200);
});

test("the window, the phone relay and the agents' approval helpers still get through", async (t) => {
  const { port, did, message } = await backend(t);
  const json = { "Content-Type": "application/json" };
  for (const headers of [json, { ...json, ...browser("cors") }, { ...json, Origin: "file://" }, { ...json, "X-PocketAI-Relay-Device": "phone-1" }, { ...json, Host: `localhost:${port}` }]) {
    assert.equal((await send(port, { headers, body: message })).status, 200, JSON.stringify(headers));
  }
  assert.equal(did.length, 5);
});

test("a caller without a token is refused when the settings hold none", () => {
  const { isAuthorized } = require("../server");
  const from = (headers) => ({ socket: { remoteAddress: "192.168.1.9" }, headers });
  assert.equal(isAuthorized(from({ "x-pocketai-token": "" }), { mobileToken: "" }), false);
  assert.equal(isAuthorized(from({}), {}), false);
  assert.equal(isAuthorized(from({ "x-pocketai-token": "abc" }), { mobileToken: "abc" }), true);
});
