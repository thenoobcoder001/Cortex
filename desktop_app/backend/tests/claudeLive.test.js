"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ClaudeLive } = require("../claudeLive");
const { ClaudeCliProvider } = require("../providers");

const FAKE = path.join(__dirname, "fixtures", "fake-claude.js");
const user = (content) => [{ role: "system", content: "Standing instructions" }, { role: "user", content: "older request" }, { role: "assistant", content: "older reply" }, { role: "user", content }];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pid = (text) => Number(/pid (\d+)/.exec(text)[1]);
const alive = (id) => { try { process.kill(id, 0); return true; } catch { return false; } };

function setup(t, live = {}) {
  const provider = new ClaudeCliProvider(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-live-")));
  provider.resolveCli = () => ({ command: process.execPath, argsPrefix: [FAKE] });
  provider.live = new ClaudeLive({ minFreeBytes: 0, ...live });
  t.after(() => provider.live.closeAll());
  const asked = [];
  const options = { chatId: "chat-1", keepReady: true, permissionMode: "full-access", instructionsChanged: false, askApproval: async (summary) => { asked.push(summary); return { decision: "approve" }; } };
  const say = (text, extra = {}, model = "claude:claude-haiku-5-5:low") => provider.chatCompletionStreamRaw(user(text), model, { ...options, ...extra });
  return { provider, asked, say };
}

test("the next message goes to the same process, and only the new message is sent", async (t) => {
  const { say } = setup(t);
  const first = await say("one");
  assert.match(first, /older request/);
  const second = await say("two");
  assert.equal(pid(second), pid(first));
  assert.match(second, /got two$/);
  assert.match(await say("three", { instructionsChanged: true }), /Standing instructions\s+three$/);
});

test("another permission mode, effort, model or settings file never reuses the process", async (t) => {
  const { provider, say } = setup(t);
  const seen = [pid(await say("full"))];
  const next = async (...args) => {
    const text = await say(...args);
    assert.ok(!seen.includes(pid(text)));
    assert.equal(alive(seen.at(-1)), false, "the old process is gone before the new one answers");
    assert.match(text, /--resume/);
    seen.push(pid(text));
    return text;
  };
  const supervised = await next("supervised", { permissionMode: "supervised" });
  assert.ok(!supervised.includes("--dangerously-skip-permissions"));
  assert.match(supervised, /"--permission-prompt-tool","stdio"/);
  assert.ok(!(await next("read", { permissionMode: "read-only" })).includes("--permission-prompt-tool"));
  await next("effort", { permissionMode: "read-only" }, "claude:claude-haiku-5-5:high");
  await next("model", { permissionMode: "read-only" }, "claude:claude-sonnet-5-6:high");
  fs.writeFileSync(path.join(provider.repoRoot, "CLAUDE.md"), "new rules");
  await next("settings", { permissionMode: "read-only" }, "claude:claude-sonnet-5-6:high");
});

test("approvals go to the turn that is running, with its own answer", async (t) => {
  const { asked, say } = setup(t);
  assert.match(await say("RUN"), /^allow/);
  assert.equal(asked[0].command, "echo hi");
  assert.match(await say("RUN", { askApproval: async () => ({ decision: "decline", message: "not this time" }) }), /^deny: not this time/);
  assert.match(await say("RUN", { askApproval: async () => { throw new Error("gone"); } }), /^deny/);
  assert.equal(asked.length, 1);
});

for (const [what, message] of [["speaks", "LATER-TEXT"], ["asks for a tool", "LATER-ASK"]]) {
  test(`a kept process that ${what} between turns is stopped and reported`, async (t) => {
    const { provider, asked, say } = setup(t);
    const strays = [];
    provider.live.onStray = (stray) => strays.push(stray);
    const id = pid(await say(message));
    assert.equal(provider.live.kept.size, 1);
    await wait(1500);
    assert.equal(alive(id), false);
    assert.equal(provider.live.kept.size, 0);
    assert.equal(asked.length, 0, "nobody is asked and nothing is approved");
    assert.equal(strays[0].chatId, "chat-1");
    assert.equal(strays[0].repoRoot, provider.repoRoot);
  });
}

test("one with background work, or too little free memory, is not kept", async (t) => {
  const { provider, say } = setup(t, { backgroundMs: 300 });
  await say("BACKGROUND");
  assert.equal(provider.live.kept.size, 0);
  provider.live.minFreeBytes = Infinity;
  await say("one");
  assert.equal(provider.live.kept.size, 0);
});

test("a turn waits for the command it left running, and still asks for approval", async (t) => {
  const { asked, say } = setup(t);
  const text = await say("BACKGROUND-ENDS");
  assert.match(text, /got [^]*background allow$/);
  assert.equal(asked[0].command, "echo after");
});

test("what Claude does after its answer still belongs to the turn", async (t) => {
  const { say } = setup(t);
  const steps = [];
  const text = await say("AFTERWARDS", { keepReady: false, onEvent: (type, step) => steps.push([type, step.kind || step.ok]) });
  assert.match(text, /started\s+finished$/);
  assert.deepEqual(steps, [["tool_call", "edit"], ["tool_result", true]]);
});

test("it closes after the idle time, and only so many are kept", async (t) => {
  const { provider, say } = setup(t, { maxIdle: 2, idleMs: 700 });
  const ids = [];
  for (const chatId of ["a", "b", "c"]) ids.push(pid(await say("one", { chatId })));
  assert.deepEqual([...provider.live.kept.keys()], ["b", "c"]);
  await wait(2500);
  assert.deepEqual(ids.map(alive), [false, false, false]);
  assert.equal(provider.live.kept.size, 0);
});

test("a crash, Stop and a lost session all leave a chat that works", async (t) => {
  const { provider, say } = setup(t);
  await say("one");
  await assert.rejects(say("CRASH"), /exit code 3/);
  assert.match(await say("two"), /got two$/);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  await assert.rejects(say("HANG", { signal: stop.signal }), { name: "InterruptError" });
  assert.equal(provider.live.kept.size, 0);
  assert.match(await say("STALE"), /older request/);
});

test("a process that isn't kept is gone before the chat's next one starts", async (t) => {
  const { provider, say } = setup(t);
  const first = pid(await say("one", { keepReady: false }));
  assert.equal(provider.live.kept.size, 0);
  assert.notEqual(pid(await say("two", { keepReady: false })), first);
  assert.equal(alive(first), false);
});

test("two that close for one chat are both gone before the next one starts", async (t) => {
  const { provider, say } = setup(t);
  provider.resolveCli = () => ({ command: process.execPath, argsPrefix: [FAKE, "--fake-exit-ms=700"] });
  const first = pid(await say("one"));
  const [{ process: slow }] = provider.live.kept.values();
  void provider.live.drop("chat-1");
  void provider.live.end("chat-1", { close: async () => {} });
  assert.match(await say("two"), /got two$/);
  assert.equal(slow.dead, true);
  assert.equal(alive(first), false);
});

test("an agent that dies ends the turn at once, without quoting unrelated warnings", async (t) => {
  const { say } = setup(t);
  const started = Date.now();
  await assert.rejects(say("CRASH-SLOW"), (error) => /exit code 3/.test(error.message) && !/unrelated/.test(error.message));
  assert.ok(Date.now() - started < 2500, `${Date.now() - started} ms`);
});

test("lines and requests that make no sense are refused, and nothing stops", async (t) => {
  const { asked, say } = setup(t);
  assert.match(await say("MALFORMED"), /deny: Cortex could not read this request/);
  assert.deepEqual(asked, []);
  await assert.rejects(say("one", { onFinalAnswer: () => { throw new Error("broken"); } }), /could not read what Claude sent: broken/);
  assert.match(await say("two"), /got two$/);
});

test("a message that starts with a slash is text, not a Claude command", async (t) => {
  const { say } = setup(t);
  await say("one");
  assert.match(await say("/clear"), /got The user wrote:\s+\/clear$/);
  assert.match(await say("  /model opus"), /got The user wrote:\s+\/model opus$/);
  assert.match(await say("a /path in it"), /got a \/path in it$/);
  // The same for one added while Claude works.
  let added = null;
  const text = await say("HANG-UNTIL-NEXT", { onSteerReady: (give) => { added ??= give("/compact"); } });
  assert.equal(await added, true);
  assert.match(text, /got The user wrote:\s+\/compact$/);
});

test("a message the session may have missed goes with the next one", async (t) => {
  const { say } = setup(t);
  await say("one");
  assert.match(await say("two", { unread: 3 }), /got Conversation context:\s+user: older request\s+assistant: older reply\s+Latest request:\s+two$/);
});

test("warming starts the process the message then uses", async (t) => {
  const { provider, say } = setup(t);
  const model = "claude:claude-haiku-5-5:low";
  await provider.warm(`new:${provider.repoRoot}`, model, { permissionMode: "full-access", askApproval: () => ({ decision: "approve" }) });
  const [{ process: ready }] = provider.live.kept.values();
  assert.equal(pid(await say("first", { chatId: "brand-new" })), ready.child.pid);
  assert.deepEqual([...provider.live.kept.keys()], ["brand-new"]);
});

test("a background task that is stopped without a word does not hold the turn", async (t) => {
  const { say } = setup(t);
  const { REPORT_WAIT_MS } = require("../claudeLive");
  const started = Date.now();
  assert.match(await say("BACKGROUND-KILLED"), /BACKGROUND-KILLED/);
  assert.ok(Date.now() - started < REPORT_WAIT_MS + 5000);
});
