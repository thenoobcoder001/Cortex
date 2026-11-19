const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The helper lives in the web app (an ES module); load it from there.
const modulePath = path.join(__dirname, "..", "..", "web", "src", "app", "chatGroups.js");
const load = () => import(pathToFileURL(modulePath).href);

const CHATS = [
  { chatId: "a", title: "A" },
  { chatId: "b", title: "B", settled: true },
  { chatId: "c", title: "C", settled: false },
  { chatId: "d", title: "D", settled: true },
];

test("splitSettledChats keeps order and separates settled chats", async () => {
  const { splitSettledChats } = await load();
  const { open, settled, activeIsSettled } = splitSettledChats(CHATS);
  assert.deepEqual(open.map((chat) => chat.chatId), ["a", "c"]);
  assert.deepEqual(settled.map((chat) => chat.chatId), ["b", "d"]);
  assert.equal(activeIsSettled, false);
});

test("splitSettledChats says when the open chat is settled", async () => {
  const { splitSettledChats } = await load();
  assert.equal(splitSettledChats(CHATS, "d").activeIsSettled, true);
  assert.equal(splitSettledChats(CHATS, "a").activeIsSettled, false);
  assert.equal(splitSettledChats(CHATS, "missing").activeIsSettled, false);
});

test("splitSettledChats copes with no chats", async () => {
  const { splitSettledChats } = await load();
  assert.deepEqual(splitSettledChats(undefined), { open: [], settled: [], activeIsSettled: false });
  assert.deepEqual(splitSettledChats([]), { open: [], settled: [], activeIsSettled: false });
});
