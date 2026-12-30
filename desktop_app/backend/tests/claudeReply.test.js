"use strict";
// Claude's reply as it is written: what is shown, what is saved, what is said.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ClaudeCliProvider, ClaudeReplyText } = require("../providers");
const { ActionHold, AloudHold, finishedOpening, spokenReply, takeAloud, takeCortexAction } = require("../voiceText");
const { DesktopSessionService } = require("../sessionService");

const FAKE = path.join(__dirname, "fixtures", "claude", "fake-claude.js");
const capture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", "claude", `${name}.jsonl`), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cortex-live-"));

// The CLI's events for a message.
let ids = 0;
const stream = (event, parent = null) => ({ type: "stream_event", parent_tool_use_id: parent, event });
const start = (parent) => stream({ type: "message_start", message: { id: `m${ids += 1}` } }, parent);
const open = (type = "text", parent = null) => stream({ type: "content_block_start", index: 0, content_block: type === "text" ? { type, text: "" } : { type, id: "t1", name: "Read", input: {} } }, parent);
const delta = (text, parent = null) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, parent);
const whole = (text, extra = {}) => ({ type: "assistant", parent_tool_use_id: null, message: { model: "claude", content: [{ type: "text", text }] }, ...extra });
const written = (...pieces) => [start(), open(), ...pieces.map((piece) => delta(piece)), whole(pieces.join("")), stream({ type: "content_block_stop", index: 0 })];
const tool = (id) => [
  open("tool_use"), stream({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"text\":\"no\"}" } }),
  { type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: `echo ${id}` } }] } },
  { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } },
];
const init = { type: "system", subtype: "init", session_id: "s1" };
const result = (text, extra = {}) => ({ type: "result", subtype: "success", session_id: "s1", is_error: false, result: text, ...extra });

// What is saved: Claude's own whole messages.
function saved(events) {
  const provider = new ClaudeCliProvider(os.tmpdir());
  let text = "";
  for (const event of events) {
    const content = event.type === "result" && text ? "" : provider.extractEventText(event);
    if (content) text += (text && event.type === "assistant" ? "\n\n" : "") + content;
  }
  return text;
}

function screen() {
  const seen = { text: "", pieces: [], replaced: 0 };
  return Object.assign(seen, {
    onOutput: (added) => { seen.text += added; seen.pieces.push(added); },
    onReplace: (all) => { seen.text = all; seen.replaced += 1; },
  });
}

async function run(script, { options = {}, sessionId = "" } = {}) {
  const dir = tmp();
  const file = path.join(dir, "script.json");
  const steps = (list) => list?.map((step) => (step.type ? { emit: step } : step));
  fs.writeFileSync(file, JSON.stringify({ fresh: steps(script.fresh), resumed: steps(script.resumed) }));
  const provider = new ClaudeCliProvider(dir);
  provider.resolveCli = () => ({ command: process.execPath, argsPrefix: [FAKE, file] });
  if (sessionId) Object.assign(provider, { sessionId, sessionMode: "resume_id" });
  const seen = screen();
  const events = [];
  const reply = await provider.chatCompletionStreamRaw([{ role: "user", content: "hi" }], "claude:haiku", {
    onOutput: seen.onOutput, onReplace: seen.onReplace, onEvent: (type, payload) => events.push([type, payload.id]), ...options,
  }).catch((error) => error);
  return { reply, seen, events, provider };
}

for (const name of ["tools", "agent"]) {
  test(`a real capture (${name}): saved whole, and shown without doubles`, () => {
    const events = capture(name);
    const provider = new ClaudeCliProvider(os.tmpdir());
    const seen = screen();
    const reply = new ClaudeReplyText({ onText: seen.onOutput, onReplace: seen.onReplace });
    const own = [];
    for (const event of events) {
      if (event.type === "stream_event") { reply.piece(event); continue; }
      const text = event.type === "assistant" ? provider.extractEventText(event) : "";
      reply.whole(text);
      if (text) own.push(text);
    }
    assert.equal(reply.text, saved(events));
    assert.equal(seen.text, own.join("\n\n"));
    assert.equal(seen.replaced, 0);
    assert.ok(seen.pieces.length > own.length * 3, "it came in pieces");
  });
}

test("the CLI's stream reaches the screen in pieces, with tool steps between", async () => {
  const events = [init, ...written("I'll ", "look."), ...tool("t1"), ...written("Found", " it."), ...tool("t2"), ...written("All ", "done."), result("All done.")];
  const { reply, seen, events: steps } = await run({ fresh: events });
  assert.equal(reply, "I'll look.\n\nFound it.\n\nAll done.");
  assert.equal(reply, saved(events));
  assert.equal(seen.text, reply);
  assert.deepEqual(seen.pieces, ["I'll ", "look.", "\n\nFound", " it.", "\n\nAll ", "done."]);
  assert.deepEqual(steps, [["tool_call", "t1"], ["tool_result", "t1"], ["tool_call", "t2"], ["tool_result", "t2"]]);
});

test("a CLI that sends no pieces still answers, once", async () => {
  const { reply, seen } = await run({ fresh: [init, whole("One."), ...tool("t1").slice(2), whole("Two."), result("Two.")] });
  assert.equal(reply, "One.\n\nTwo.");
  assert.equal(seen.text, reply);
  const only = await run({ fresh: [init, result("Just the result.")] });
  assert.equal(only.reply, "Just the result.");
  assert.equal(only.seen.text, only.reply);
});

test("thinking, tool input and blank blocks are not shown", async () => {
  const thinking = [open("thinking"), stream({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "secret" } }), { type: "assistant", message: { content: [{ type: "thinking", thinking: "secret" }] } }];
  const { reply, seen } = await run({ fresh: [init, start(), ...thinking, open(), delta("\n\n"), ...tool("t1"), ...written("Hi."), result("Hi.")] });
  assert.equal(reply, "Hi.");
  assert.equal(seen.text, "Hi.");
  assert.equal(seen.replaced, 0);
});

test("a sub-agent writing at the same time doesn't get into Claude's words", async () => {
  const events = [init, start(), open(), delta("Still "), start("a1"), open("text", "a1"), delta("SUB", "a1"), whole("Sub report.", { parent_tool_use_id: "a1" }), delta("waiting."), whole("Still waiting."), result("Still waiting.")];
  const { reply, seen } = await run({ fresh: events });
  assert.equal(seen.text, "Still waiting.");
  assert.equal(seen.replaced, 0);
  assert.equal(reply, "Still waiting.", "nor into the saved reply");
});

test("a sub-agent's prompt and report stay out of the reply; its commands are still steps", async () => {
  const parent = { parent_tool_use_id: "agent-1" };
  const uses = (id, name, input, extra = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] }, ...extra });
  const given = (content, extra = {}) => ({ type: "user", message: { content: [content] }, ...extra });
  let answer = "";
  // The order Claude Code 2 sends for a background sub-agent (recorded).
  const { reply, seen, events } = await run({ fresh: [
    init, uses("agent-1", "Agent", { description: "Read prices.json" }),
    given({ type: "tool_result", tool_use_id: "agent-1", content: [{ type: "text", text: "Async agent launched successfully." }] }),
    given({ type: "text", text: "Find prices.json and report the price." }, parent),
    uses("cmd-1", "Bash", { command: "cat prices.json" }, parent),
    given({ type: "tool_result", tool_use_id: "cmd-1", content: "plum 5" }, parent),
    whole("The price is 5 (sub-agent).", parent), ...written("The price ", "is 5."), result("The price is 5."),
  ] }, { options: { onFinalAnswer: (text) => { answer = text; } } });
  assert.deepEqual([reply, seen.text, answer], ["The price is 5.", "The price is 5.", "The price is 5."]);
  assert.ok(events.some(([type, id]) => type === "tool_call" && id === "cmd-1") && events.some(([type, id]) => type === "tool_result" && id === "cmd-1"));
});

test("a message that breaks off and starts again is not shown twice", async () => {
  const { reply, seen } = await run({ fresh: [init, ...written("First."), start(), open(), delta("Half a sen"), ...written("The whole sentence."), result("x")] });
  assert.equal(reply, "First.\n\nThe whole sentence.");
  assert.equal(seen.text, reply);
  assert.equal(seen.replaced, 1);
  // Or it comes whole at once, and differs.
  const other = await run({ fresh: [init, start(), open(), delta("Half a sen"), whole("Another answer."), result("x")] });
  assert.equal(other.seen.text, "Another answer.");
});

test("a stale session is retried without a trace on screen", async () => {
  const { reply, seen, provider } = await run({
    resumed: [{ ...result(undefined, { is_error: true, errors: ["No conversation found with session ID: old"] }) }, { exit: 1 }],
    fresh: [{ ...init, session_id: "new" }, ...written("Hel", "lo."), { ...result("Hello."), session_id: "new" }],
  }, { sessionId: "old" });
  assert.equal(reply, "Hello.");
  assert.equal(seen.text, "Hello.");
  assert.equal(provider.sessionId, "new");
});

test("an error that mentions a session doesn't run the request again", async () => {
  const limit = "You've hit your session limit";
  for (const failed of [
    [init, result(limit, { is_error: true })], // no word of a lost session: `errors` is empty
    [init, ...tool("t1"), result("", { is_error: true, errors: ["No conversation found with session ID: old"] })], // it already worked
    [init, ...written("Half."), result("", { is_error: true, errors: ["the session ended"] })],
  ]) {
    const { reply, events } = await run({ resumed: failed, fresh: [init, ...tool("again"), ...written("Again."), result("Again.")] }, { sessionId: "old" });
    assert.ok(reply instanceof Error, String(reply));
    assert.ok(!events.some(([, id]) => id === "again"));
  }
});

test("an API error is an error, not a reply", async () => {
  const text = "API Error: 529 Overloaded";
  const { reply, seen } = await run({ fresh: [init, whole(text, { error: "overloaded", message: { model: "<synthetic>", content: [{ type: "text", text }] } }), result(text, { is_error: true }), { exit: 1 }] });
  assert.ok(reply instanceof Error);
  assert.equal(seen.text, "");
});

test("Stop in the middle of a sentence keeps what was on screen", async () => {
  const controller = new AbortController();
  const seen = screen();
  const { reply } = await run({ fresh: [init, ...written("I'll look."), ...tool("t1"), start(), open(), delta("It uses "), delta("React"), { wait: 20_000 }] }, {
    options: { signal: controller.signal, onOutput: (added) => { seen.onOutput(added); if (added === "React") controller.abort(); } },
  });
  assert.equal(reply.partialText, "I'll look.\n\nIt uses React");
  assert.equal(seen.text, reply.partialText);
});

test("a message added while Claude writes is answered after the first answer", async () => {
  const { reply, seen } = await run({ fresh: [init, start(), open(), delta("One"), { input: 2 }, delta(" two."), whole("One two."), ...written("And ", "three."), result("And three.")] }, {
    options: { onSteerReady: (give) => { void give("and three?"); } },
  });
  assert.equal(reply, "One two.\n\nAnd three.");
  assert.equal(seen.text, reply);
});

// ── The request to Cortex on the last line ────────────────────────────────

const splits = (text) => [...Array(text.length + 1).keys()].map((at) => [text.slice(0, at), text.slice(at)]).concat([[...text]]);

test("the marker for Cortex is never let out, however it is cut up", () => {
  for (const text of ["Opening WebApp.\n<cortex>open the project WebApp</cortex>", "Bye.\n\n `<cortex> end the call </cortex>` \n", "<cortex>new chat</cortex>"]) {
    for (const pieces of splits(text)) {
      const hold = new ActionHold();
      const shown = pieces.map((piece) => hold.push(piece));
      assert.ok(!/[<`]|cortex/.test(shown.join("")), JSON.stringify(shown));
      const rest = hold.rest();
      assert.equal(shown.join("") + rest, text);
      assert.ok(takeCortexAction(rest).action);
    }
  }
});

test("ordinary text goes out whole, and at once unless it could be the marker", () => {
  for (const text of ["a < b\n<div>\n```js\nx\n```\n", "The marker is <cortex>new chat</cortex>", "<cortex>new chat</cortex>\nis what I would write", "<cortex>one\ntwo</cortex>", `<cortex>${"long ".repeat(40)}`, "<corner>\n<cort"]) {
    for (const pieces of splits(text)) {
      const hold = new ActionHold();
      assert.equal(pieces.map((piece) => hold.push(piece)).join("") + hold.rest(), text);
    }
  }
  const hold = new ActionHold();
  assert.equal(hold.push("Hello <"), "Hello <");
  assert.equal(hold.push("b>\n<"), "b>\n");
  assert.equal(hold.push("d"), "<d");
});

test("words for the ear stay off the screen, however they are cut up", () => {
  for (const [text, screen] of [
    ["<aloud>It works. Shall I go on?</aloud>\n\nIt works.\n\n```js\nx\n```\n", "It works.\n\n```js\nx\n```\n"],
    ["Looking.\n\n<aloud>\nIt works.\n</aloud>\n- one\n- two", "Looking.\n\n- one\n- two"],
    ["<aloud>a</aloud>\n```js\nx\n```", "```js\nx\n```"],
    ["Use <aloud> in a line, or <al", "Use <aloud> in a line, or <al"],
  ]) {
    for (const pieces of splits(text)) {
      const hold = new AloudHold();
      assert.equal(pieces.map((piece) => hold.push(piece)).join("") + hold.rest(), screen, JSON.stringify(pieces));
    }
  }
  const typed = new AloudHold();
  assert.equal(typed.push("<aloud>x</aloud>", false), "<aloud>x</aloud>", "only on a call");
  const endless = new AloudHold();
  assert.match(endless.push(`<aloud>${"word ".repeat(2000)}`), /word/, "an end that never comes hides nothing for good");
});

test("words for the ear are taken off the answer, also halfway or twice", () => {
  assert.deepEqual(takeAloud("<aloud>Hi there.</aloud>\n\nOn screen."), { text: "On screen.", aloud: "Hi there." });
  assert.deepEqual(takeAloud("<aloud>Only said.</aloud>"), { text: "Only said.", aloud: "Only said." });
  assert.deepEqual(takeAloud("Sure.\n<aloud>Half a sen"), { text: "Sure.", aloud: "Half a sen" });
  assert.deepEqual(takeAloud("<aloud>One.</aloud> <aloud>Two.</aloud>\n\nBoth."), { text: "Both.", aloud: "One. Two." });
  assert.deepEqual(takeAloud("Plain\n\n"), { text: "Plain\n\n", aloud: "" });
});

// ── Turns ─────────────────────────────────────────────────────────────────

class Memory {
  constructor(repoRoot) { Object.assign(this, { repoRoot, model: "claude:haiku", promptPreset: "code", permissionMode: "full-access", recentRepoRoots: [repoRoot], interruptedRuns: [], activeRuns: [], contextCarryMessages: 5 }); }
  addRecentRepoRoot() {} save() {}
}
class Scripted {
  constructor(run) { Object.assign(this, { available: true, connected: true, sessionId: "", sessionMode: "fresh", run }); }
  setRepoRoot() {} setApiKey() {}
  async chatCompletionStreamRaw(_messages, _model, options) { return this.run(options); }
}
async function turn(script, { inputMethod = "voice", onEvent = () => {} } = {}) {
  const repoRoot = tmp();
  const idle = () => new Scripted(async () => "ok");
  const service = new DesktopSessionService({ config: new Memory(repoRoot), repoRoot, claudeProvider: new Scripted(script), codexProvider: idle(), agyProvider: idle(), hermesProvider: idle() });
  const events = [];
  for await (const event of service.sendMessageEvents("hello", { repoRoot, model: "claude:haiku", inputMethod })) { events.push(event); onEvent(event, service); }
  const last = events.at(-1);
  const shown = events.filter((event) => event.type === "cli_output").map((event) => event.text).join("");
  return { events, last, shown, openings: events.filter((event) => event.type === "answer_opening").map((event) => event.spoken), saved: service.chatStore.loadChat(last.chatId)?.messages.at(-1) };
}
const type = (options, text) => { for (const char of text) options.onOutput(char); };

test("on a call the marker is done, not shown, said or saved", async () => {
  const text = "Opening WebApp.\n<cortex>open the project WebApp</cortex>";
  const { last, shown, openings, saved } = await turn(async (options) => { type(options, text); options.onFinalAnswer(text); options.onAnswerDone(); return text; });
  assert.equal(shown.trim(), "Opening WebApp.");
  assert.deepEqual(openings, ["Opening WebApp."]);
  assert.equal(last.cortexAction, "open the project WebApp");
  assert.equal(saved.content, "Opening WebApp.");
});

test("on a call the agent's words for the ear are said in full, and the rest is shown and saved", async () => {
  const aloud = "It works now. The form sent the old password. Do you want a test for it?";
  const answer = `<aloud>${aloud}</aloud>\n\nIt works. I changed login.js.\n\n${"More detail follows here. ".repeat(20)}`.trim();
  const { events, last, shown, openings, saved } = await turn(async (options) => { type(options, answer); options.onFinalAnswer(answer); options.onAnswerDone(); return answer; });
  assert.deepEqual(openings, [aloud]);
  assert.equal(last.spoken, aloud);
  for (const text of [shown, last.finalAnswer, last.assistantMessage, saved.content]) assert.ok(text.startsWith("It works. I changed login.js.") && !/aloud|old password/.test(text), text.slice(0, 80));
  const at = events.findIndex((event) => event.type === "answer_opening");
  assert.ok(events.slice(at).filter((event) => event.type === "cli_output").length > 100, "said while the rest is written");
});

test("Stop in the middle of the words for the ear keeps them readable, without the tag", async () => {
  const { InterruptError } = require("../providers");
  const { last, saved } = await turn(async (options) => { type(options, "<aloud>It works n"); throw new InterruptError("Stopped.", "<aloud>It works n"); });
  assert.equal(last.partialText, "It works n");
  assert.equal(saved.content, "It works n");
});

test("typed text that looks like the marker is shown in full", async () => {
  const text = "Write:\n<cortex>new chat</cortex>";
  const { shown, openings, last } = await turn(async (options) => { type(options, text); return text; }, { inputMethod: "" });
  assert.equal(shown, text);
  assert.deepEqual(openings, []);
  assert.equal(last.cortexAction, undefined);
});

test("Stop halfway through the marker leaves no trace of it", async () => {
  const { InterruptError } = require("../providers");
  const { last, saved, shown } = await turn(async (options) => { type(options, "Sure.\n<cortex>end the c"); throw new InterruptError("Stopped.", "Sure.\n<cortex>end the c"); });
  assert.equal(last.type, "interrupted");
  assert.equal(last.partialText.trim(), "Sure.");
  assert.equal(shown.trim(), "Sure.");
  assert.equal(saved.content, "Sure.");
});

test("the opening is said while the rest is written, but not a remark before a step", async () => {
  const answer = `The tests pass now. The bug was in the login form.\n\n${"More detail follows here. ".repeat(20)}`.trim();
  const { events, openings, last } = await turn(async (options) => {
    type(options, "I'll read the form.\n\nReading it first.");
    options.onEvent("tool_call", { id: "1", name: "Read", kind: "read", label: "Read form.js" });
    options.onEvent("tool_result", { id: "1", ok: true });
    type(options, `\n\n${answer}`);
    options.onFinalAnswer(answer);
    options.onAnswerDone();
    return `I'll read the form.\n\nReading it first.\n\n${answer}`;
  });
  assert.deepEqual(openings, ["The tests pass now. The bug was in the login form."]);
  assert.equal(openings[0], spokenReply(last.finalAnswer), "the same words the finished answer gives");
  const at = events.findIndex((event) => event.type === "answer_opening");
  assert.ok(events.slice(at).filter((event) => event.type === "cli_output").length > 100, "most of the text came after it");
});

test("a sub-agent's step in the middle of the answer doesn't change what is said", async () => {
  const answer = `The tests pass now. The bug was in the login form.\n\nThis second paragraph has more words than the opening does.\n\n${"More detail follows here. ".repeat(9)}`.trim();
  const { openings } = await turn(async (options) => {
    type(options, answer.slice(0, 30));
    options.onEvent("tool_call", { id: "1", name: "Read", kind: "read", label: "Read form.js" }, { subAgent: true });
    options.onEvent("tool_result", { id: "1", ok: true }, { subAgent: true });
    type(options, answer.slice(30));
    return answer;
  });
  assert.deepEqual(openings, ["The tests pass now. The bug was in the login form."]);
});

test("an opening is only taken once nothing after it can change it", () => {
  const rest = "one two three four five six seven eight nine ten eleven twelve thirteen";
  assert.equal(finishedOpening(`It works now, and here is why.\n\n${rest}`), "It works now, and here is why.");
  assert.equal(finishedOpening("It works now, and here is why.\n\nShort."), "");
  assert.equal(finishedOpening(`## Summary\n\n${rest}`), "");
  assert.equal(finishedOpening(`## Summary\n\nAll tests pass.\n\n${rest}`), "Summary. All tests pass.");
  assert.equal(finishedOpening(`\`\`\`js\na\n\n${rest}`), "");
});

test("a remark of two paragraphs before a tool step is not read as the answer", async () => {
  const remark = "The login form looks fine already.\n\nI will read the two files that check the password, because the message comes from one of them.";
  const answer = `The tests pass now. The bug was in the login form.\n\n${"More detail follows here. ".repeat(20)}`.trim();
  const { openings } = await turn(async (options) => {
    type(options, remark);
    options.onEvent("tool_call", { id: "1", name: "Read", kind: "read", label: "Read form.js" });
    options.onEvent("tool_result", { id: "1", ok: true });
    type(options, `\n\n${answer}`);
    options.onFinalAnswer(answer);
    options.onAnswerDone();
    return `${remark}\n\n${answer}`;
  });
  assert.deepEqual(openings, ["The tests pass now. The bug was in the login form."]);
  const more = "Each test starts its own server, so they can run side by side. Let me know if you want more of them.";
  assert.equal(finishedOpening(`All six date tests pass.\n\n${more}`), "All six date tests pass.", "an offer at the end is part of an answer");
  assert.notEqual(finishedOpening(`Next, I'd let builders mark a snag as fixed.\n\n${more}`), "", "and so is advice");
});
