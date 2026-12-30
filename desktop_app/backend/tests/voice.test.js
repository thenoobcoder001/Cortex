"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DesktopSessionService } = require("../sessionService");
const { InterruptError } = require("../providers");
const { startBackendServer } = require("../server");
const { SpeechEngine, pcm16ToFloat32 } = require("../speechEngine");
const { SpeechModel } = require("../speechModel");
const { VOICE_NOTE, holdReason, spokenReply, takeCortexAction } = require("../voiceText");
const { projectVocabulary } = require("../routes/voice");

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── What gets spoken ──────────────────────────────────────────────────────

test("a spoken summary is the opening of the answer, without markdown", () => {
  const reply = "**Fixed.** The login test passes now; the bug was in `auth.js`.\n\n## Details\n- changed `src/lib/auth.js:42`\n\n```js\nconst x = 1;\n```";
  assert.equal(spokenReply(reply), "Fixed. The login test passes now; the bug was in auth.js.");
});

test("a spoken summary skips past a heading or lead-in, code and tables", () => {
  assert.equal(spokenReply("## Summary\n\nAll 12 tests pass."), "Summary. All 12 tests pass.");
  assert.equal(spokenReply("```sh\nnpm test\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nTests pass."), "Tests pass.");
  assert.match(spokenReply("```js\nonly code\n```"), /on screen/);
});

test("paths, links and secrets are not read out", () => {
  assert.equal(spokenReply("I edited backend/routes/voice.js and C:\\repo\\web\\App.jsx."), "I edited voice.js and App.jsx.");
  assert.equal(spokenReply("See [the docs](https://example.com/a) or https://example.com/b now."), "See the docs or a link now.");
  assert.equal(spokenReply('It declares `"react": "^18.2.0"`.'), "It declares react: 18.2.0.");
  assert.doesNotMatch(spokenReply("The key is sk-ant-abcdefghijklmnopqrstuvwxyz."), /abcdefghijkl/);
});

test("long answers are cut at a sentence, and full mode reads more", () => {
  const sentence = "This sentence has exactly seven words here. ";
  const summary = spokenReply(sentence.repeat(30));
  assert.ok(summary.split(/\s+/).length <= 130);
  assert.equal(spokenReply(`${sentence.repeat(14)}\n\nDetails.`), sentence.repeat(14).trim(), "a first paragraph of 98 words is not cut");
  assert.ok(summary.endsWith("here."));
  assert.equal(spokenReply("First part.\n\nSecond part.", { mode: "full" }), "First part. Second part.");
});

// ── What waits for a click ────────────────────────────────────────────────

test("ordinary requests send themselves; risky or secret ones wait", () => {
  for (const text of ["Read the package.json file and tell me the React version.", "Fix the failing login test.", "yes", "Remove the extra padding."]) {
    assert.equal(holdReason(text), "", text);
  }
  assert.match(holdReason("Delete the build folder and push to main."), /check it first/);
  assert.match(holdReason("deploy it"), /check it first/);
  // Describing a feature isn't an order to delete something.
  for (const text of [
    "Build a small site where you can add a snag, mark it fixed, and delete it.", "Add a delete button to each row.",
    "Give people a way to delete a comment.", "Make it so users can edit a note or delete it.", "The priority should reset to medium after I add one.",
    "Add push notifications.", "Fix the merge conflict.", "The password reset is broken.",
  ]) assert.equal(holdReason(text), "", text);
  for (const text of [
    "Delete it.", "You should delete the old build folder.", "We should reset the database.", "Can you delete them?", "Add a delete button, then push to main.",
    "Make it so users can log in, and delete the old folder.", "Fix it so people can log in and then delete it.", "Let users sign up and deploy it.",
    "Run the deploy script.", "Add a way to delete a comment. Delete the old one.", "I want you to delete it.", "Reset the branch.",
  ]) assert.match(holdReason(text), /check it first/, text);
  assert.match(holdReason("the password: hunter2hunter2"), /secret/);
  assert.match(holdReason("  "), /Nothing/);
});

// ── Speech engine ─────────────────────────────────────────────────────────

class FakeWorker extends EventEmitter {
  constructor(answer) { super(); this.answer = answer; this.seen = []; this.killed = false; }
  send(message) {
    this.seen.push(message);
    setImmediate(() => { const reply = this.answer(message); if (reply) this.emit("message", { id: message.id, ...reply }); });
  }
  kill() { this.killed = true; }
}
const readyModel = { find: () => "model.gguf", status: () => ({ state: "ready" }), download() {}, cancel() {} };

test("pcm16ToFloat32 maps the full range", () => {
  const buffer = Buffer.alloc(6);
  buffer.writeInt16LE(-32768, 0); buffer.writeInt16LE(0, 2); buffer.writeInt16LE(16384, 4);
  assert.deepEqual([...pcm16ToFloat32(buffer)], [-1, 0, 0.5]);
});

test("the engine loads once, transcribes, and restarts after a crash", async () => {
  const workers = [];
  const engine = new SpeechEngine({ model: readyModel, forkWorker: () => {
    const worker = new FakeWorker((m) => (m.type === "load" ? { ok: true } : { ok: true, text: "hello" }));
    workers.push(worker);
    return worker;
  } });
  const audio = Buffer.alloc(3200);
  assert.equal(await engine.transcribe(audio, { vocabulary: ["Cortex"] }), "hello");
  assert.equal(await engine.transcribe(audio), "hello");
  assert.deepEqual(workers[0].seen.map((m) => m.type), ["load", "transcribe", "transcribe"]);
  assert.deepEqual(workers[0].seen[1].vocabulary, ["Cortex"]);
  workers[0].emit("exit", 1);
  assert.equal(await engine.transcribe(audio), "hello");
  assert.equal(workers.length, 2);
  engine.stop();
  assert.equal(workers[1].killed, true);
});

test("a crash during recognition rejects instead of hanging", async () => {
  const worker = new FakeWorker((m) => (m.type === "load" ? { ok: true } : null));
  const engine = new SpeechEngine({ model: readyModel, forkWorker: () => worker });
  const pending = engine.transcribe(Buffer.alloc(3200));
  setTimeout(() => worker.emit("exit", 1), 30);
  await assert.rejects(pending, /stopped/);
});

test("too much audio, no audio and a missing model are refused", async () => {
  const engine = new SpeechEngine({ model: { ...readyModel, find: () => "" }, forkWorker: () => assert.fail("must not start") });
  await assert.rejects(engine.transcribe(Buffer.alloc(0)), /No audio/);
  await assert.rejects(engine.transcribe(Buffer.alloc(16000 * 2 * 121)), /too long/);
  await assert.rejects(engine.transcribe(Buffer.alloc(3200)), /not downloaded/);
  engine.stop();
});

// ── Speech model ──────────────────────────────────────────────────────────

function modelFor(content, overrides = {}) {
  return {
    name: "Test", filename: "m.gguf", url: "https://example.test/m.gguf", size: content.length,
    sha256: crypto.createHash("sha256").update(content).digest("hex"), ...overrides,
  };
}
const respond = (content) => async () => ({ ok: true, status: 200, body: (async function *() { yield content.subarray(0, 3); yield content.subarray(3); })() });

test("the model downloads, is verified, and is then found", async () => {
  const content = Buffer.from("model-bytes");
  const model = new SpeechModel({ model: modelFor(content), dir: tmp("cortex-model-"), sharedDirs: [], fetchImpl: respond(content) });
  assert.equal(model.status().state, "missing");
  await model.download();
  assert.equal(model.status().state, "ready");
  assert.equal(fs.readFileSync(model.find(), "utf8"), "model-bytes");
});

test("a model with the wrong contents is thrown away", async () => {
  const content = Buffer.from("model-bytes");
  const dir = tmp("cortex-model-");
  const model = new SpeechModel({ model: modelFor(content, { sha256: "0".repeat(64) }), dir, sharedDirs: [], fetchImpl: respond(content) });
  await model.download();
  assert.equal(model.status().state, "error");
  assert.match(model.status().error, /checksum/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("another app's copy of the model is used in place", () => {
  const content = Buffer.from("model-bytes");
  const shared = tmp("cortex-shared-");
  fs.writeFileSync(path.join(shared, "m.gguf"), content);
  const model = new SpeechModel({ model: modelFor(content), dir: tmp("cortex-model-"), sharedDirs: [shared] });
  assert.equal(model.status().state, "ready");
  assert.equal(model.status().shared, true);
});

// ── Routes and turns ──────────────────────────────────────────────────────

class MemoryConfig {
  constructor(repoRoot) {
    Object.assign(this, {
      repoRoot, path: "", activeChatId: "", model: "claude:claude-opus-5-5", modelExplicit: true, apiKey: "", geminiApiKey: "", openaiApiKey: "",
      promptPreset: "code", toolSafetyMode: "write", permissionMode: "supervised", assistantMemory: "", contextCarryMessages: 5,
      geminiSessionId: "", codexSessionId: "", activeRuns: [], interruptedRuns: [], recentRepoRoots: [repoRoot],
    });
  }
  save() {} reset() {} deleteFile() {}
}

class ScriptedCli {
  constructor(run = async () => "ok") {
    Object.assign(this, { available: true, connected: true, sessionId: "", sessionMode: "fresh", run, calls: [] });
  }
  setRepoRoot() {} setApiKey() {}
  async chatCompletionStreamRaw(messages, _model, options) {
    this.calls.push({ messages, options });
    return this.run({ messages, options, call: this.calls.length });
  }
}

function createService(repoRoot, claudeProvider) {
  return new DesktopSessionService({
    config: new MemoryConfig(repoRoot), repoRoot, claudeProvider,
    codexProvider: new ScriptedCli(), agyProvider: new ScriptedCli(), hermesProvider: new ScriptedCli(),
  });
}

async function collect(stream, onEvent = () => {}) {
  const events = [];
  for await (const event of stream) { events.push(event); await onEvent(event); }
  return events;
}

test("a spoken message is audited by hash, and only the agent sees the voice note", async () => {
  const repoRoot = tmp("cortex-voice-");
  const cli = new ScriptedCli(async ({ options }) => {
    options.onOutput("Let me look.");
    options.onEvent("tool_call", { id: "1", name: "Read", kind: "read", label: "Read a.js" });
    options.onEvent("tool_result", { id: "1", ok: true });
    options.onOutput("It uses React 19.");
    return "Let me look.\n\nIt uses React 19.";
  });
  const service = createService(repoRoot, cli);
  const text = "Which React version is this?";
  const events = await collect(service.sendMessageEvents(text, { repoRoot, inputMethod: "voice" }));

  const done = events.find((event) => event.type === "completed");
  assert.equal(done.finalAnswer, "It uses React 19.");
  assert.equal(done.assistantMessage, "Let me look.\n\nIt uses React 19.");
  assert.ok(cli.calls[0].messages.at(-1).content.endsWith(VOICE_NOTE));
  assert.equal(cli.calls[0].messages.at(-1).inputMethod, undefined);

  const saved = service.chatStore.loadChat(done.chatId).messages[0];
  assert.equal(saved.content, text);
  assert.equal(saved.inputMethod, "voice");

  const entry = service.listAuditEntries(repoRoot, { limit: 50 }).entries.find((item) => item.action === "voice_message");
  assert.ok(entry.detail.includes(crypto.createHash("sha256").update(text).digest("hex")));
  assert.ok(!JSON.stringify(entry).includes(text));

  await collect(service.sendMessageEvents("typed", { chatId: done.chatId, repoRoot }));
  assert.equal(cli.calls[1].messages.at(-1).content, "typed");
  assert.equal(service.listAuditEntries(repoRoot, { limit: 50 }).entries.filter((item) => item.action === "voice_message").length, 1);
});

test("stop then resend: the stopped turn can't disturb the new one", async () => {
  const repoRoot = tmp("cortex-race-");
  const cli = new ScriptedCli(async ({ options, call }) => {
    if (call === 1) {
      options.onOutput("partial");
      await new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true }));
      await wait(80); // the process takes a moment to exit
      throw new InterruptError("Request interrupted.", "partial");
    }
    await wait(120);
    return "second answer";
  });
  const service = createService(repoRoot, cli);
  let chatId = "";
  let second = null;
  const first = await collect(service.sendMessageEvents("first", { repoRoot }), (event) => {
    if (event.type !== "cli_output" || second) return;
    chatId = event.chatId;
    service.interruptChat(chatId);
    second = collect(service.sendMessageEvents("second", { chatId, repoRoot }), (next) => {
      if (next.type === "status") assert.equal(service.requestRegistry.has(chatId), true, "the new turn keeps its lock");
    });
  });
  assert.ok(first.some((event) => event.type === "interrupted"));
  assert.ok((await second).some((event) => event.type === "completed"));
  assert.deepEqual(
    service.chatStore.loadChat(chatId).messages.map((message) => message.content),
    ["first", "partial", "second", "second answer"],
  );
  assert.equal(service.requestRegistry.has(chatId), false);
});

test("voice routes transcribe on the desktop and refuse phones", async () => {
  const repoRoot = tmp("cortex-voice-");
  fs.writeFileSync(path.join(repoRoot, "package.json"), JSON.stringify({ dependencies: { react: "1", "@xterm/xterm": "1" } }));
  assert.deepEqual(projectVocabulary(repoRoot).slice(1, 3), ["react", "xterm"]);
  let heard = null;
  const speech = {
    model: readyModel, status: () => ({ state: "ready" }), prepare: async () => {}, stop() {},
    transcribe: async (audio, options) => { heard = { audio, options }; return "push to main"; },
  };
  const instance = await startBackendServer({ port: 0, service: createService(repoRoot, new ScriptedCli()), speech });
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  const post = (route, body, headers = {}) => fetch(`${base}${route}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    const audio = Buffer.from([1, 2, 200, 255]);
    const response = await post("/api/voice/transcribe", { audio: audio.toString("base64"), repoRoot });
    const data = await response.json();
    assert.equal(data.text, "push to main");
    assert.match(data.hold, /check it first/);
    assert.deepEqual(heard.audio, audio);
    assert.ok(heard.options.vocabulary.includes("react"));
    assert.equal((await post("/api/voice/transcribe", { audio: "" }, { "X-PocketAI-Relay-Device": "phone" })).status, 403);
    assert.equal((await post("/api/voice/transcribe", { audio: "A".repeat(7 * 1024 * 1024) })).status, 400);
  } finally {
    await instance.close();
  }
});

test("what the agent asks Cortex to do is taken off its reply", () => {
  assert.deepEqual(takeCortexAction("They pass. Goodbye.\n\n<cortex>end the call</cortex>\n"), { text: "They pass. Goodbye.", action: "end the call" });
  assert.deepEqual(takeCortexAction("<cortex>add the project WebApp</cortex>"), { text: "", action: "add the project WebApp" });
  for (const text of ["The marker is <cortex>new chat</cortex>", "<cortex>new chat</cortex>\nis what I would write", ""]) assert.deepEqual(takeCortexAction(text), { text, action: "" });
});
