const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The helpers live in the web app (ES modules).
const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "app", name)).href);

const REPLY = { role: "assistant", content: "Done.", activity: { steps: [{ id: "a", status: "done" }], durationMs: 5 }, turnChanges: { id: "t1", files: 2 } };

test("a message resent by a status poll counts as the same", async () => {
  const { sameMessage } = await load("utils.js");
  assert.equal(sameMessage(REPLY, structuredClone(REPLY)), true);
});

test("anything a row shows makes a message different", async () => {
  const { sameMessage } = await load("utils.js");
  assert.equal(sameMessage(REPLY, { ...REPLY, content: "Done!" }), false);
  assert.equal(sameMessage(REPLY, { ...REPLY, incomplete: true }), false);
  assert.equal(sameMessage(REPLY, { ...REPLY, turnChanges: { id: "t1", files: 2, reverted: "all" } }), false);
  assert.equal(sameMessage(REPLY, { ...REPLY, activity: { steps: [{ id: "a", status: "failed" }], durationMs: 5 } }), false);
  assert.equal(sameMessage({ role: "user", content: "hi" }, { role: "user", content: "hi", pending: true }), false);
});

test("saved messages keep one identity while a reply streams", async () => {
  const { buildDisplayMessages } = await load("utils.js");
  const messages = [{ role: "user", content: "hi" }, REPLY];
  const first = buildDisplayMessages(messages, { assistantText: "a", running: true });
  const second = buildDisplayMessages(messages, { assistantText: "ab", running: true });
  assert.equal(first[0], second[0]);
  assert.equal(first[1], second[1]);
  assert.equal(second[2].content, "ab");
});

test("a stopped reply that was saved trimmed is not shown a second time", async () => {
  const { withPartialReply } = await load("utils.js");
  const saved = [{ role: "user", content: "hi" }, { role: "assistant", content: "Half an answer", incomplete: true }];
  assert.equal(withPartialReply(saved, "Half an answer\n\n"), saved);
  assert.equal(withPartialReply(saved.slice(0, 1), "Half ").length, 2, "kept when it was not saved");
  assert.equal(withPartialReply(saved, "Another").length, 3);
});

test("slow scrolling up during a reply is not pulled back", async () => {
  const { followAfterScroll } = await load("utils.js");
  // The chat grows by a line after each step, and follows if it still should.
  const read = (steps) => {
    const node = { scrollHeight: 5000, clientHeight: 800, scrollTop: 4200 };
    let state = { follow: true, top: 4200 };
    for (const step of steps) {
      node.scrollTop = Math.min(node.scrollTop + step, node.scrollHeight - node.clientHeight);
      state = followAfterScroll(state, node);
      node.scrollHeight += 24;
      if (!state.follow) continue;
      node.scrollTop = node.scrollHeight - node.clientHeight;
      state = followAfterScroll(state, node);
    }
    return { follow: state.follow, fromEnd: node.scrollHeight - node.scrollTop - node.clientHeight };
  };
  assert.deepEqual(read(Array(20).fill(-40)), { follow: false, fromEnd: 20 * 64 });
  assert.equal(read(Array(20).fill(-15)).follow, false);
  assert.equal(read([-40, -40, 60, 200]).follow, true, "back at the end, it follows again");
  assert.equal(read([-400, 50]).follow, false, "a little down, far from the end, is still reading");
  let state = { follow: true, top: 4200 };
  for (const top of [4197, 4196, 4195, 4194]) state = followAfterScroll(state, { scrollHeight: 5000, clientHeight: 800, scrollTop: top });
  assert.equal(state.follow, false, "a pixel at a time counts too");
});
