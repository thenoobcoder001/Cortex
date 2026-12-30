"use strict";

// Another program (a backup, a sync tool, an editor) can hold a chat's file at
// the moment a turn ends. The reply must not be lost by that.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { makeService, runTurn, tempProject } = require("./support/sandbox");

// Writing to `held.file` fails until `held.file` is cleared. Reading works, as
// with most programs that hold a file on Windows.
function holdable(t) {
  const held = { file: "", tries: 0 };
  const { renameSync, writeFileSync } = fs;
  t.after(() => Object.assign(fs, { renameSync, writeFileSync }));
  const guard = (target) => {
    if (!held.file || target !== held.file) return;
    held.tries += 1;
    throw Object.assign(new Error(`EBUSY: resource busy or locked, open '${target}'`), { code: "EBUSY" });
  };
  fs.renameSync = (from, to) => { guard(to); return renameSync(from, to); };
  fs.writeFileSync = (file, ...rest) => { guard(file); return writeFileSync(file, ...rest); };
  return held;
}

// A chat with one finished turn, and a second one whose file is held when it ends.
async function heldTurn(t, { release = null } = {}) {
  const held = holdable(t);
  const repoRoot = tempProject(t);
  let service = null;
  service = makeService(repoRoot, { work: async () => {
    if (service.turns) held.file = service.chatStore.chatFile(service.activeChatId);
    service.turns = (service.turns || 0) + 1;
    return `reply ${service.turns}`;
  } });
  const first = (await runTurn(service)).at(-1);
  if (release !== null) setTimeout(() => { held.file = ""; }, release);
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 20);
  const events = await runTurn(service, { chatId: first.chatId });
  clearInterval(timer);
  const onDisk = () => JSON.parse(fs.readFileSync(service.chatStore.chatFile(first.chatId), "utf8")).messages.map((message) => message.content);
  return { held, repoRoot, service, chatId: first.chatId, last: events.at(-1), ticks, onDisk };
}

test("a reply waits for a file that is held for a moment, without stopping the backend", async (t) => {
  const { last, ticks, onDisk } = await heldTurn(t, { release: 500 });
  assert.equal(last.type, "completed");
  assert.equal(onDisk().at(-1), "reply 2");
  assert.deepEqual(last.snapshot.unsavedChatIds, []);
  // About 25 on an idle PC and fewer on a busy one; a backend that stands still has none.
  assert.ok(ticks > 3, `the backend kept running (${ticks})`);
});

test("a reply that can't be saved stays in the chat, says so, and can be saved again", async (t) => {
  const { held, repoRoot, service, chatId, last, onDisk } = await heldTurn(t);
  assert.equal(last.type, "completed");
  assert.equal(last.snapshot.messages.at(-1).content, "reply 2");
  assert.deepEqual(last.snapshot.unsavedChatIds, [chatId]);
  assert.notEqual(onDisk().at(-1), "reply 2");
  assert.throws(() => service.saveChatAgain(chatId, repoRoot), /still can't be written/);

  // It is there when the chat is left and opened again.
  service.newChat();
  assert.equal(service.activateChat(chatId).messages.at(-1).content, "reply 2");

  // A message that can't be saved is refused in plain words.
  await assert.rejects(runTurn(service, { chatId }), /Your message was not sent: .*Another program may have it open/);

  held.file = "";
  assert.deepEqual(service.saveChatAgain(chatId, repoRoot).unsavedChatIds, []);
  assert.equal(onDisk().at(-1), "reply 2");
});

test("a message refused because the chat list is held doesn't stay in the chat's file", async (t) => {
  // Also with a reply that is still waiting to be saved: that one stays.
  for (const lastReply of ["reply 1", "reply 2"]) {
    const { held, service, chatId, onDisk } = await heldTurn(t, { release: lastReply === "reply 1" ? 0 : null });
    if (lastReply === "reply 1") {
      held.file = "";
      service.chatStore.saveChat(chatId, service.chatStore.loadChat(chatId).messages.slice(0, 2));
    }
    held.file = service.chatStore.indexFile;
    await assert.rejects(runTurn(service, { chatId }), /Your message was not sent: /);
    assert.equal(onDisk().at(-1), lastReply);
    assert.equal(service.activateChat(chatId).messages.at(-1).content, lastReply);
    // Sent again, it is there once. (heldTurn holds the chat's file at the end of each turn.)
    held.file = "";
    assert.equal((await runTurn(service, { chatId })).at(-1).type, "completed");
    held.file = "";
    service.saveChatAgain(chatId, service.repoRoot);
    assert.deepEqual(onDisk().slice(-3), [lastReply, onDisk()[0], "reply 3"]);
  }
});

test("closing Cortex tries once more", async (t) => {
  const { held, service, onDisk } = await heldTurn(t);
  held.file = "";
  await service.stopAll();
  assert.equal(onDisk().at(-1), "reply 2");
});

// What the next start of Cortex finds: nothing is left in memory.
function restart(t, repoRoot) {
  const file = require.resolve("../chatStore");
  delete require.cache[file];
  const { ProjectChatStore } = require("../chatStore");
  t.after(() => { delete require.cache[file]; });
  return new ProjectChatStore(repoRoot);
}

const texts = (store, chatId) => store.loadChat(chatId).messages.map((message) => message.content);

test("a reply whose file stays held is there after closing Cortex, or a crash", async (t) => {
  const { held, repoRoot, service, chatId, last, onDisk } = await heldTurn(t);
  assert.deepEqual(last.snapshot.unsavedAtRisk, []);
  await service.stopAll();
  assert.notEqual(onDisk().at(-1), "reply 2");

  // Still held at the next start: it is shown all the same.
  let store = restart(t, repoRoot);
  assert.equal(texts(store, chatId).at(-1), "reply 2");
  assert.deepEqual(store.unsavedChats(), [chatId]);

  held.file = "";
  store = restart(t, repoRoot);
  const { model, title } = store.loadChat(chatId);
  assert.deepEqual([onDisk().at(-1), title, model], ["reply 2", last.snapshot.messages[0].content, last.snapshot.config.model]);
  assert.deepEqual(store.unsavedChats(), []);
  assert.deepEqual(fs.readdirSync(store.storeDir).filter((name) => name.includes("unsaved")), []);
});

test("a copy never replaces what was said in the chat since, nor brings back a deleted chat", async (t) => {
  const { held, repoRoot, service, chatId } = await heldTurn(t);
  await service.stopAll();
  held.file = "";
  const { storeDir } = service.chatStore;
  const file = service.chatStore.chatFile(chatId);
  const copy = fs.readFileSync(`${file}.unsaved`, "utf8");
  // An older Cortex, which doesn't know the copy, went on in the chat.
  const chat = JSON.parse(fs.readFileSync(file, "utf8"));
  chat.messages.push({ role: "assistant", content: "another answer" }, { role: "user", content: "thanks" });
  fs.writeFileSync(file, JSON.stringify(chat));
  let store = restart(t, repoRoot);
  assert.equal(texts(store, chatId).at(-1), "thanks");
  const other = store.listChats().find((item) => /reply saved later/.test(item.title));
  assert.equal(texts(store, other.chatId).at(-1), "reply 2");
  assert.equal(store.listChats().length, 2);

  // One that the chat holds already, or whose chat is gone, is only removed.
  for (const change of [() => { store.saveChat(chatId, JSON.parse(copy).messages); }, () => { fs.rmSync(file); }]) {
    change();
    fs.writeFileSync(`${file}.unsaved`, copy);
    store = restart(t, repoRoot);
    store.loadChat(chatId);
    assert.deepEqual(fs.readdirSync(storeDir).filter((name) => name.includes("unsaved")), []);
    assert.equal(store.listChats().length, 2);
  }
  assert.equal(fs.existsSync(file), false);
});

test("with no room for a copy, the window says that closing loses the reply", async (t) => {
  const { writeFileSync } = fs;
  fs.writeFileSync = (file, ...rest) => {
    if (String(file).includes(".unsaved")) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
    return writeFileSync(file, ...rest);
  };
  const { chatId, last } = await heldTurn(t);
  t.after(() => { fs.writeFileSync = writeFileSync; }); // after heldTurn has put back what it found
  assert.deepEqual([last.snapshot.unsavedChatIds, last.snapshot.unsavedAtRisk], [[chatId], [chatId]]);
});

test("closing doesn't wait for a chat file that is held", async (t) => {
  const held = holdable(t);
  const repoRoot = tempProject(t);
  let begun = () => {};
  const working = new Promise((resolve) => { begun = resolve; });
  const service = makeService(repoRoot, { work: async ({ signal, onOutput }) => {
    held.file = service.chatStore.chatFile(service.activeChatId);
    onOutput("half a reply");
    begun();
    await new Promise((_, reject) => { signal.addEventListener("abort", () => reject(Object.assign(new Error("stopped"), { name: "InterruptError", partialText: "half a reply" }))); });
  } });
  const turn = runTurn(service);
  await working;
  const { activeChatId: chatId } = service;
  const start = Date.now();
  await service.stopAll();
  assert.ok(Date.now() - start < 2500, `${Date.now() - start} ms`);
  await turn;
  held.file = "";
  assert.equal(texts(restart(t, repoRoot), chatId).at(-1), "half a reply");
});

test("the chat's name survives a save after its file was held for reading too", async (t) => {
  const repoRoot = tempProject(t);
  const service = makeService(repoRoot);
  const { chatId } = (await runTurn(service)).at(-1);
  service.renameChat(chatId, "My name for it");
  const { readFileSync } = fs;
  t.after(() => { fs.readFileSync = readFileSync; });
  fs.readFileSync = (file, ...rest) => {
    if (file === service.chatStore.chatFile(chatId)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    return readFileSync(file, ...rest);
  };
  assert.equal(service.chatStore.saveOrKeep(chatId, [{ role: "user", content: "x" }], { model: "" }), false);
  fs.readFileSync = readFileSync;
  service.saveChatAgain(chatId);
  assert.equal(service.listChats().find((chat) => chat.chatId === chatId).title, "My name for it");
});
