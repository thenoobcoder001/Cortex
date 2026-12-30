"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "app", file)).href);
const tick = () => new Promise((resolve) => setImmediate(resolve));

// A call wired to fakes. `say` plays one utterance through the microphone.
async function setup(t, { heard = [], live = [], context = {}, spoken = "It is done.", runCommand, level, takes } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const { VoiceCall } = await load("voiceCall.js");
  const { FRAME_SIZE } = await load("voiceAudio.js");
  const log = { said: [], sent: [], micClosed: 0, stopped: 0, ducked: [], agentStops: [], added: [], cues: [] };
  const app = { chatId: "a", repoRoot: "C:/repo", busy: false, isBusy: () => app.busy, isWaiting: () => app.waiting === true, visible: true, autoSend: true, replies: "summary", caution: "", interrupt: true, updates: true, ...context };
  let feed = null;
  let holdSpeech = false;
  let finishSpeech = () => {};
  const call = new VoiceCall({
    api: {
      prepare: async () => {},
      transcribe: async () => { const next = heard.shift(); return typeof next === "string" ? { text: next, hold: "" } : next; },
      partial: async () => ({ text: live.length > 1 ? live.shift() : live[0] || "" }),
      spoken: async (reply, mode) => ({ text: typeof spoken === "function" ? spoken(mode) : mode === "full" ? reply : spoken }),
    },
    send: async (text, { onEvent }) => { log.sent.push(text); log.event = onEvent; },
    addToWork: takes === undefined ? undefined : async (text, chatId) => { log.added.push([text, chatId]); return typeof takes === "function" ? takes() : takes; },
    stopAgent: (chatId) => { log.agentStops.push(chatId); },
    speaker: {
      speak: (text) => { log.said.push(text); return holdSpeech ? new Promise((resolve) => { finishSpeech = resolve; }) : Promise.resolve(); },
      stop: () => { log.stopped += 1; finishSpeech(); },
      duck: (quiet) => { log.ducked.push(quiet); },
      cue: (name) => { log.cues.push(name); },
      level,
    },
    openMic: async (onFrame) => { feed = onFrame; return { close: () => { log.micClosed += 1; } }; },
    context: () => app,
    onChange: () => {},
    runCommand,
  });
  const frames = (level, count) => { for (let i = 0; i < count; i += 1) feed(new Float32Array(FRAME_SIZE).fill(level)); };
  const say = async () => { frames(0.001, 5); frames(0.2, 12); frames(0.001, 20); await tick(); await tick(); };
  const settle = async (ms = 0) => { await tick(); await tick(); t.mock.timers.tick(ms); await tick(); await tick(); };
  if (!context.busy) await call.start();
  return { app, call, log, live, say, settle, frames, holdSpeech: (value) => { holdSpeech = value; } };
}

test("speech is found, a click is not, and audio survives encoding", async () => {
  const { FRAME_SIZE, SpeechDetector, encodePcm16 } = await load("voiceAudio.js");
  const frame = (level) => new Float32Array(FRAME_SIZE).fill(level);
  const detector = new SpeechDetector();
  const run = (level, count) => Array.from({ length: count }, () => detector.push(frame(level))).filter(Boolean);
  assert.deepEqual(run(0.001, 10), []);
  assert.deepEqual([...run(0.3, 1), ...run(0.001, 10)], [], "one loud frame is a click");
  assert.deepEqual(run(0.2, 10).map((event) => event.type), ["start"]);
  assert.deepEqual(run(0.001, 10), [], "a short pause doesn't end it");
  const [end] = run(0.001, 10);
  assert.equal(end.type, "end");
  const pcm = Buffer.from(encodePcm16([Float32Array.from([0, -1, 1])]), "base64");
  assert.deepEqual([pcm.readInt16LE(0), pcm.readInt16LE(2), pcm.readInt16LE(4)], [0, -32768, 32767]);
});

test("a whole call: speak, countdown, send, hear the answer, listen again", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Fix the login test."] });
  assert.equal(call.state.phase, "listening");
  await say();
  assert.equal(call.state.phase, "review");
  assert.equal(call.state.transcript, "Fix the login test.");
  assert.deepEqual(log.sent, []);
  await settle(2500);
  assert.deepEqual(log.sent, ["Fix the login test."]);
  assert.deepEqual(log.said, [], "sending says nothing aloud");
  assert.equal(call.state.phase, "working");
  log.event({ type: "tool_call", chatId: "a" });
  assert.equal(call.state.steps, 1);
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle();
  assert.equal(log.said.at(-1), "It is done.");
  await settle(300);
  assert.equal(call.state.phase, "listening");
  call.end();
  assert.equal(log.micClosed, 1);
});

test("nothing said aloud can answer an approval", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Run the tests.", "Yes.", "Go ahead and approve it.", "So, did you find it?"], takes: true });
  await say();
  await settle(2500);
  log.event({ type: "approval_request", chatId: "a", approval: { id: "1" } });
  assert.equal(call.state.phase, "approval");
  assert.match(log.said.at(-1), /check it on screen/);
  for (const answer of [/needs your click/, /needs your click/, /^It's waiting for your click/]) {
    await say();
    assert.match(log.said.at(-1), answer);
    await settle(10_000);
  }
  assert.equal(call.state.phase, "approval");
  assert.equal(log.sent.length, 1);
  assert.deepEqual(log.added, [], "a yes doesn't reach the agent either");
  log.event({ type: "approval_resolved", chatId: "a", approvalId: "1" });
  assert.equal(call.state.phase, "working");
});

test("a held transcript waits for Send, and cancel or silence never sends it", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: [{ text: "Push to main.", hold: "Check it first." }, "cancel", { text: "Push to main.", hold: "Check it first." }] });
  await say();
  await settle(60_000);
  assert.equal(call.state.hold, "Check it first.");
  assert.deepEqual(log.said, ["I haven't sent that yet. Check it first."], "said once, for someone looking away");
  assert.deepEqual(log.sent, []);
  await say();
  await settle(300);
  assert.equal(log.said.at(-1), "Okay, dropped.");
  assert.equal(call.state.phase, "listening");
  await say();
  call.sendNow();
  assert.deepEqual(log.sent, ["Push to main."]);
});

test("talking during the countdown adds to the message", async (t) => {
  const { log, say, settle } = await setup(t, { heard: ["Fix the login test", "and run it twice."] });
  await say();
  await settle(1000);
  await say();
  await settle(1600);
  assert.deepEqual(log.sent, [], "the first countdown was cancelled");
  await settle(1000);
  assert.deepEqual(log.sent, ["Fix the login test and run it twice."]);
});

test("switching chats, auto-send off, and how long the countdown takes", async (t) => {
  const { app, call, log, say, settle } = await setup(t, { heard: ["One.", "Three.", "Four."] });
  await say();
  app.chatId = "b";
  await settle(2500);
  assert.deepEqual(log.sent, [], "never sent to a chat it wasn't spoken in");
  assert.ok(call.state.hold);
  assert.equal(call.discard(), "One.");

  Object.assign(app, { busy: false, autoSend: false });
  await say();
  await settle(60_000);
  assert.deepEqual(log.sent, []);
  call.discard();

  app.autoSend = true;
  await say();
  await settle(1500);
  assert.deepEqual(log.sent, [], "time to stop it");
  await settle(500);
  assert.deepEqual(log.sent, ["Four."]);
});

test("answers for another chat aren't read out, and errors are announced", async (t) => {
  const { app, log, say, settle } = await setup(t, { heard: ["One.", "Two."] });
  await say();
  await settle(2500);
  app.chatId = "b";
  log.event({ type: "completed", chatId: "a", finalAnswer: "Private answer." });
  await settle();
  assert.equal(log.said.at(-1), "The other chat has finished.");
  await settle(300);
  await say();
  await settle(2500);
  log.event({ type: "error", message: "boom" });
  await settle();
  assert.match(log.said.at(-1), /didn't work/);
});

test("with interrupting off, the microphone is ignored while Cortex speaks", async (t) => {
  const kit = await setup(t, { heard: ["Explain it.", "End call."], context: { interrupt: false } });
  const { call, log, say, settle } = kit;
  await say();
  await settle(2500);
  kit.holdSpeech(true);
  log.event({ type: "completed", chatId: "a", finalAnswer: "Long answer." });
  await settle();
  assert.equal(call.state.phase, "speaking");
  await say();
  assert.equal(call.state.phase, "speaking");
  call.skip();
  await settle(300);
  assert.equal(call.state.phase, "listening");
  kit.holdSpeech(false);
  await say();
  assert.equal(call.state.phase, "off");
  assert.equal(log.micClosed, 1);
  log.event({ type: "completed", chatId: "a" });
  await settle();
  assert.equal(call.state.phase, "off", "a late event can't revive the call");
});

const working = async (t, options) => {
  const kit = await setup(t, options);
  await kit.say();
  await kit.settle(2500);
  await kit.settle(300);
  assert.equal(kit.call.state.phase, "working");
  return kit;
};

test("words show while the user is still talking", async (t) => {
  const { call, frames, settle } = await setup(t, { live: ["Fix the", "Fix the login"] });
  frames(0.001, 5);
  frames(0.2, 14);
  await settle();
  assert.equal(call.state.phase, "hearing");
  assert.equal(call.state.live, "Fix the");
  frames(0.2, 14);
  await settle();
  assert.equal(call.state.live, "Fix the login");
});

test("while it works: ask how it's going, add a follow-up, or stop it", async (t) => {
  const { call, log, say, settle } = await working(t, { heard: ["One.", "How's it going?", "How's it going?", "Then update the readme.", "stop"] });
  await say();
  assert.match(log.said.at(-1), /getting started/);
  log.event({ type: "tool_call", chatId: "a", kind: "read", label: "Read src/login.js" });
  await say();
  assert.equal(log.said.at(-1), "Still working. Reading login.js. 1 step so far.");
  await settle(300);
  await say();
  assert.equal(call.state.next, "Then update the readme.");
  assert.equal(log.sent.length, 1, "a follow-up waits its turn");
  await say();
  assert.deepEqual(log.agentStops, ["a"]);
  log.event({ type: "interrupted", chatId: "a" });
  await settle(60_000);
  assert.equal(call.state.transcript, "Then update the readme.");
  assert.match(call.state.hold, /didn't finish/);
  assert.equal(log.sent.length, 1, "after a stop, the follow-up waits for a click");
});

test("what is said while it works joins the work, after its countdown", async (t) => {
  const { call, log, say, settle } = await working(t, { heard: ["One.", "Search for it,", "don't ask me."], takes: true });
  log.event({ type: "approval_request", chatId: "a", approval: { id: "1" } });
  await settle(300);
  await say();
  assert.equal(call.state.next, "Search for it,");
  assert.ok(call.state.nextAt);
  await settle(1000);
  await say();
  await settle(1800);
  assert.deepEqual(log.added, [], "talking on starts the countdown again");
  await settle(500);
  assert.deepEqual(log.added, [["Search for it, don't ask me.", "a"]]);
  assert.equal(call.state.next, "");
  assert.match(log.said.at(-1), /^Sent\..*your click/);
  assert.equal(call.state.phase, "approval", "the approval still waits");
  log.event({ type: "approval_resolved", chatId: "a" });
  log.event({ type: "completed", chatId: "a", finalAnswer: "Found it." });
  await settle();
  await settle(300);
  assert.equal(call.state.phase, "listening");
  assert.deepEqual(log.sent, ["One."], "and it is not sent twice");
});

test("what is said while it works waits for a look when it should", async (t) => {
  const { app, call, log, say, settle } = await working(t, { heard: ["One.", { text: "Push to main.", hold: "Check it first." }, "Update the readme."], takes: true });
  await say();
  await settle(60_000);
  assert.equal(call.state.nextHold, "Check it first.");
  assert.deepEqual(log.added, []);
  await call.sendNext();
  assert.deepEqual(log.added, [["Push to main.", "a"]]);
  app.chatId = "b";
  await settle(300);
  await say();
  await settle(60_000);
  assert.match(call.state.nextHold, /switched chats/);
  assert.equal(log.added.length, 1);
  call.dropNext();
  assert.equal(call.state.nextHold, "");
});

test("an answer that arrives while a message is on its way doesn't send it twice", async (t) => {
  let answer = null;
  const { call, log, say, settle } = await working(t, { heard: ["One.", "Two."], takes: () => new Promise((resolve) => { answer = resolve; }) });
  await say();
  await settle(2500);
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle();
  await settle(300);
  assert.equal(call.state.phase, "listening");
  assert.deepEqual(log.sent, ["One."]);
  answer(false);
  await settle();
  assert.equal(call.state.phase, "review", "it wasn't taken, so it goes now");
  await settle(2500);
  assert.deepEqual(log.sent, ["One.", "Two."]);
});

test("an agent that can't take more: a follow-up is sent after the answer, with its own countdown", async (t) => {
  const { call, log, say, settle } = await working(t, { heard: ["One.", "Then update the readme."] });
  await say();
  await settle(2500);
  assert.match(log.said.at(-1), /do that next/);
  await settle(300);
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle();
  await settle(300);
  assert.equal(call.state.phase, "review");
  assert.equal(log.sent.length, 1);
  await settle(2500);
  assert.deepEqual(log.sent, ["One.", "Then update the readme."]);
});

test("a risky follow-up still waits for a click", async (t) => {
  const { log, say, settle } = await working(t, { heard: ["One.", { text: "Push to main.", hold: "Check it first." }] });
  await say();
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle();
  await settle(300);
  await settle(60_000);
  assert.deepEqual(log.sent, ["One."]);
});

test("talking interrupts the answer, but Cortex's own voice doesn't", async (t) => {
  const spoken = "The login test passes now and version 18.2 is installed.";
  const kit = await working(t, { heard: ["One.", "the login test passes now and version eighteen point two", "Now add a logout button."], live: ["login test passes now"], spoken });
  const { call, log, live, say, frames, settle } = kit;
  kit.holdSpeech(true);
  log.event({ type: "completed", chatId: "a", finalAnswer: spoken });
  await settle();
  assert.equal(call.state.phase, "speaking");
  const stops = log.stopped;
  await say();
  assert.equal(call.state.phase, "speaking", "an echo changes nothing");
  assert.equal(log.stopped, stops);

  live.splice(0, live.length, "Now add a logout");
  frames(0.2, 12);
  await settle();
  assert.equal(call.state.phase, "hearing");
  assert.equal(log.stopped, stops + 1);
  kit.holdSpeech(false);
  frames(0.001, 30);
  await settle();
  assert.equal(call.state.phase, "review");
  assert.equal(call.state.transcript, "Now add a logout button.");
});

test("an answer waits until the user has finished talking", async (t) => {
  const { log, frames, settle } = await working(t, { heard: ["One.", "How's it going?"] });
  frames(0.2, 12);
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle();
  assert.notEqual(log.said.at(-1), "It is done.");
  frames(0.001, 30);
  await settle();
  assert.equal(log.said.at(-1), "It is done.");
});

test("say that again, and read the whole answer", async (t) => {
  const { log, say, settle } = await working(t, { heard: ["One.", "Say that again.", "Read the whole answer."] });
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done. Here is more." });
  await settle();
  await settle(300);
  await say();
  assert.deepEqual(log.said.slice(-2), ["It is done.", "It is done."]);
  await settle(300);
  await say();
  await settle();
  assert.equal(log.said.at(-1), "It is done. Here is more.");
  assert.equal(log.sent.length, 1);
});

test("progress updates say the step, not the command, and can be off", async (t) => {
  const { app, log, settle } = await working(t, { heard: ["One."] });
  log.event({ type: "tool_call", chatId: "a", kind: "command", label: "curl https://example.com/secret" });
  await settle(20_000);
  assert.equal(log.said.at(-1), "Running a command.");
  app.updates = false;
  const count = log.said.length;
  await settle(20_000);
  await settle(20_000);
  await settle(20_000);
  assert.equal(log.said.length, count);
});

test("an agent that can't ask first never gets an automatic send", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["One."], context: { caution: "Hermes can't ask." } });
  await say();
  await settle(60_000);
  assert.equal(call.state.hold, "Hermes can't ask.");
  assert.deepEqual(log.sent, []);
});

test("phrases: whole phrases only", async () => {
  const phrases = await load("voicePhrases.js");
  assert.ok(phrases.isEndPhrase("End the voice call."));
  assert.ok(phrases.isEndPhrase("And the voice call."), "a common mishearing");
  assert.ok(phrases.isEndPhrase("In the call."), "and another");
  assert.ok(!phrases.isEndPhrase("In the call to the server, add a timeout"));
  assert.ok(!phrases.isEndPhrase("And the voice call needs a mute button"));
  for (const said of ["Let's end this call.", "Okay, end the call now, please.", "Thanks, bye!", "Can you hang up?", "Goodbye.", "Stop the call.",
    "Claude, end the call.", "Can you end the call for me?", "Okay, that's all, end the call.", "We're done, you can hang up now.", "Bye Claude.", "Talk to you later."]) {
    assert.ok(phrases.isEndPhrase(said), said);
  }
  for (const said of ["Let's end this function call early.", "Close the call to the server.", "End the call when the token expires", "Call the API", "Thanks.",
    "Run the tests, then end the call.", "Disconnect the database", "Turn off voice in the settings page"]) {
    assert.ok(!phrases.isEndPhrase(said), said);
  }
  assert.ok(phrases.isStopPhrase("Please stop that."));
  assert.ok(!phrases.isStopPhrase("Stop the server when tests finish"));
  assert.ok(phrases.isStatusPhrase("Hey, what's happening?"));
  assert.ok(!phrases.isStatusPhrase("What's happening in the login file"));
  for (const said of ["So, did you find it?", "Did you find the folder yet?", "Have you finished?", "Did it work?", "What did you find?", "Are you still there?"]) assert.ok(phrases.isStatusPhrase(said), said);
  for (const said of ["Did you find it in the login file?", "Search for it, don't ask me.", "Have you fixed the header colour"]) assert.ok(!phrases.isStatusPhrase(said), said);
  for (const said of ["Yes.", "Okay, go ahead.", "I approve this command", "No, decline it."]) assert.ok(phrases.isAnswerPhrase(said), said);
  for (const said of ["Yes, and update the readme", "Search for it, don't ask me."]) assert.ok(!phrases.isAnswerPhrase(said), said);
  assert.equal(phrases.withoutEcho("the tests pass now okay deploy the site", "All the tests pass now."), "okay deploy the site");
  assert.equal(phrases.withoutEcho("stop", ""), "stop");
});

test("the agent can end the call when asked, but not while the user has more to say", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Run the tests, then we can stop talking.", "Two.", "And one more thing."], spoken: "They pass. Goodbye." });
  await say();
  await settle(2500);
  log.event({ type: "completed", chatId: "a", finalAnswer: "They pass. Goodbye.", cortexAction: "end the call" });
  await settle();
  assert.equal(log.said.at(-1), "They pass. Goodbye.");
  await settle(300);
  assert.equal(call.state.phase, "off");
  assert.equal(log.micClosed, 1);

  await call.start();
  await say();
  await settle(2500);
  await say();
  log.event({ type: "completed", chatId: "a", finalAnswer: "They pass.", cortexAction: "end the call" });
  await settle();
  await settle(300);
  assert.equal(call.state.phase, "review");
});

test("a chat that is already working takes what is said, and its answer is read out", async (t) => {
  const { app, call, log, say, settle } = await setup(t, { heard: ["How's it going?", "Two.", "And three."], context: { busy: true }, takes: true });
  await call.start();
  assert.equal(call.state.phase, "working");
  call.follow({ type: "tool_call", chatId: "a", kind: "read", label: "Read src/login.js" });
  call.follow({ type: "tool_call", chatId: "other", kind: "read", label: "Read other.js" });
  await say();
  assert.equal(log.said.at(-1), "Still working. Reading login.js. 1 step so far.");
  await settle(300);
  await say();
  await settle(2500);
  assert.deepEqual(log.added, [["Two.", "a"]]);
  app.waiting = true;
  await settle(1000);
  assert.equal(call.state.phase, "approval");
  app.waiting = false;
  await settle(1000);
  assert.equal(call.state.phase, "working");
  call.follow({ type: "completed", chatId: "a", finalAnswer: "All done." });
  app.busy = false;
  await settle();
  assert.equal(log.said.at(-1), "It is done.");
  await settle(300);
  await settle(5000);
  assert.equal(call.state.phase, "listening");

  // Work that starts while the call listens, and ends without this window seeing how.
  app.busy = true;
  await say();
  assert.equal(call.state.phase, "working");
  assert.ok(call.state.nextAt, "no waiting for it to finish");
  await settle(2500);
  assert.equal(log.added.length, 2);
  app.busy = false;
  for (let i = 0; i < 3; i += 1) await settle(1000);
  assert.match(log.said.at(-1), /finished/);
  assert.deepEqual(log.sent, []);
});

test("busy for a moment too long: what was said is sent, not stuck", async (t) => {
  const { app, call, log, say, settle } = await setup(t, { heard: ["One.", "stop"], takes: false });
  app.busy = true;
  await say();
  app.busy = false;
  for (let i = 0; i < 8; i += 1) await settle(1000);
  assert.deepEqual(log.sent, ["One."]);
  log.event({ type: "error", chatId: "a" });
  await settle();
  await settle(300);
  app.busy = true;
  await say();
  assert.deepEqual(log.agentStops, ["a"], "the chat is working, so stop means the agent");
  assert.equal(call.state.phase, "working");
});

test("an app command is done by Cortex, not sent to the agent", async (t) => {
  const commands = [];
  const options = [{ name: "arduino-simulator-frontend", path: "f" }, { name: "arduino-simulator-mobile", path: "m" }];
  const { call, log, say, settle } = await setup(t, {
    heard: ["Can you add project for Arduino simulator?", "Arduino Simulator Frontend.", "Add a project page to the website."],
    runCommand: async (command) => {
      commands.push(command);
      if (command.type === "pick") return { say: "Added." };
      return command.names[0].startsWith("arduino") ? { say: "Which one?", asking: { name: "x", options, rest: [] } } : null;
    },
  });
  await say();
  await settle(300);
  assert.equal(log.said.at(-1), "Which one?");
  assert.equal(call.state.phase, "listening");
  await say();
  await settle(300);
  assert.deepEqual(commands.at(-1), { type: "pick", chosen: [options[0]], rest: [] });
  assert.equal(log.said.at(-1), "Added.");
  assert.deepEqual(log.sent, []);
  await say();
  await settle();
  assert.equal(call.state.transcript, "Add a project page to the website.", "not a folder, so it is for the agent");
  await settle(2500);
  assert.equal(log.sent.length, 1);
});

test("talking over Cortex turns it down at once; a cough turns it back up", async (t) => {
  const { call, live, log, frames, settle, holdSpeech } = await setup(t, { heard: ["Stop."], live: [""], level: () => 0.1 });
  holdSpeech(true);
  void call._say("The tests pass and everything is ready to go.");
  frames(0.03, 20);
  assert.deepEqual(log.ducked.filter(Boolean), [], "its own echo is ignored");
  frames(0.2, 4);
  assert.equal(log.ducked.at(-1), true);
  await settle();
  frames(0.001, 30);
  await settle();
  assert.equal(log.ducked.at(-1), false);
  assert.equal(call.state.phase, "speaking", "a cough doesn't stop it");
  live[0] = "What about the tests";
  frames(0.2, 12);
  await settle();
  frames(0.2, 10);
  await settle();
  assert.equal(call.state.phase, "hearing", "words that match its own still count when the voice is the user's");
});

test("a slow start is not silent, and an approval calls the user over", async (t) => {
  const { log, settle } = await working(t, { heard: ["One."] });
  const count = log.said.length;
  await settle(4000);
  assert.equal(log.said.length, count, "not at once");
  await settle(1200);
  assert.equal(log.said.at(-1), "Working on it.");
  log.event({ type: "approval_request", chatId: "a", approval: { provider: "Claude", kind: "file_change", toolName: "Write", path: "C:\\code\\notes.txt" } });
  await settle(400);
  assert.equal(log.said.at(-1), "Claude wants to write notes.txt. Please check it on screen.");
});

test("the answer starts being said while it is still written, and is said once", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Fix the login test."] });
  await say();
  await settle(2500);
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  assert.deepEqual(log.said, ["It is done."]);
  assert.equal(call.state.phase, "working", "the agent still has the turn");
  await settle(25_000);
  assert.deepEqual(log.said, ["It is done."], "no 'still working' after the answer began");
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done.\n\nDetails." });
  await settle();
  assert.deepEqual(log.said, ["It is done."]);
  assert.equal(call.state.phase, "listening");
});

test("an answer that ends while its opening is being said waits for it", async (t) => {
  const { call, log, say, settle, holdSpeech } = await setup(t, { heard: ["Fix the login test."] });
  await say();
  await settle(2500);
  holdSpeech(true);
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle();
  assert.equal(call.state.phase, "speaking");
  assert.equal(call.state.speaking, "It is done.");
  call.skip();
  await settle(300);
  assert.equal(call.state.phase, "listening");
  assert.deepEqual(log.said, ["It is done."]);
});

test("asked for more, the call reads on after the opening instead of stopping there", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Explain it more in three or four lines at least."], spoken: (mode) => (mode === "full" ? "It is done. Here is why. And how." : "It is done.") });
  await say();
  await settle(2500);
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  await settle(300);
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done.\n\nHere is why. And how." });
  await settle(300);
  await settle(300);
  assert.deepEqual(log.said, ["It is done.", "Here is why. And how."], "the rest, and nothing twice");
  assert.equal(call.lastSpoken, "It is done. Here is why. And how.", "'say that again' means all of it");
  assert.equal(call.state.phase, "listening");
});

test("asked for more: Skip during the opening skips the rest too", async (t) => {
  const spoken = (mode) => (mode === "full" ? "It is done. Here is why." : "It is done.");
  const skipped = await setup(t, { heard: ["Tell me more about that."], spoken });
  await skipped.say();
  await skipped.settle(2500);
  skipped.holdSpeech(true);
  skipped.log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  skipped.call.skip();
  await skipped.settle(300);
  skipped.log.event({ type: "completed", chatId: "a", finalAnswer: "It is done.\n\nHere is why." });
  await skipped.settle(300);
  assert.deepEqual(skipped.log.said, ["It is done."]);
  assert.equal(skipped.call.state.phase, "listening");
});

test("the agent's own words for the ear are said once, in place of the short version", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Explain it more.", "Read it all."], spoken: (mode) => (mode === "full" ? "All that is on screen." : "Short.") });
  await say();
  await settle(2500);
  log.event({ type: "answer_opening", chatId: "a", spoken: "It works. Here is why." });
  log.event({ type: "completed", chatId: "a", finalAnswer: "On screen.", spoken: "It works. Here is why." });
  await settle(300);
  assert.deepEqual(log.said, ["It works. Here is why."]);
  assert.equal(call.state.phase, "listening");
  await say();
  await settle(300);
  assert.equal(log.said.at(-1), "All that is on screen.");
});

test("asked for more, with no early opening, all of it is read", async (t) => {
  const { log, say, settle } = await setup(t, { heard: ["Can you explain that?"], spoken: (mode) => (mode === "full" ? "It is done. Here is why." : "It is done.") });
  await say();
  await settle(2500);
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done.\n\nHere is why." });
  await settle(300);
  assert.deepEqual(log.said, ["It is done. Here is why."]);
});

test("an opening that was only a remark doesn't replace the answer", async (t) => {
  const { log, say, settle } = await setup(t, { heard: ["Fix the login test."] });
  await say();
  await settle(2500);
  log.event({ type: "answer_opening", chatId: "a", spoken: "I'll look first." });
  log.event({ type: "tool_call", chatId: "a", kind: "read", label: "Read a.js" });
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle(300);
  assert.deepEqual(log.said, ["I'll look first.", "It is done."]);
});

test("'stop' while the opening is said still stops the agent", async (t) => {
  const { call, log, say, settle, holdSpeech } = await setup(t, { heard: ["Fix the login test.", "stop"] });
  await say();
  await settle(2500);
  holdSpeech(true);
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  await say();
  assert.deepEqual(log.agentStops, ["a"]);
  holdSpeech(false);
  log.event({ type: "interrupted", chatId: "a" });
  await settle(300);
  assert.equal(call.state.phase, "listening");
});

test("a sub-agent's step after the opening doesn't make it said twice", async (t) => {
  const { log, say, settle } = await setup(t, { heard: ["Fix the login test."] });
  await say();
  await settle(2500);
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  log.event({ type: "tool_call", chatId: "a", kind: "read", label: "Read a.js" });
  log.event({ type: "completed", chatId: "a", finalAnswer: "It is done." });
  await settle(300);
  assert.deepEqual(log.said, ["It is done."]);
});

test("no early opening while an approval waits, with replies off, or for another chat", async (t) => {
  const { app, log, say, settle } = await setup(t, { heard: ["Fix the login test."] });
  await say();
  await settle(2500);
  app.replies = "off";
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  app.replies = "summary";
  app.chatId = "b";
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  app.chatId = "a";
  log.event({ type: "approval_request", chatId: "a", approval: { id: "1" } });
  const before = log.said.length;
  log.event({ type: "answer_opening", chatId: "a", spoken: "It is done." });
  assert.equal(log.said.length, before);
});

const OPENING = "The tests pass now. The bug was in the login form.";
// A call whose agent has begun its answer: the opening is being read out.
const reading = async (t, { heard = [], ...options } = {}) => {
  const kit = await setup(t, { spoken: OPENING, ...options, heard: ["Fix the login test.", ...heard] });
  await kit.say();
  await kit.settle(5000);
  await kit.settle(300);
  kit.holdSpeech(true);
  kit.log.event({ type: "answer_opening", chatId: "a", spoken: OPENING });
  return kit;
};

test("with interrupting off, nothing Cortex says while the agent works is heard", async (t) => {
  const { call, log, say, settle, app } = await reading(t, { heard: ["snow, a bug was in logging farm.", "Update the readme."], context: { interrupt: false }, takes: true });
  await say();
  await settle(5000);
  assert.deepEqual(log.added, []);
  assert.equal(call.state.next, "");
  call.skip();
  await settle(300);
  void call._speak("Sent.");
  await say();
  assert.equal(call.state.next, "", "a short line is its own voice too");
  call.skip();
  await settle(300);
  await say();
  assert.equal(call.state.next, "snow, a bug was in logging farm.", "in a quiet room the microphone is open again");
  assert.equal(app.interrupt, false);
});

test("with interrupting off, an approval waits for the end of their sentence", async (t) => {
  const { call, log, frames, settle } = await working(t, { heard: ["One.", "Update the readme."], context: { interrupt: false } });
  frames(0.2, 12);
  log.event({ type: "approval_request", chatId: "a", approval: { provider: "Claude", kind: "command" } });
  assert.equal(call.state.phase, "approval");
  assert.doesNotMatch(log.said.at(-1) || "", /check it on screen/);
  frames(0.001, 30);
  await settle();
  assert.equal(call.state.next, "Update the readme.", "what they said is not lost");
  await settle();
  assert.match(log.said.at(-1), /check it on screen/);
});

test("the bar knows what is being read, and Skip stops only the voice", async (t) => {
  const { call, log, settle, holdSpeech } = await reading(t);
  assert.equal(call.state.phase, "working");
  assert.equal(call.state.speaking, OPENING);
  assert.equal(call.state.reading, true);
  call.skip();
  assert.equal(call.state.speaking, "", "at once");
  assert.equal(log.stopped, 1);
  assert.deepEqual(log.agentStops, []);
  holdSpeech(false);
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
  await settle(300);
  await settle(300);
  assert.equal(call.state.phase, "listening");
  assert.equal(log.said.filter((text) => text === OPENING).length, 1, "what was skipped isn't read again");
  void call._speak("Sent.");
  assert.deepEqual([call.state.speaking, call.state.reading], ["Sent.", false]);
});

test("the Stop button silences the answer at once, and nothing more is read", async (t) => {
  const { call, log, settle } = await reading(t);
  call.quiet("other");
  assert.equal(log.stopped, 0, "another chat's Stop is not for this one");
  call.quiet("a");
  assert.equal(log.stopped, 1);
  const count = log.said.length;
  // Too late: it finished instead.
  log.event({ type: "completed", chatId: "a", finalAnswer: "Something else.", cortexAction: "open settings" });
  for (let i = 0; i < 4; i += 1) await settle(300);
  assert.equal(call.state.phase, "listening");
  assert.equal(log.said.length, count);
});

test("a stop from elsewhere silences the answer too", async (t) => {
  const { call, log, settle } = await reading(t);
  log.event({ type: "interrupted", chatId: "a" });
  assert.equal(log.stopped, 1);
  await settle(300);
  assert.equal(call.state.phase, "listening");
});

test("'stop' works when the agent finishes before the word is recognised", async (t) => {
  for (const [name, answer] of [["the answer", OPENING], ["a remark", "The final answer."]]) {
    await t.test(name, async (t) => {
      const { call, log, frames, settle } = await reading(t, { heard: ["stop"], spoken: answer });
      frames(0.2, 12);
      log.event({ type: "completed", chatId: "a", finalAnswer: answer });
      await settle();
      const count = log.said.length;
      frames(0.001, 30);
      for (let i = 0; i < 4; i += 1) await settle(300);
      assert.equal(log.stopped, 1);
      assert.equal(log.said.length, count);
      assert.equal(call.state.phase, "listening");
    });
  }
});

test("'stop' while a remark is finished before the answer: neither goes on", async (t) => {
  const { call, log, say, settle } = await reading(t, { heard: ["stop"], spoken: "The final answer." });
  log.event({ type: "completed", chatId: "a", finalAnswer: "The final answer." });
  await settle();
  const count = log.said.length;
  await say();
  for (let i = 0; i < 4; i += 1) await settle(300);
  assert.equal(log.said.length, count);
  assert.equal(call.state.phase, "listening");
});

test("'stop' during the answer is not answered, and stops what would follow", async (t) => {
  const { call, log, live, frames, settle, holdSpeech } = await reading(t, { heard: ["Stop."], live: ["Stop."] });
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING, cortexAction: "end the call" });
  await settle();
  assert.equal(call.state.phase, "speaking");
  assert.equal(live.length, 1);
  const count = log.said.length;
  frames(0.2, 12);
  await settle();
  assert.equal(log.stopped, 1, "while the word is still being said");
  holdSpeech(false);
  frames(0.001, 30);
  for (let i = 0; i < 3; i += 1) await settle(300);
  assert.equal(log.said.length, count, "no 'okay, dropped'");
  assert.equal(call.state.phase, "listening");
});

test("whatever is said during the opening, the whole answer is heard after it", async (t) => {
  for (const [words, reply] of [["How is it going?", "Still working. It's just getting started."], ["Update the readme file.", null]]) {
    await t.test(words, async (t) => {
      const { call, log, frames, settle, holdSpeech } = await reading(t, { heard: [words], live: [words], context: { updates: false }, takes: true });
      frames(0.2, 12);
      await settle();
      assert.equal(log.stopped, 1, "it goes quiet for them");
      assert.equal(call.state.phase, "working");
      assert.equal(call.state.live, words);
      holdSpeech(false);
      frames(0.001, 30);
      await settle(300);
      if (reply) assert.equal(log.said.at(-1), reply);
      const count = log.said.length;
      log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
      await settle();
      assert.deepEqual(log.said.slice(count), [OPENING]);
      await settle(300);
      assert.equal(call.state.phase, reply ? "listening" : "review", "and what they asked for comes next");
    });
  }
});

test("a line of Cortex's own over the opening doesn't lose the answer", async (t) => {
  const { log, settle, holdSpeech } = await reading(t);
  log.event({ type: "approval_request", chatId: "a", approval: { provider: "Claude", kind: "command" } });
  holdSpeech(false);
  log.event({ type: "approval_resolved", chatId: "a" });
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
  await settle();
  assert.equal(log.said.at(-1), OPENING);
  assert.equal(log.said.filter((text) => text === OPENING).length, 2);
});

test("'say that again' during the opening starts it over, and it isn't read a third time", async (t) => {
  const { log, say, settle, holdSpeech } = await reading(t, { heard: ["Say that again."] });
  await say();
  assert.deepEqual(log.said.slice(-2), [OPENING, OPENING]);
  const count = log.said.length;
  holdSpeech(false);
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
  await settle(300);
  assert.equal(log.said.length, count);
});

test("'never mind' over the opening silences it and leaves the agent alone", async (t) => {
  const { log, say, settle } = await reading(t, { heard: ["Never mind."] });
  await say();
  assert.equal(log.stopped, 1);
  const count = log.said.length;
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
  for (let i = 0; i < 3; i += 1) await settle(300);
  assert.equal(log.said.length, count);
  assert.deepEqual(log.agentStops, []);
});

test("Cortex's own voice, misheard, never goes to the agent by itself", async (t) => {
  const echo = "snow, a bug was in logging farm.";
  // The microphone hears `mic` while Cortex plays at 0.1. A Windows voice gives no level.
  for (const [name, level, mic, words, waits] of [
    ["a faint echo", () => 0.1, 0.03, echo, true],
    ["an echo of a Windows voice", undefined, 0.03, echo, true],
    ["the user, louder than the echo", () => 0.1, 0.4, "Add photos to the snags.", false],
    ["a loud echo, taken for the user", () => 0.1, 0.4, `The tests pass now. ${echo}`, true],
  ]) {
    await t.test(name, async (t) => {
      const { call, log, frames, settle } = await reading(t, { heard: [words], level, takes: true });
      frames(0.03, 12); // learns how loud its own echo is
      frames(mic, 14);
      frames(0.001, 30);
      await settle();
      await settle(60_000);
      assert.equal(call.state.next, waits ? words : "");
      assert.equal(/my own voice/.test(call.state.nextHold), waits);
      assert.equal(log.added.length, waits ? 0 : 1);
    });
  }
});

test("someone who talks on after Cortex went quiet is not taken for an echo", async (t) => {
  const { call, log, live, frames, settle } = await reading(t, { heard: ["Then add photos to the snags, please."], live: ["Then add photos"], takes: true });
  assert.equal(live.length, 1);
  frames(0.2, 12);
  await settle(300);
  frames(0.2, 20);
  frames(0.001, 30);
  await settle();
  assert.equal(call.state.nextHold, "");
  await settle(5000);
  assert.equal(log.added.length, 1);
});

test("'read it all' during the opening means this answer, not the one before", async (t) => {
  const { call, log, say, settle, holdSpeech } = await reading(t, { heard: ["Read it all."] });
  call.lastReply = "The answer before.";
  await say();
  holdSpeech(false);
  assert.ok(!log.said.includes("The answer before."));
  log.event({ type: "completed", chatId: "a", finalAnswer: `${OPENING} And this is the rest.` });
  call.skip();
  await settle(300);
  await settle();
  assert.equal(log.said.at(-1), `${OPENING} And this is the rest.`);
});

test("talking over an opening that outlived its turn has the call listen at once", async (t) => {
  const { call, log, frames, settle } = await reading(t, { heard: ["Now add photos."], live: ["Now add photos"] });
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
  await settle();
  assert.equal(call.state.phase, "speaking");
  frames(0.2, 12);
  await settle();
  assert.equal(call.state.phase, "hearing");
  assert.equal(call.state.speaking, "");
});

test("'stop' is understood in the middle of Cortex's own words", async (t) => {
  const mixed = "the bug was in stop the login form";
  const { call, log, frames, settle } = await reading(t, { heard: [mixed], live: [mixed] });
  frames(0.2, 12);
  await settle();
  assert.equal(log.stopped, 1, "silent while the word is still being said");
  frames(0.001, 30);
  await settle();
  assert.deepEqual(log.agentStops, ["a"]);
  assert.equal(call.state.next, "");
  const { stopOverEcho } = await load("voicePhrases.js");
  assert.ok(!stopOverEcho("press stop to end it", "Press Stop to end it."), "its own word");
  assert.ok(!stopOverEcho("the bug was in the login form and add a stop button", OPENING), "part of an order");
});

test("'please stop' drops a message that waits, like 'cancel'", async (t) => {
  const { call, log, say, settle } = await setup(t, { heard: ["Fix the login test.", "Please stop."] });
  await say();
  assert.equal(call.state.phase, "review");
  await say();
  await settle(300);
  assert.equal(log.said.at(-1), "Okay, dropped.");
  await settle(10_000);
  assert.deepEqual(log.sent, []);
  assert.equal(call.state.phase, "listening");
});

test("a 'stop' that quieted Cortex counts, even if the whole recording hides it", async (t) => {
  const { call, log, frames, settle } = await reading(t, { heard: ["the bug was in the login form"], live: ["stop"] });
  frames(0.2, 12);
  await settle();
  assert.equal(log.stopped, 1);
  frames(0.001, 30);
  await settle();
  assert.deepEqual(log.agentStops, ["a"]);
  assert.equal(call.state.next, "");
});

test("Settings opened while the user talks over Cortex: its voice doesn't stay turned down", async (t) => {
  const { app, call, log, frames, settle } = await reading(t, { level: () => 0.1 });
  frames(0.03, 20);
  frames(0.2, 6);
  assert.equal(log.ducked.at(-1), true);
  app.visible = false;
  frames(0.2, 2);
  assert.equal(log.ducked.at(-1), false, "nobody is heard there, so there is nobody to be quiet for");
  assert.equal(call.state.speaking, OPENING, "it reads on");
  await settle();
  assert.equal(call.state.hearing, false);
});

test("the tone that says 'your turn' is not played where nothing is heard", async (t) => {
  const { app, call, log, settle } = await reading(t);
  const count = log.cues.filter((name) => name === "listening").length;
  app.visible = false;
  log.event({ type: "completed", chatId: "a", finalAnswer: OPENING });
  await settle();
  call.skip();
  await settle(300);
  await settle(300);
  assert.equal(call.state.phase, "listening");
  assert.equal(log.cues.filter((name) => name === "listening").length, count);
});

test("'read it all' after an error or a stop reads what is left on screen, not the answer before", async (t) => {
  for (const type of ["error", "interrupted"]) {
    await t.test(type, async (t) => {
      const { app, log, say, settle } = await working(t, { heard: ["One.", "Two.", "Read the whole answer.", "Three.", "Read the whole answer."] });
      const turn = async (event) => { log.event({ chatId: "a", ...event }); await settle(); await settle(300); };
      await turn({ type: "completed", finalAnswer: "The first answer, whole." });
      await say();
      await settle(5000);
      await turn({ type, partialText: "Half of the second" });
      await say();
      await settle();
      assert.equal(log.said.at(-1), "Half of the second");
      await settle(300);
      // Nothing was written, or in a chat that isn't open: the last one stays.
      await say();
      await settle(5000);
      app.chatId = "b";
      await turn({ type, partialText: "From the other chat" });
      app.chatId = "a";
      await say();
      await settle();
      assert.equal(log.said.at(-1), "Half of the second");
    });
  }
});

test("with two cards open, answering one or its being taken back leaves the call waiting for the other", async (t) => {
  const { call, log, say, settle } = await working(t, { heard: ["Run the tests.", "Yes."], takes: true });
  const card = (id) => ({ type: "approval_request", chatId: "a", approval: { id, provider: "Claude", kind: "command", toolName: "Monitor" } });
  log.event(card("1"));
  log.event(card("2"));
  await settle(400);
  assert.match(log.said.at(-1), /^Claude wants to run a command\..*check it on screen/);
  log.event({ type: "approval_resolved", chatId: "a", approvalId: "1", decision: "decline", by: "withdrawn by the agent" });
  assert.equal(call.state.phase, "approval");
  await say();
  await settle(2500);
  assert.match(log.said.at(-1), /your click/);
  log.event({ type: "approval_resolved", chatId: "a", approvalId: "2", decision: "approve" });
  assert.equal(call.state.phase, "working");
});

// ------------------------------------------------------ another chat opened ---

test("an answer is not read on, or again, once another chat is open", async (t) => {
  const kit = await reading(t, { heard: ["Say that again.", "Read it all.", "Read it all."] });
  const { app, call, log, say, settle } = kit;
  app.chatId = "b";
  call.chatOpened();
  assert.equal(log.stopped, 1, "silent at once");
  log.event({ type: "completed", chatId: "a", finalAnswer: `${OPENING} And more.` });
  kit.holdSpeech(false);
  await settle(300);
  assert.equal(log.said.at(-1), "The other chat has finished.");
  await settle(300);
  const count = log.said.length;
  Object.assign(call, { lastSpoken: OPENING, spokenFrom: "a", lastReply: `${OPENING} And more.`, replyFrom: "a" });
  await say();
  await settle(300);
  await say();
  await settle(300);
  assert.deepEqual(log.said.slice(count), ["That was in another chat.", "That was in another chat."]);
  app.chatId = "a";
  Object.assign(call, { lastSpoken: OPENING, spokenFrom: "a" });
  await say();
  await settle(300);
  assert.equal(log.said.at(-1), `${OPENING} And more.`);
  assert.equal(log.sent.length, 1, "none of it went to an agent");
});

test("a chat opened while the answer is being shortened doesn't hear it", async (t) => {
  const { app, call, log, say, settle } = await setup(t, { heard: ["One."] });
  await say();
  await settle(2500);
  const { spoken } = call.api;
  call.api.spoken = async (...args) => { app.chatId = "b"; return spoken(...args); };
  log.event({ type: "completed", chatId: "a", finalAnswer: "Private answer." });
  await settle(300);
  assert.deepEqual(log.said, ["The other chat has finished."]);
});

test("what was said to Cortex in one chat is not done in another", async (t) => {
  const done = [];
  const kit = await setup(t, { heard: ["New chat.", "One."], runCommand: async (command) => { done.push(command.type); return { say: "Done." }; } });
  const { app, call, log, say, settle } = kit;
  const { transcribe } = call.api;
  // The other chat is opened while the words are being written down.
  call.api.transcribe = async (...args) => { app.chatId = "b"; return transcribe(...args); };
  await say();
  await settle(300);
  assert.deepEqual(done, []);
  assert.match(log.said.at(-1), /^You switched chats, so I didn't do that/);
  call.api.transcribe = transcribe;

  await say();
  await settle(2500);
  app.chatId = "a";
  log.event({ type: "completed", chatId: "b", finalAnswer: "", cortexAction: "New chat." });
  await settle(300);
  await settle(300);
  assert.deepEqual(done, [], "nor what the agent of the other chat passed on");
  assert.match(log.said.at(-1), /you switched chats, so I didn't do it/);
});

test("a new chat in one project is not the new chat of another", async (t) => {
  const { app, call, log, say, settle } = await setup(t, { heard: ["Delete the old build."], context: { chatId: "" } });
  await say();
  app.repoRoot = "C:/other";
  await settle(60_000);
  assert.deepEqual(log.sent, []);
  assert.match(call.state.hold, /Check the message|switched chats/);
});

test("work in another chat stays supervised, whatever the open chat's agent can do", async (t) => {
  const { loadWeb } = require("./support/webModule");
  const at = (file) => pathToFileURL(path.join(__dirname, "support", file)).href;
  const { default: useVoiceCall } = await loadWeb(t, "/src/hooks/useVoiceCall.js", { react: at("tinyReact.mjs"), "../app/voiceCall.js": at("stubs.mjs"), "../app/voiceDevices.js": at("stubs.mjs") });
  const { render } = await import(at("tinyReact.mjs"));
  const { made } = await import(at("stubs.mjs"));
  globalThis.tinyReact.cells.length = 0;
  const { window } = globalThis;
  globalThis.window = {};
  t.after(() => { globalThis.window = window; });
  const added = [];
  // The open chat goes on with Hermes, which can't ask; the work is in another.
  render(() => useVoiceCall({
    context: { chatId: "b", repoRoot: "C:/repo", supervised: false, superviseWork: true }, postJson: async () => ({}),
    sendMessage() {}, stopChat() {}, app: () => ({}), addToWork: async (...args) => { added.push(args); return true; },
  }));
  await made.VoiceCall.addToWork("And push it.", "a");
  assert.deepEqual(added, [["a", "And push it.", { inputMethod: "voice", superviseTurn: true }]]);
});
