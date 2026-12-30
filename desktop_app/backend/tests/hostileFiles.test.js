"use strict";

// What a downloaded project can put on the disk: links that lead out of it and
// chat lists that hold something else than text.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ProjectChatStore } = require("../chatStore");
const { searchChats } = require("../chatSearch");
const { handle } = require("../routes/file");
const { makeService, tempFolder, tempProject } = require("./support/sandbox");

async function getFile(service, filePath) {
  let answer = null;
  await handle({
    method: "GET",
    pathname: "/api/file",
    url: new URL(`http://x/api/file?path=${encodeURIComponent(filePath)}`),
    service,
    reply: (status, body) => { answer = { status, body }; },
  });
  return answer;
}

test("a file is not opened through a link that leads out of the project", async (t) => {
  const outside = tempFolder(t);
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  const repoRoot = tempProject(t, { "in.txt": "in", "..odd.txt": "odd" });
  fs.mkdirSync(path.join(repoRoot, "sub"));
  fs.writeFileSync(path.join(repoRoot, "sub", "deep.txt"), "deep");
  fs.symlinkSync(outside, path.join(repoRoot, "link"), "junction");
  fs.symlinkSync(path.join(repoRoot, "sub"), path.join(repoRoot, "inner"), "junction");
  const service = makeService(repoRoot);
  assert.equal((await getFile(service, path.join(repoRoot, "link", "secret.txt"))).status, 403);
  assert.throws(() => service.readFile(path.join(repoRoot, "link", "secret.txt")), /outside repo root/);
  assert.equal((await getFile(service, path.join(outside, "secret.txt"))).status, 403);
  assert.equal((await getFile(service, path.join(repoRoot, "in.txt"))).body.content, "in");
  assert.equal((await getFile(service, path.join(repoRoot, "..odd.txt"))).body.content, "odd");
  assert.equal((await getFile(service, path.join(repoRoot, "inner", "deep.txt"))).body.content, "deep");
});

test("a chat title that is not text shows as a new chat, a very long one is cut", async (t) => {
  const repoRoot = tempProject(t);
  const store = new ProjectChatStore(repoRoot);
  const titles = { object: { a: 1 }, list: ["a", "b"], number: 7, empty: "  ", long: "x".repeat(100_000), good: "Fix the\n  build" };
  const items = Object.entries(titles).map(([chatId, title]) => ({ chat_id: chatId, title, updated_at: "2026-12-01T10:00:00" }));
  fs.mkdirSync(path.dirname(store.indexFile), { recursive: true });
  fs.writeFileSync(store.indexFile, JSON.stringify([...items, { chat_id: ["good"], title: "a list for an id" }]));
  for (const { chat_id: chatId, title } of items) {
    fs.writeFileSync(store.chatFile(chatId), JSON.stringify({ chat_id: chatId, title, custom_title: title, messages: [{ role: "user", content: "find me" }] }));
  }
  const expected = { object: "New chat", list: "New chat", number: "New chat", empty: "New chat", long: "x".repeat(200), good: "Fix the build" };
  const shown = Object.fromEntries(store.listChats().map((chat) => [chat.chatId, chat.title]));
  assert.deepEqual({ ...shown, good: expected.good }, expected);
  assert.deepEqual(Object.fromEntries((await searchChats("find me", [repoRoot])).map((chat) => [chat.chatId, chat.title])), expected);
  store.saveChat("object", [{ role: "user", content: "hello" }], { model: "" });
  assert.equal(store.loadChat("object").title, "hello");
});
