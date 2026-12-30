"use strict";

// One odd chat file must not blank the window.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { makeService, runTurn, tempProject } = require("./support/sandbox");
const { loadWeb } = require("./support/webModule");

test("steps that are not steps are dropped when a chat is opened", async (t) => {
  const service = makeService(tempProject(t));
  const step = { id: "1", kind: "command", label: "npm test", status: "done" };
  const chatId = service.chatStore.createChat([
    { role: "user", content: "go" },
    { role: "assistant", content: "a", activity: { steps: [null, step, "no", 3] } },
    { role: "assistant", content: "b", activity: { steps: "no" } },
  ], { model: "claude:claude-haiku-5-5" });
  const file = service.chatStore.chatFile(chatId);
  const payload = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...payload, messages: [null, 7, ...payload.messages] }));
  const { messages } = service.activateChat(chatId);
  assert.deepEqual(messages.map((message) => message.activity?.steps), [undefined, [step], []]);
  const { default: ActivityLog } = await loadWeb(t, "/src/components/ActivityLog.jsx");
  for (const message of messages) renderToStaticMarkup(createElement(ActivityLog, { activity: message.activity }));
});

test("a chat that fails to draw shows a message instead, until another chat is opened", async (t) => {
  const { default: ChatErrorBoundary } = await loadWeb(t, "/src/components/ChatErrorBoundary.jsx");
  const boundary = new ChatErrorBoundary({ chatId: "a", children: "the chat" });
  boundary.setState = (next) => Object.assign(boundary.state, next);
  assert.equal(boundary.render(), "the chat");
  Object.assign(boundary.state, ChatErrorBoundary.getDerivedStateFromError(new Error("x")));
  assert.match(renderToStaticMarkup(boundary.render()), /This chat can&#x27;t be shown/);
  boundary.componentDidUpdate({ chatId: "a" });
  assert.equal(boundary.state.failed, true);
  boundary.componentDidUpdate({ chatId: "b" });
  assert.equal(boundary.state.failed, false);
});

test("a chat file that is damaged or held says so, and is never written over", async (t) => {
  const service = makeService(tempProject(t));
  const { chatId } = (await runTurn(service)).at(-1);
  service.newChat();
  const file = service.chatStore.chatFile(chatId);
  fs.writeFileSync(file, "{ half a ch");
  assert.throws(() => service.activateChat(chatId), /This chat's file is damaged.*still in the project, unchanged/);
  assert.throws(() => service.getChatMessages(chatId), /damaged/);
  await assert.rejects(runTurn(service, { chatId }), /damaged/);
  assert.equal(fs.readFileSync(file, "utf8"), "{ half a ch");

  const { readFileSync } = fs;
  t.after(() => { fs.readFileSync = readFileSync; });
  fs.readFileSync = (name, ...rest) => {
    if (name === file) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    return readFileSync(name, ...rest);
  };
  assert.throws(() => service.activateChat(chatId), /can't be opened right now: another program has its file open/);
  fs.readFileSync = readFileSync;
  fs.rmSync(file);
  assert.throws(() => service.activateChat(chatId), /Chat not found: its file is no longer in the project/);
});

test("an edit card shows project files by their short path, and any other file in full", async (t) => {
  const { pathInProject, diffInProject } = await loadWeb(t, "/src/app/projectPaths.js");
  const root = "C:\\work\\shop";
  assert.equal(pathInProject("C:\\work\\shop\\src\\cart.js", root), "src/cart.js");
  assert.equal(pathInProject("c:/Work/shop/a.js", root), "a.js");
  for (const other of ["C:\\work\\shop2\\a.js", "C:\\work\\shop\\..\\other\\a.js", "C:\\Users\\me\\.ssh\\config", "src/a.js", root]) assert.equal(pathInProject(other, root), other);
  assert.equal(pathInProject("/w/a.js", ""), "/w/a.js");
  assert.equal(pathInProject("/W/shop/a.js", "/w/shop"), "/W/shop/a.js", "names differ by case elsewhere");
  const diff = "--- a/C:\\work\\shop\\a.js\n+++ b/C:\\work\\shop\\a.js\n@@ -1 +1 @@\n-x\n+++ b/C:\\work\\shop\\a.js\n";
  assert.equal(diffInProject(diff, root), "--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-x\n+++ b/C:\\work\\shop\\a.js\n");
  assert.equal(diffInProject("print(1)", root), "print(1)");
});
