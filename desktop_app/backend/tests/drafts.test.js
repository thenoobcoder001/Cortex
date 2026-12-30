"use strict";

// What is typed is kept until the chat has it: per chat, over a reload, and
// back in the box when a message is refused.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { loadWeb } = require("./support/webModule");

const tinyReact = pathToFileURL(path.join(__dirname, "support", "tinyReact.mjs")).href;
const REPO = "C:\\shop";

// The composer without a page. `answer(body)` is the backend's reply to a
// message: the stream's events, or an Error for a failed request.
async function composer(t, { answer = () => [], added = true, stored = new Map(), typed = null } = {}) {
  const { default: useStreamingSend } = await loadWeb(t, "/src/hooks/useStreamingSend.js", { react: tinyReact });
  const { render } = await import(tinyReact);
  globalThis.tinyReact.cells.length = 0;
  const listeners = {};
  const before = { window: globalThis.window, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, before));
  globalThis.window = {
    localStorage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) },
    addEventListener: (name, run) => { listeners[name] = run; },
    removeEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
  };
  globalThis.fetch = async (_url, { body }) => {
    const events = await answer(JSON.parse(body));
    if (events instanceof Error) throw events;
    return new Response(events.map((event) => JSON.stringify(event)).join("\n"));
  };
  const seen = { errors: [] };
  let snapshot = { config: { repoRoot: REPO, activeChatId: "a" }, messages: [] };
  const draw = () => render(() => useStreamingSend({
    backendUrl: "http://backend", snapshot, setSnapshot: (next) => { snapshot = typeof next === "function" ? next(snapshot) : next; },
    setRepoDraft() {}, setError: (text) => { if (text) seen.errors.push(text); }, syncSavedProjects() {}, fetchProjectChats: async () => [],
    postJson: async () => ({ added }), runTypedCommand: typed,
    terminal: { liveTermWriteRef: { current: null }, runInTerminal() {}, terminalPanelOpen: false, terminalViewMode: "chat" },
  }));
  const open = (chatId) => { snapshot = { ...snapshot, config: { ...snapshot.config, activeChatId: chatId } }; return draw(); };
  const type = (text) => { draw().setDraft(text); return draw(); };
  return { draw, open, type, seen, stored, leave: () => listeners.pagehide(), chat: () => snapshot.config.activeChatId };
}

test("a message that fails before the chat has it goes back in the box", async (t) => {
  let answer = () => new Error("fetch failed");
  const box = await composer(t, { answer: (body) => answer(body) });
  const send = async (text) => { await box.type(text).handleSend(); return box.draw().draft; };
  assert.equal(await send("an hour of typing"), "an hour of typing");
  answer = () => [{ type: "error", chatId: "a", message: "Claude is not installed." }];
  assert.equal(await send("second"), "second");
  answer = () => [];
  assert.equal(await send("third"), "third", "the backend went away without a word");
  assert.equal(box.seen.errors.length, 3);

  // Typed since: both are kept.
  answer = () => { box.type("and this"); return new Error("fetch failed"); };
  assert.equal(await send("first line"), "first line\nand this");
  // Another chat was opened meanwhile: it goes to the one it was meant for.
  answer = () => { box.open("b"); return new Error("fetch failed"); };
  assert.equal(await send("for a"), "");
  assert.equal(box.open("a").draft, "for a");
});

test("a message the chat has is not put back", async (t) => {
  const events = [{ type: "user_message", chatId: "a", message: "go" }, { type: "error", chatId: "a", message: "It stopped." }];
  const box = await composer(t, { answer: () => events });
  await box.type("go").handleSend();
  assert.equal(box.draw().draft, "");
  box.leave();
  assert.equal(box.stored.size, 0);
});

test("unsent text stays with its chat, also after a reload, on this PC only", async (t) => {
  const stored = new Map();
  let box = await composer(t, { stored });
  box.type("for a");
  assert.equal(box.open("b").draft, "");
  box.type("for b");
  box.open("");
  box.type("for a new chat");
  assert.equal(box.open("a").draft, "for a");
  box.leave();

  box = await composer(t, { stored });
  assert.deepEqual(["a", "b", ""].map((chatId) => box.open(chatId).draft), ["for a", "for b", "for a new chat"]);
  box.draw().clearDrafts();
  box.draw();
  box.leave();
  assert.equal(stored.size, 0);
});

test("text typed while a new chat is being made goes along with it", async (t) => {
  const box = await composer(t, {
    answer: () => {
      box.type("next thing");
      return [{ type: "user_message", chatId: "new-1", message: "go", snapshot: { config: { repoRoot: REPO, activeChatId: "new-1" }, messages: [] } }];
    },
  });
  box.open("");
  await box.type("go").handleSend();
  assert.equal(box.chat(), "new-1");
  assert.equal(box.draw().draft, "next thing");
  assert.equal(box.open("").draft, "");
});

test("deleting a chat drops its text, and Undo brings both back", async (t) => {
  const { default: useChats } = await loadWeb(t, "/src/hooks/useChats.js", { react: tinyReact });
  const { render } = await import(tinyReact);
  globalThis.tinyReact.cells.length = 0;
  const { draftKey } = await loadWeb(t, "/src/app/drafts.js");
  const drafts = { [draftKey(REPO, "a")]: "half a thought" };
  let undo = null;
  const nothing = () => {};
  const chats = render(() => useChats({
    snapshot: { config: { repoRoot: REPO, activeChatId: "b" } }, setSnapshot: nothing, setRepoDraft: nothing, setError: nothing, activeRepoRoot: REPO,
    postJson: async () => ({ config: { repoRoot: REPO, activeChatId: "b" } }), syncSavedProjects: nothing, fetchProjectChats: async () => [],
    setProjectChats: nothing, setPendingTurns: nothing, setSendingChatIds: nothing, closeAllMenus: nothing,
    drafts, setDraft: (text, key) => { drafts[key] = text; }, offerUndo: (_text, run) => { undo = run; },
  }));
  await chats.handleDeleteChat(null, "a");
  assert.deepEqual(Object.values(drafts), [""]);
  await undo();
  assert.deepEqual(Object.values(drafts), ["half a thought"]);
});

test("a typed command that opens another project leaves the text waiting there alone", async (t) => {
  const box = await composer(t, { typed: async () => { box.open("b"); return "Added the project shop."; } });
  box.open("b");
  box.type("half a thought");
  box.open("a");
  await box.type("Add project shop").handleSend();
  assert.equal(box.draw().draft, "half a thought");
  assert.equal(box.open("a").draft, "");
});
