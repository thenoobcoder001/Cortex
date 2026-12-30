"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "app", file)).href);
const tick = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

async function setup({ heard = [], prepare = async () => {}, openMic = null } = {}) {
  const { Dictation } = await load("dictation.js");
  const { FRAME_SIZE } = await load("voiceAudio.js");
  const log = { text: [], closed: 0 };
  let feed = null;
  const dictation = new Dictation({
    api: { prepare, partial: async () => ({ text: "live" }), transcribe: async () => { const next = await heard.shift(); if (next instanceof Error) throw next; return { text: next || "" }; } },
    openMic: openMic || (async (onFrame) => { feed = onFrame; return { close: () => { log.closed += 1; } }; }),
    onText: (text) => log.text.push(text),
    onChange: () => {},
  });
  const frames = (level, count) => { for (let i = 0; i < count; i += 1) feed(new Float32Array(FRAME_SIZE).fill(level)); };
  const say = () => { frames(0.001, 5); frames(0.2, 4); frames(0.001, 20); };
  return { dictation, log, frames, say };
}

test("spoken text gets the spaces it needs and no more", async () => {
  const { spokenInsert } = await load("dictation.js");
  assert.equal(spokenInsert("", "", "Hello."), "Hello.");
  assert.equal(spokenInsert("Fix this.", "", "Then that."), " Then that.");
  assert.equal(spokenInsert("Fix this. ", "now", "Then that"), "Then that ");
  assert.equal(spokenInsert("call (", ")", "the parser"), "the parser");
  assert.equal(spokenInsert("one", ", two", "and a half"), " and a half");
  assert.equal(spokenInsert("one", ". Two", "and a half."), " and a half", "no second full stop");
  assert.equal(spokenInsert("line\n", "\nnext", "middle"), "middle");
});

test("phrases are written in the order they were said, even if the first is slow", async () => {
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const { dictation, log, say } = await setup({ heard: [slow, "Second."] });
  await dictation.start();
  say();
  say();
  await tick();
  assert.deepEqual(log.text, []);
  release("First.");
  await tick();
  assert.deepEqual(log.text, ["First.", "Second."]);
  assert.equal(dictation.state.phase, "on", "it keeps listening");
});

test("stopping writes the unfinished phrase and says that words arrived late", async () => {
  const { dictation, log, frames, say } = await setup({ heard: ["Done already.", "Half a sentence"] });
  await dictation.start();
  say();
  await tick();
  frames(0.2, 6);
  const stopped = dictation.stop();
  assert.equal(log.closed, 1, "the microphone is off at once");
  assert.equal(dictation.stop(), stopped, "a second press waits for the same words");
  assert.equal(await stopped, true);
  assert.deepEqual(log.text, ["Done already.", "Half a sentence"]);
  assert.equal(dictation.state.phase, "off");
  assert.equal(await dictation.stop(), false);
});

test("with everything already on screen, stopping holds nothing back", async () => {
  const { dictation, say } = await setup({ heard: ["All here."] });
  await dictation.start();
  say();
  await tick();
  assert.equal(await dictation.stop(), false);
});

test("words lost while stopping are reported and hold the message back", async () => {
  const { dictation, frames } = await setup({ heard: [new Error("engine stopped")] });
  await dictation.start();
  frames(0.2, 6);
  assert.equal(await dictation.stop(), true);
  assert.match(dictation.state.error, /Some words were missed: engine stopped/);
});

test("a missing model or microphone ends with a reason, and the mic is closed", async () => {
  const noModel = await setup({ prepare: async () => { throw new Error("The speech model is not downloaded yet."); } });
  await noModel.dictation.start();
  await tick();
  assert.equal(noModel.dictation.state.phase, "off");
  assert.match(noModel.dictation.state.error, /not downloaded/);
  assert.equal(noModel.log.closed, 1);

  const noMic = await setup({ openMic: async () => { throw new Error("No microphone was found."); } });
  await noMic.dictation.start();
  assert.equal(noMic.dictation.state.phase, "off");
  assert.match(noMic.dictation.state.error, /No microphone/);
});

test("a forgotten microphone turns itself off, and late words are dropped after cancel", async () => {
  const { dictation, log, frames } = await setup();
  await dictation.start();
  frames(0.001, 900);
  assert.equal(dictation.state.phase, "on");
  frames(0.001, 60);
  assert.equal(dictation.state.phase, "off");
  assert.match(dictation.state.error, /minute of silence/);
  assert.equal(log.closed, 1);

  let release;
  const late = await setup({ heard: [new Promise((resolve) => { release = resolve; })] });
  await late.dictation.start();
  late.say();
  late.dictation.cancel();
  release("Too late.");
  await tick();
  assert.deepEqual(late.log.text, []);
});

test("words belong to the message box they were said in, and Send to the chat it was pressed in", async (t) => {
  const { loadWeb } = require("./support/webModule");
  const at = (file) => pathToFileURL(path.join(__dirname, "support", file)).href;
  const { default: useDictation } = await loadWeb(t, "/src/hooks/useDictation.js", { react: at("tinyReact.mjs"), "../app/dictation.js": at("stubs.mjs"), "../app/voiceDevices.js": at("stubs.mjs") });
  const { render } = await import(at("tinyReact.mjs"));
  const { made } = await import(at("stubs.mjs"));
  globalThis.tinyReact.cells.length = 0;
  const { document } = globalThis;
  let typed = 0;
  // The box on screen, which takes whatever is typed.
  const box = { focus() {}, value: "", selectionStart: 0, selectionEnd: 0 };
  globalThis.document = { querySelector: () => box, activeElement: box, execCommand: () => { typed += 1; return true; } };
  t.after(() => { globalThis.document = document; });
  const drafts = { a: "", b: "half a thought" };
  let sent = 0;
  let open = "a";
  const draw = () => render(() => useDictation({
    postJson: async () => ({}), repoRoot: "C:/repo", visible: true, draftKey: open, microphone: "", send: () => { sent += 1; },
    setDraft: (next, key = open) => { drafts[key] = typeof next === "function" ? next(drafts[key]) : next; },
  }));
  const hook = draw();
  const { Dictation: dictation } = made;
  hook.start();
  dictation.state = { phase: "on" };
  dictation.onText("Fix");
  assert.equal(typed, 1);
  const { stops } = dictation;
  open = "b";
  draw();
  assert.equal(dictation.stops, stops + 1, "the microphone doesn't go along to the other chat");
  hook.start(); // while the last words are still on their way
  dictation.onText("the login.");
  assert.deepEqual([typed, drafts], [1, { a: "the login.", b: "half a thought" }]);

  dictation.stop = async () => { open = "a"; draw(); return false; };
  await hook.finishAndSend();
  assert.equal(sent, 0, "Send was pressed in the other chat");
  dictation.stop = async () => false;
  await hook.finishAndSend();
  assert.equal(sent, 1);
});
