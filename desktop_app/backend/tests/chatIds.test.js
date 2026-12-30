"use strict";

// A chat id becomes a file name, so an id such as "../../package" used to
// reach files outside the chats folder, from the window and from a paired phone.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { projectDataDir } = require("../projectData");
const { ProjectChatStore } = require("../chatStore");
const { startBackendServer } = require("../server");
const { FakeAgent, makeService, tempProject } = require("./support/sandbox");

const VICTIM = JSON.stringify({ name: "shop", messages: [{ role: "user", content: "private" }] });
const BAD_IDS = ["../../package", "..\\..\\package", "../../../project/package", "a/b", ".", "..", "C:package", "index", "workspace", "INDEX"];

function shop(t) {
  const repoRoot = tempProject(t, { "package.json": VICTIM });
  const store = new ProjectChatStore(repoRoot);
  const chatId = store.createChat([{ role: "user", content: "hello" }], { model: "codex:gpt-5.4" });
  return { repoRoot, store, chatId, intact: () => assert.equal(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"), VICTIM) };
}

test("a chat id can never name a file outside the chats folder", (t) => {
  const { store, chatId, intact } = shop(t);
  store.saveWorkspaceState({ accepted_repo_state: { a: 1 } });
  for (const id of BAD_IDS) {
    assert.equal(store.loadChat(id), null, `load ${id}`);
    for (const act of [
      () => store.deleteChat(id),
      () => store.renameChat(id, "New name"),
      () => store.setChatSettled(id, true),
      () => store.saveChat(id, [], { model: "m" }),
      () => store.updateMessageTurn(id, "turn-1", {}),
    ]) {
      let result = null;
      try { result = act(); } catch (error) { assert.match(error.message, /Invalid chat id/); }
      assert.ok(!result, `${act} ${id}`);
    }
    intact();
  }
  assert.deepEqual(store.loadIndex().map((item) => item.chat_id), [chatId], "the chat list is untouched");
  assert.ok(store.loadAcceptedRepoState(), "so is the saved baseline");
  assert.ok(store.loadChat(chatId), "ordinary ids still work");
  assert.equal(store.deleteChat(chatId), true);
});

test("a chat id in capitals is the same chat, not a second agent in it", async (t) => {
  const { repoRoot, chatId } = shop(t);
  const wasRunning = [];
  let release = () => {};
  const service = makeService(repoRoot, { work: () => new Promise((resolve) => { wasRunning.push(1); release = () => resolve("done"); }) });
  const instance = await startBackendServer({ port: 0, service, speech: { stop() {} }, voice: { stop() {} } });
  t.after(() => instance.close());
  const post = async (route, id, body = {}) => {
    const reply = await fetch(instance.url + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId: id, repoRoot, ...body }) });
    return { status: reply.status, text: await reply.text() };
  };
  const capitals = `${chatId.slice(0, -3)}ABC`; // the hex part may have no letters
  const lower = capitals.toLowerCase();
  fs.renameSync(path.join(projectDataDir(repoRoot, "chats"), `${chatId}.json`), path.join(projectDataDir(repoRoot, "chats"), `${lower}.json`));
  assert.equal(service.storedChatId(capitals, repoRoot), lower);
  const first = post("/api/chat/send", capitals, { message: "one", model: "codex:gpt-5.4" });
  while (!wasRunning.length) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(service.requestRegistry.ids(), [lower]);
  for (const id of [capitals, lower]) assert.match((await post("/api/chat/send", id, { message: "two", model: "codex:gpt-5.4" })).text, /already running/, id);
  assert.equal(wasRunning.length, 1);
  assert.equal((await post("/api/chats/delete", capitals)).status, 200);
  assert.deepEqual(service.requestRegistry.ids(), [], "deleting it stops its agent");
  release();
  await first;
  assert.deepEqual(fs.readdirSync(projectDataDir(repoRoot, "chats")).filter((name) => /abc\.json/i.test(name)), []);
});

test("a paired phone cannot reach files through a chat id", async (t) => {
  const { repoRoot, intact } = shop(t);
  const service = makeService(repoRoot, { work: async () => "done" });
  const instance = await startBackendServer({ port: 0, service, speech: { stop() {} }, voice: { stop() {} } });
  t.after(() => instance.close());
  const phone = { "Content-Type": "application/json", "X-PocketAI-Relay-Device": "phone-1" };
  const post = (route, body) => fetch(instance.url + route, { method: "POST", headers: phone, body: JSON.stringify({ chatId: "../../package", repoRoot, ...body }) });

  for (const [route, body] of [
    ["/api/chats/delete", {}],
    ["/api/chats/rename", { title: "x" }],
    ["/api/chats/settle", { settled: true }],
    ["/api/chats/preferences", { permissionMode: "supervised" }],
    ["/api/chats/activate", {}],
    ["/api/chat/send", { message: "hi", model: "codex:gpt-5.4" }],
  ]) {
    assert.equal((await post(route, body)).status, 400, route);
    intact();
  }
  const read = await fetch(`${instance.url}/api/chats/messages?chatId=${encodeURIComponent("../../package")}`, { headers: phone });
  assert.equal(read.status, 400);
  assert.doesNotMatch(await read.text(), /private/);
  assert.ok(service.codexProvider instanceof FakeAgent);
});
