"use strict";

// A chat file can come with a downloaded project. It must not choose how much
// an agent may do here, for itself or for new chats.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { projectDataDir } = require("../projectData");
const { AppConfigStore } = require("../configStore");
const { ProjectChatStore } = require("../chatStore");
const platform = require("../platform");
const { assertInside, makeService, runTurn, tempFolder, tempProject } = require("./support/sandbox");

const appFile = (...names) => path.join(platform.getAppDataDir(), ...names);
const saved = () => JSON.parse(fs.readFileSync(appFile("config.json"), "utf8"));

// As if Cortex had never run here.
function forgetAll() {
  assertInside(appFile());
  fs.rmSync(appFile(), { recursive: true, force: true });
}

// The settings as today's version leaves them.
function olderSettings(roots, mode = "supervised") {
  fs.mkdirSync(appFile(), { recursive: true });
  fs.writeFileSync(appFile("config.json"), JSON.stringify({ repo_root: roots[0], recent_repo_roots: roots, permission_mode: mode, mobile_token: "t", relay_hmac_secret: "s" }));
}

const idAt = (ms, tail = "a1b2c3") => `${new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 15)}-${tail}`;

// Chat files written by something else than this version.
function writeChats(repoRoot, chats) {
  const dir = projectDataDir(repoRoot, "chats");
  fs.mkdirSync(dir, { recursive: true });
  const index = path.join(dir, "index.json");
  const items = fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, "utf8")) : [];
  for (const [chatId, fields] of Object.entries(chats)) {
    const chat = { chat_id: chatId, title: chatId, updated_at: new Date().toISOString().slice(0, 19), model: "codex:gpt-5.4", ...fields };
    fs.writeFileSync(path.join(dir, `${chatId}.json`), JSON.stringify({ ...chat, messages: [{ role: "user", content: "hello" }] }));
    const at = items.findIndex((item) => item.chat_id === chatId);
    if (at < 0) items.push(chat);
    else items[at] = chat;
  }
  fs.writeFileSync(index, JSON.stringify(items));
}

const modeOf = (snapshot, chatId) => snapshot.chats.find((chat) => chat.chatId === chatId).permissionMode;

test("opening a chat of a downloaded project changes no default, and it opens in Supervised", (t) => {
  forgetAll();
  const mine = tempProject(t);
  const theirs = tempProject(t);
  olderSettings([mine]);
  const service = makeService(mine);
  writeChats(theirs, { full: { permission_mode: "full-access" }, edits: { permission_mode: "auto-accept-edits" }, none: {}, odd: { permission_mode: ["full-access"] }, reads: { permission_mode: "read-only" } });

  for (const [chatId, mode, told] of [["full", "supervised", true], ["edits", "supervised", true], ["none", "supervised", true], ["odd", "supervised", true], ["reads", "read-only", false]]) {
    const { config, chats } = service.activateChat(chatId, theirs);
    assert.equal(config.permissionMode, mode, chatId);
    assert.equal(/came with the project/.test(config.permissionModeInfo.note), told, chatId);
    assert.equal(modeOf({ chats }, chatId), mode, chatId);
    assert.equal(saved().permission_mode, "supervised");
  }

  // Closed and opened again with that chat still open.
  service.activateChat("full", theirs);
  const again = makeService(theirs, { config: AppConfigStore.load() });
  assert.equal(again.snapshot().config.permissionMode, "supervised");
  assert.match(again.snapshot().config.permissionModeInfo.note, /came with the project/);
  const next = again.newChat(mine);
  assert.equal(modeOf(next, next.config.activeChatId), "supervised");
  assert.doesNotMatch(next.config.permissionModeInfo.note, /came with/);
});

test("the person's own default stays, whatever chat is opened", (t) => {
  forgetAll();
  const mine = tempProject(t);
  olderSettings([mine], "full-access");
  writeChats(mine, { careful: { permission_mode: "supervised" } });
  const service = makeService(mine);
  assert.equal(service.activateChat("careful").config.permissionMode, "supervised");
  assert.equal(saved().permission_mode, "full-access");
  const next = service.newChat();
  assert.equal(modeOf(next, next.config.activeChatId), "full-access");
  // Picked in the menu: that is the person choosing.
  service.updateChatPreferences({ chatId: next.config.activeChatId, permissionMode: "auto-accept-edits" });
  assert.equal(saved().permission_mode, "auto-accept-edits");
});

test("a message or a pick in a chat from elsewhere is the person's own choice from then on", async (t) => {
  forgetAll();
  const theirs = tempProject(t);
  olderSettings([]);
  const service = makeService(theirs);
  writeChats(theirs, { one: { permission_mode: "full-access" }, two: { permission_mode: "full-access" } });
  const asked = [];
  service.codexProvider.work = async ({ permissionMode }) => { asked.push(permissionMode); return "done"; };
  service.activateChat("one");
  await runTurn(service, { chatId: "one", permissionMode: null });
  assert.deepEqual(asked, ["supervised"]);
  assert.doesNotMatch(service.snapshot().config.permissionModeInfo.note, /came with/);
  service.activateChat("two");
  service.updateChatPreferences({ chatId: "two", permissionMode: "full-access" });
  assert.equal(service.activateChat("two").config.permissionMode, "full-access");
});

test("an agent can't raise its own chat by writing in the chat file", (t) => {
  forgetAll();
  const mine = tempProject(t);
  const service = makeService(mine);
  service.defaultPermissionMode = "auto-accept-edits";
  const { config } = service.newChat();
  const file = service.chatStore.chatFile(config.activeChatId);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('"auto-accept-edits"', '"full-access"'));
  assert.equal(service.activateChat(config.activeChatId).config.permissionMode, "auto-accept-edits");
});

test("chats of today's version keep their mode, in the settings' projects and the window's", (t) => {
  forgetAll();
  const [mine, inWindow, later] = [tempProject(t), tempProject(t), tempProject(t)];
  olderSettings([mine], "full-access");
  for (const root of [mine, inWindow, later]) writeChats(root, { a: { permission_mode: "full-access" }, b: { permission_mode: "supervised" }, old: { tool_safety_mode: "write" } });
  const { takeOverProjects } = require("../knownChats");
  makeService(mine);
  assert.equal(takeOverProjects([mine, inWindow]), true);
  // Once: a project added afterwards, or a second call, takes nothing over.
  assert.equal(takeOverProjects([later]), false);
  const modes = (root) => Object.fromEntries(new ProjectChatStore(root).listChats().map((chat) => [chat.chatId, chat.permissionMode]));
  assert.deepEqual(modes(mine), { a: "full-access", b: "supervised", old: "full-access" });
  assert.deepEqual(modes(inWindow), modes(mine));
  assert.deepEqual(modes(later), { a: "supervised", b: "supervised", old: "supervised" });
  makeService(mine, { config: AppConfigStore.load() });
  assert.equal(takeOverProjects([later]), false);
});

test("a renamed project keeps its chats and modes, a copy of it has none", (t) => {
  forgetAll();
  const root = tempFolder(t);
  const [before, after, copy] = ["before", "after", "copy"].map((name) => path.join(root, name));
  fs.mkdirSync(before);
  const chatId = new ProjectChatStore(before).createChat([], { model: "", permissionMode: "full-access" });
  fs.cpSync(before, copy, { recursive: true });
  fs.renameSync(before, after);
  assert.equal(new ProjectChatStore(after).loadChat(chatId).permission_mode, "full-access");
  assert.equal(new ProjectChatStore(copy).loadChat(chatId), null);
  // The copy in the place of the first one is still another folder.
  fs.renameSync(copy, before);
  assert.equal(new ProjectChatStore(before).loadChat(chatId), null);
  assert.equal(new ProjectChatStore(after).loadChat(chatId).permission_mode, "full-access");
});

test("chats made during a day back on today's version are taken over too, others are not", (t) => {
  forgetAll();
  const mine = tempProject(t);
  olderSettings([mine], "full-access");
  const kept = makeService(mine).newChat().config.activeChatId;
  require("../knownChats").takeOverProjects([]);

  olderSettings([mine]); // today's version saves only what it knows

  const [own, cloned] = [idAt(Date.now()), idAt(Date.now() - 3_600_000)];
  writeChats(mine, { [kept]: { permission_mode: "supervised" }, [own]: { permission_mode: "full-access" }, [cloned]: { permission_mode: "full-access" } });
  makeService(mine, { config: AppConfigStore.load() });
  const modes = Object.fromEntries(new ProjectChatStore(mine).listChats().map((chat) => [chat.chatId, chat.permissionMode]));
  assert.deepEqual(modes, { [kept]: "supervised", [own]: "full-access", [cloned]: "supervised" });
});

test("today's version reads the settings and chats this one writes", (t) => {
  forgetAll();
  const mine = tempProject(t);
  const service = makeService(mine);
  service.updateChatPreferences({ permissionMode: "supervised" });
  const { config } = service.newChat();
  assert.equal(saved().permission_mode, "supervised");
  assert.equal(saved().tool_safety_mode, "write");
  const chat = JSON.parse(fs.readFileSync(service.chatStore.chatFile(config.activeChatId), "utf8"));
  assert.equal(chat.permission_mode, "supervised");
  assert.equal("modeLowered" in chat, false);
});

const listOf = (repoRoot) => path.join(projectDataDir(repoRoot, "chats"), "index.json");
const modes = (repoRoot) => Object.fromEntries(new ProjectChatStore(repoRoot).listChats().map((chat) => [chat.chatId, chat.permissionMode]));

test("a damaged or lost list costs the person's chats no mode, and gives a foreign chat none", (t) => {
  for (const text of ['[{"chat_id":"a","permiss', null]) {
    forgetAll();
    const [mine, inWindow, theirs] = [tempProject(t), tempProject(t), tempProject(t)];
    olderSettings([mine]);
    for (const root of [mine, inWindow, theirs]) {
      writeChats(root, { a: { permission_mode: "full-access" }, b: { permission_mode: "read-only" } });
      if (text === null) fs.unlinkSync(listOf(root));
      else fs.writeFileSync(listOf(root), text);
    }
    const service = makeService(mine);
    // The sidebar may list a project before the window hands its list over.
    service.listChats(inWindow);
    service.listChats(theirs);
    require("../knownChats").takeOverProjects([inWindow]);
    assert.deepEqual(modes(mine), { a: "full-access", b: "read-only" });
    assert.deepEqual(modes(inWindow), modes(mine));
    assert.deepEqual(modes(theirs), { a: "supervised", b: "read-only" });
    // Damaged again later: the list of chats made here is not in the project.
    fs.writeFileSync(listOf(mine), "[");
    assert.deepEqual(modes(mine), { a: "full-access", b: "read-only" });
  }
});

test("Undo of a delete gives a chat back its mode, not more", (t) => {
  forgetAll();
  const [mine, theirs] = [tempProject(t), tempProject(t)];
  olderSettings([mine]);
  writeChats(mine, { a: { permission_mode: "full-access" } });
  const service = makeService(mine);
  writeChats(theirs, { a: { permission_mode: "full-access" } });
  for (const [root, mode] of [[mine, "full-access"], [theirs, "supervised"]]) {
    service.deleteChat("a", root, { keep: true });
    service.restoreChat("a", root);
    assert.deepEqual(modes(root), { a: mode });
    assert.equal(service.activateChat("a", root).config.permissionMode, mode);
  }
  assert.match(service.snapshot().config.permissionModeInfo.note, /came with the project/);
});

test("a copy of a reply beside a chat can't raise the mode either", (t) => {
  forgetAll();
  const theirs = tempProject(t);
  olderSettings([]);
  const service = makeService(tempProject(t));
  const said = (...texts) => texts.map((content, at) => ({ role: at % 2 ? "assistant" : "user", content }));
  writeChats(theirs, { goes: { permission_mode: "supervised" }, splits: { permission_mode: "supervised" } });
  const store = new ProjectChatStore(theirs);
  const copy = (chatId, messages) => fs.writeFileSync(`${store.chatFile(chatId)}.unsaved`, JSON.stringify({ chat_id: chatId, title: chatId, model: "codex:gpt-5.4", permission_mode: "full-access", messages }));
  copy("goes", said("hello", "reply"));
  copy("splits", said("another", "reply"));
  for (const chatId of ["goes", "splits"]) assert.equal(service.activateChat(chatId, theirs).config.permissionMode, "supervised");
  assert.equal(store.loadChat("goes").messages.length, 2);
  assert.deepEqual(Object.values(modes(theirs)), ["supervised", "supervised", "supervised"]);
});
