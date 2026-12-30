"use strict";

// The chat list is one small file. Losing it must not lose the chats.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ProjectChatStore } = require("../chatStore");
const { searchChats } = require("../chatSearch");
const { tempProject } = require("./support/sandbox");

const said = (text) => [{ role: "user", content: text }, { role: "assistant", content: "ok" }];

function shop(t) {
  const store = new ProjectChatStore(tempProject(t));
  const add = (title) => store.createChat(said(title), { model: "claude:claude-haiku-5-5" });
  const ids = { open: add("fix {the} cart"), settled: add("old one"), pinned: add("pinned one"), deleted: add("deleted one") };
  store.renameChat(ids.open, "Cart { broken");
  store.setChatSettled(ids.settled, true);
  store.setChatPinned(ids.pinned, true);
  store.deleteChat(ids.deleted, { keep: true });
  return { store, ids };
}
const state = (store) => store.listChats().map((chat) => [chat.title, chat.settled, chat.pinned]).sort();
const EXPECTED = [["Cart { broken", false, false], ["old one", true, false], ["pinned one", false, true]];
const asideOf = (store) => fs.readdirSync(store.storeDir).filter((name) => name.includes(".damaged-"));

for (const [what, damage] of Object.entries({
  "cut short": (file, text) => fs.writeFileSync(file, text.slice(0, -40)),
  "all zeroes, as after a power cut": (file, text) => fs.writeFileSync(file, Buffer.alloc(text.length)),
  "empty": (file) => fs.writeFileSync(file, ""),
  "missing": (file) => fs.rmSync(file),
})) {
  test(`a chat list that is ${what} is rebuilt; settled and deleted chats stay so`, (t) => {
    const { store } = shop(t);
    const text = fs.readFileSync(store.indexFile, "utf8");
    damage(store.indexFile, text);
    const damaged = fs.existsSync(store.indexFile) ? fs.readFileSync(store.indexFile) : null;
    assert.deepEqual(state(store), EXPECTED);
    assert.deepEqual(state(new ProjectChatStore(store.repoRoot)), EXPECTED);
    assert.equal(JSON.parse(fs.readFileSync(store.indexFile, "utf8")).length, 3, "saved again, as older versions read it");
    if (damaged) assert.deepEqual(fs.readFileSync(path.join(store.storeDir, asideOf(store)[0])), damaged);
    assert.equal(asideOf(store).length, damaged ? 1 : 0);
  });
}

test("without its copy, a cut list still says which chats were settled", (t) => {
  const { store } = shop(t);
  fs.rmSync(store.indexCopy);
  fs.writeFileSync(store.indexFile, fs.readFileSync(store.indexFile, "utf8").slice(0, -30));
  const chats = Object.fromEntries(store.listChats().map((chat) => [chat.title, chat]));
  assert.equal(chats["old one"].settled, true);
  assert.equal(Object.keys(chats).length, 3);
});

test("an unreadable chat keeps its place in a rebuilt list", (t) => {
  const { store, ids } = shop(t);
  fs.writeFileSync(store.chatFile(ids.open), "{ half");
  fs.writeFileSync(store.chatFile("20260101T000000-abcdef"), "{ half");
  fs.writeFileSync(path.join(store.storeDir, "notes.json"), "{}");
  fs.rmSync(store.indexFile);
  assert.deepEqual(store.listChats().map((chat) => chat.title).sort(), ["Cart { broken", "Unreadable chat", "old one", "pinned one"]);
});

test("a list another program holds is not taken for an empty one", async (t) => {
  const { store, ids } = shop(t);
  assert.equal(store.listChats().length, 3);
  const { readFileSync } = fs;
  t.after(() => { fs.readFileSync = readFileSync; });
  const before = readFileSync(store.indexFile, "utf8");
  fs.readFileSync = (file, ...rest) => {
    if (file === store.indexFile) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    return readFileSync(file, ...rest);
  };
  assert.equal(store.listChats().length, 3);
  assert.throws(() => store.setChatSettled(ids.open, true), /EBUSY/);
  const files = fs.readdirSync(store.storeDir).filter((name) => name.endsWith(".json")).length;
  assert.throws(() => store.createChat(said("new"), { model: "" }), /EBUSY/);
  assert.equal(fs.readdirSync(store.storeDir).filter((name) => name.endsWith(".json")).length, files, "no chat outside the list");
  fs.readFileSync = readFileSync;
  assert.equal(readFileSync(store.indexFile, "utf8"), before);
});

test("the list and the chats are never written halfway", (t) => {
  const { store, ids } = shop(t);
  const written = [];
  const { writeFileSync } = fs;
  t.after(() => { fs.writeFileSync = writeFileSync; });
  fs.writeFileSync = (file, ...rest) => { written.push(String(file)); return writeFileSync(file, ...rest); };
  store.saveChat(ids.open, said("more"), { model: "" });
  store.renameChat(ids.open, "Other");
  assert.ok(written.length && written.every((file) => file.endsWith(".tmp")), written.join("\n"));
  assert.deepEqual(fs.readdirSync(store.storeDir).filter((name) => name.endsWith(".tmp")), []);
});

test("a project without chats gets no list, and search finds rebuilt chats", async (t) => {
  const empty = new ProjectChatStore(tempProject(t));
  assert.deepEqual(empty.listChats(), []);
  assert.equal(fs.existsSync(empty.storeDir), false);
  const { store } = shop(t);
  fs.writeFileSync(store.indexFile, "[");
  const found = await searchChats("cart", [store.repoRoot]);
  assert.match(JSON.stringify(found), /Cart \{ broken/);
});
