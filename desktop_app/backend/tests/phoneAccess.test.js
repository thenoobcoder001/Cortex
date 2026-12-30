"use strict";

// What a paired phone reaches, over every route there is: no keys, no settings
// of the desktop, no folder outside the saved projects. Adding one from the
// phone is in phoneFolders.test.js.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { AppConfigStore } = require("../configStore");
const { ProjectChatStore } = require("../chatStore");
const { startBackendServer } = require("../server");
const { FakeAgent, auditTrail, makeService, tempProject } = require("./support/sandbox");

const KEY = "sk-FAKE-key-of-the-owner";
const PHONE = { "X-PocketAI-Relay-Device": "phone-1" };
const REFUSED = 403;

// Every route: what a phone gets, and the request to try it with. `folder`
// says that the route takes a project folder.
const ROUTES = {
  "GET /api/android/avds": REFUSED,
  "POST /api/android/launch": REFUSED,
  "GET /api/approvals": 200,
  "POST /api/approvals/respond": { body: { approvalId: "none", decision: "decline" } },
  "POST /api/approvals/bridge": REFUSED,
  "GET /api/audit": { folder: true },
  "GET /api/audit/export": { folder: true },
  "POST /api/audit/acknowledge": REFUSED,
  "POST /api/chat/send": { folder: true, body: { message: "hi" } },
  "POST /api/chat/send-stream": { folder: true, body: { message: "hi" } },
  "POST /api/chat/warm": { folder: true },
  "POST /api/chat/add": { body: { chatId: "none", message: "hi" } },
  "GET /api/chats": { folder: true },
  "GET /api/chats/messages": { folder: true, query: "chatId=a" },
  "POST /api/chats/search": REFUSED,
  "POST /api/chats/new": { folder: true },
  "POST /api/chats/activate": { folder: true, body: { chatId: "a" } },
  "POST /api/chats/save-again": { folder: true, body: { chatId: "a" } },
  "POST /api/chats/rename": { folder: true, body: { chatId: "a", title: "t" } },
  "POST /api/chats/settle": { folder: true, body: { chatId: "a", settled: true } },
  "POST /api/chats/pin": { folder: true, body: { chatId: "a", pinned: true } },
  "POST /api/chats/preferences": { folder: true, body: { chatId: "a", permissionMode: "supervised" } },
  "POST /api/chats/interrupt": { body: { chatId: "a" } },
  "POST /api/chats/delete": { folder: true, body: { chatId: "a", undo: true } },
  "POST /api/chats/restore": { folder: true, body: { chatId: "a" } },
  "GET /api/folders": 200,
  "GET /api/status": 200,
  "POST /api/config": { folder: true },
  "POST /api/config/delete": REFUSED,
  "POST /api/cache/clear": REFUSED,
  "POST /api/projects/exists": REFUSED,
  "POST /api/projects/known": REFUSED,
  "POST /api/projects/told": REFUSED,
  "POST /api/projects/importable": REFUSED,
  "POST /api/projects/find": REFUSED,
  "POST /api/projects/notes": REFUSED,
  "POST /api/providers/test": { body: { providerId: "none", openaiApiKey: "x" } },
  "POST /api/cortex/send-verification": REFUSED,
  "POST /api/cortex/verify": REFUSED,
  "GET /api/cortex/status": 200,
  "POST /api/cortex/reconnect": REFUSED,
  "POST /api/cortex/probe": REFUSED,
  "POST /api/cortex/connect": REFUSED,
  "GET /api/cortex/pairing-requests": REFUSED,
  "POST /api/cortex/approve-device": REFUSED,
  "POST /api/cortex/reject-device": REFUSED,
  "POST /api/cortex/remove-device": REFUSED,
  "POST /api/cortex/disconnect": REFUSED,
  "GET /api/file": { query: "path=x" },
  "GET /api/workspace/git-status": { folder: true },
  "GET /api/tailscale/status": 200,
  "GET /api/terminal": REFUSED,
  "GET /api/terminal/stream": REFUSED,
  "POST /api/terminal/open": REFUSED,
  "POST /api/terminal/write": REFUSED,
  "POST /api/terminal/input": REFUSED,
  "POST /api/terminal/resize": REFUSED,
  "POST /api/terminal/close": REFUSED,
  "GET /api/turns/diff": { folder: true, query: "chatId=a&turnId=t" },
  "POST /api/turns/revert": { folder: true, body: { chatId: "a", turnId: "t" } },
  "POST /api/turns/undo-revert": { folder: true, body: { chatId: "a", turnId: "t" } },
  "GET /api/voice/status": REFUSED,
  "POST /api/voice/model/download": REFUSED,
  "POST /api/voice/model/cancel": REFUSED,
  "POST /api/voice/prepare": REFUSED,
  "POST /api/voice/transcribe": REFUSED,
  "POST /api/voice/say": REFUSED,
  "POST /api/voice/spoken": REFUSED,
};

// The desktop with one saved project, one that is not, and a phone's requests.
async function desktop(t) {
  const [saved, outside] = [tempProject(t), tempProject(t)];
  for (const root of [saved, outside]) new ProjectChatStore(root).saveChat("a", [{ role: "user", content: "PRIVATE" }], { model: "codex:gpt-5.4", permissionMode: "supervised" });
  const config = AppConfigStore.load();
  Object.assign(config, { openaiApiKey: KEY, mobileToken: "tok-FAKE-secret", relayHmacSecret: "hmac-FAKE-secret", recentRepoRoots: [], model: "codex:gpt-5.4", permissionMode: "supervised", activeChatId: "" });
  const sent = [];
  const claude = new FakeAgent(async () => { sent.push("claude"); return "done"; });
  const service = makeService(saved, { config, work: async () => { sent.push("codex"); return "done"; }, claudeProvider: claude });
  config.save();
  const { server, close } = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  t.after(close);
  const ask = (route, { body = {}, query = "", headers = PHONE } = {}) => new Promise((resolve, reject) => {
    const [method, pathname] = route.split(" ");
    const request = http.request({ hostname: "127.0.0.1", port: server.address().port, method, path: `${pathname}?${query}`, headers: { ...headers, ...(method === "POST" ? { "Content-Type": "application/json" } : {}) } }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => {
        let answer = null;
        try { answer = JSON.parse(text); } catch { /* a stream or plain text */ }
        resolve({ status: response.statusCode, text, answer });
      });
    });
    request.on("error", reject);
    request.end(method === "POST" ? JSON.stringify(body) : undefined);
  });
  return { ask, outside, saved, sent, service };
}

test("the table above has every route", () => {
  const folder = path.join(__dirname, "..", "routes");
  const found = fs.readdirSync(folder).flatMap((name) => (
    [...fs.readFileSync(path.join(folder, name), "utf8").matchAll(/method === "([A-Z]+)" && \(?pathname === "([^"]+)"(?: \|\| pathname === "([^"]+)")?/g)]
      .flatMap(([, method, one, two]) => [one, two].filter(Boolean).map((route) => `${method} ${route}`))
  ));
  assert.deepEqual([...new Set(found)].sort(), Object.keys(ROUTES).sort());
});

test("no answer has a key in it, and no route takes a folder that is not saved", async (t) => {
  const { ask, outside, saved, service } = await desktop(t);
  for (const [route, how] of Object.entries(ROUTES)) {
    const { folder = false, body = {}, query = "", status = typeof how === "number" ? how : null } = how;
    const at = (root) => ({ body: { ...body, repoRoot: root }, query: `${query}&repoRoot=${encodeURIComponent(root)}` });
    const answer = await ask(route, folder ? at(saved) : { body, query });
    if (status) assert.equal(answer.status, status, route);
    assert.doesNotMatch(answer.text, /FAKE/, route);
    if (!folder) continue;
    const refused = await ask(route, at(outside));
    assert.equal(refused.status, REFUSED, route);
    assert.equal(refused.answer.detail, "Add this folder on the desktop first.", route);
    assert.doesNotMatch(refused.text, /PRIVATE/, route);
  }
  assert.equal(service.repoRoot, saved);
  assert.equal(service.config.recentRepoRoots.includes(outside), false);
  assert.equal(service.config.openaiApiKey, KEY);
  assert.equal((await ask("GET /api/status", { headers: {} })).answer.config.openaiApiKey, KEY); // the window shows it
});


test("a phone's model is its own, the desktop's settings stay", async (t) => {
  const { ask, saved, sent, service } = await desktop(t);
  const before = { ...service.config };
  const changed = await ask("POST /api/config", { body: { model: "claude:claude-haiku-5-5:low", promptPreset: "plan", contextCarryMessages: 0, openaiApiKey: "x", assistantMemory: "x", permissionMode: "full-access", notifyWhenAway: false, defaultEffort: "low" } });
  assert.equal(changed.answer.config.model, "claude:claude-haiku-5-5:low");
  assert.equal(changed.answer.config.promptPreset, "plan");
  assert.equal((await ask("GET /api/status")).answer.config.model, "claude:claude-haiku-5-5:low");
  assert.equal((await ask("GET /api/status", { headers: { "X-PocketAI-Relay-Device": "phone-2" } })).answer.config.model, "codex:gpt-5.4");
  for (const setting of ["model", "promptPreset", "contextCarryMessages", "openaiApiKey", "assistantMemory", "permissionMode", "notifyWhenAway", "defaultEffort"]) {
    assert.deepEqual(service.config[setting], before[setting], setting);
  }
  assert.equal((await ask("POST /api/chats/preferences", { body: { permissionMode: "full-access" } })).status, REFUSED);
  assert.equal(service.defaultPermissionMode, "supervised");

  const { answer } = await ask("POST /api/chats/new", { body: { repoRoot: saved } });
  assert.equal(answer.chats.find((chat) => chat.chatId === answer.config.activeChatId).model, "claude:claude-haiku-5-5:low");
  await ask("POST /api/chat/send", { body: { chatId: answer.config.activeChatId, message: "hi" } });
  assert.deepEqual(sent, ["claude"]);
  assert.equal(service.newChat().config.model, "codex:gpt-5.4");
});

test("a mode a phone sends with a message is in the trail", async (t) => {
  const { ask, saved, service } = await desktop(t);
  const changes = () => auditTrail(service, saved).filter((entry) => entry.action === "permission_mode_changed").map((entry) => entry.detail);
  await ask("POST /api/chat/send", { body: { chatId: "a", repoRoot: saved, message: "hi" } });
  assert.deepEqual(changes(), []);
  await ask("POST /api/chat/send", { body: { chatId: "a", repoRoot: saved, message: "hi", permissionMode: "full-access" } });
  await ask("POST /api/chat/send-stream", { body: { repoRoot: saved, message: "a new chat", permissionMode: "auto-accept-edits" } });
  await ask("POST /api/chats/preferences", { body: { chatId: "a", repoRoot: saved, permissionMode: "read-only" } });
  assert.deepEqual(changes(), [
    "supervised -> full-access; by relay:phone-1",
    "supervised -> auto-accept-edits; by relay:phone-1",
    "full-access -> read-only; by relay:phone-1",
  ]);
  assert.equal(service.defaultPermissionMode, "supervised");
});

test("a model picked on a phone is for the chat it was picked in; other chats go on with their own", async (t) => {
  const { ask, saved, sent, service } = await desktop(t);
  const HAIKU = "claude:claude-haiku-5-5:low";
  new ProjectChatStore(saved).saveChat("b", [], { model: "codex:gpt-5.4", permissionMode: "supervised" });
  const open = async (chatId) => (await ask("POST /api/chats/activate", { body: { chatId, repoRoot: saved } })).answer.config.model;
  const send = (chatId) => ask("POST /api/chat/send", { body: { chatId, repoRoot: saved, message: "hi" } });
  assert.equal(await open("a"), "codex:gpt-5.4");
  assert.equal((await ask("POST /api/config", { body: { model: HAIKU } })).answer.config.model, HAIKU);
  await send("a");
  assert.equal(await open("b"), "codex:gpt-5.4");
  await send("b");
  assert.equal(await open("a"), HAIKU);
  await send("a");
  assert.deepEqual(sent, ["claude", "codex", "claude"]);
  // Picked on the desktop afterwards: that counts for the phone as well.
  service.updateConfig({ model: "codex:gpt-5.4" });
  await send("a");
  assert.equal(sent.at(-1), "codex");
  // What the phone shows is what its message goes to, also after a pick that was not used.
  await ask("POST /api/config", { body: { model: HAIKU } });
  assert.equal(await open("b"), "codex:gpt-5.4");
  await send("b");
  assert.equal(sent.at(-1), "codex");
});
