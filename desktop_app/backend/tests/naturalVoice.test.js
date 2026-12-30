"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { startBackendServer } = require("../server");
const { MAX_TOKENS, readable, toPhonemes, toTokens } = require("../kokoroText");
const { SpeechModel, VOICE_MODELS } = require("../speechModel");
const { VOICES, VoiceEngine, Voices } = require("../voiceEngine");

const load = (file) => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "app", file)).href);
const tick = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

class FakeWorker extends EventEmitter {
  constructor() { super(); this.seen = []; }
  send(message) {
    this.seen.push(message);
    setImmediate(() => this.emit("message", { id: message.id, ok: true, pcm: Uint8Array.from([1, 0, 2, 0]) }));
  }
  kill() {}
}
const engineWith = (worker, found = "folder/model.onnx") => new VoiceEngine({
  model: { find: () => found, status: () => ({ state: found ? "ready" : "missing" }), download() {}, cancel() {} },
  forkWorker: () => worker,
});

test("code words are written the way they are said", () => {
  assert.equal(readable("React 18.2.0 is in package.json."), "React 18 point 2 point 0 is in package dot jason.");
  assert.equal(readable("I fixed auth.js and App.jsx."), "I fixed auth dot J S and App dot J S X.");
  assert.equal(readable("Renamed useVoiceCall to start_call"), "Renamed use Voice Call to start call");
  assert.equal(readable("It has 1,200 lines. Done."), "It has 1200 lines. Done.");
});

test("phonemes keep the punctuation, and unknown symbols are dropped", async () => {
  const phonemes = await toPhonemes("Done, now. Then?", async (piece) => [piece.trim().toLowerCase()], "en-us");
  assert.equal(phonemes, "done, now. then?");
  assert.deepEqual(toTokens("a, b☃"), [43, 3, 16, 44]);
  assert.equal(toTokens("a".repeat(900)).length, MAX_TOKENS);
});

test("the voice engine speaks, and falls back to a known voice and speed", async () => {
  const worker = new FakeWorker();
  const engine = engineWith(worker);
  assert.deepEqual([...await engine.say("Hello.", { voice: "../../secret", speed: 99 })], [1, 0, 2, 0]);
  const { type, text, voice, speed } = worker.seen.at(-1);
  assert.deepEqual({ type, text, voice, speed }, { type: "speak", text: "Hello.", voice: VOICES[0], speed: 2 });
  await assert.rejects(engine.say("  "), /nothing to say/);
  await assert.rejects(engine.say("a".repeat(601)), /too long/);
  engine.stop();
  await assert.rejects(engineWith(worker, "").say("Hello."), /not downloaded/);
});

test("a model of several files is ready only when all of them are", async () => {
  const contents = { "a.onnx": Buffer.from("model"), "b.bin": Buffer.from("voice") };
  const files = Object.entries(contents).map(([filename, data]) => ({
    filename, size: data.length, sha256: crypto.createHash("sha256").update(data).digest("hex"), url: `https://example.test/${filename}`,
  }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-kokoro-"));
  const fetched = [];
  const fetchImpl = async (url) => {
    const name = url.split("/").at(-1);
    fetched.push(name);
    return { ok: true, status: 200, body: (async function *() { yield contents[name]; })() };
  };
  fs.writeFileSync(path.join(dir, "a.onnx"), contents["a.onnx"]);
  const model = new SpeechModel({ model: { name: "Two", files }, dir, sharedDirs: [], fetchImpl });
  assert.equal(model.status().state, "missing");
  await model.download();
  assert.deepEqual(fetched, ["b.bin"], "a finished file is not fetched again");
  assert.equal(model.find(), path.join(dir, "a.onnx"));
  for (const { files: own } of Object.values(VOICE_MODELS)) assert.deepEqual(own.slice(1).map((file) => file.filename), VOICES.map((id) => `${id}.bin`));
});

test("the full or the light voice speaks, as chosen, and the other one when only that is here", async () => {
  const workers = { full: new FakeWorker(), light: new FakeWorker() };
  const spoken = () => [workers.full, workers.light].map((worker) => worker.seen.filter(({ type }) => type === "speak").length);
  const voices = new Voices({ full: engineWith(workers.full), light: engineWith(workers.light) });
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, voice: voices });
  const say = (quality) => fetch(`${backend.url}/api/voice/say`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Hello.", quality }) });
  try {
    for (const [quality, counts] of [["full", [1, 0]], ["light", [1, 1]], [undefined, [2, 1]], ["../x", [3, 1]]]) {
      assert.equal((await say(quality)).status, 200);
      assert.deepEqual(spoken(), counts, String(quality));
    }
  } finally {
    await backend.close();
  }
  const [here, missing] = [engineWith(new FakeWorker()), engineWith(new FakeWorker(), "")];
  assert.equal(new Voices({ full: missing, light: here }).engine("full"), here);
  assert.equal(new Voices({ full: here, light: missing }).engine("light"), here);
  assert.equal(new Voices({ full: here, light: missing }).chosen("light"), missing, "what a download is for");
  await assert.rejects(new Voices({ full: missing, light: missing }).engine("light").say("Hello."), /not downloaded/);
});

test("the say route returns audio, on this PC only", async () => {
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, voice: new Voices({ full: engineWith(new FakeWorker()), light: engineWith(new FakeWorker()) }) });
  const post = (headers = {}) => fetch(`${backend.url}/api/voice/say`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ text: "Hello." }),
  });
  try {
    assert.deepEqual(await (await post()).json(), { audio: "AQACAA==", sampleRate: 24000 });
    assert.equal((await post({ "X-PocketAI-Relay-Device": "phone-1" })).status, 403);
    const status = await (await fetch(`${backend.url}/api/voice/status`)).json();
    assert.deepEqual([status.voices.full.state, status.voices.light.state], ["ready", "ready"]);
  } finally {
    await backend.close();
  }
});

test("answers are cut into sentences, and very long ones at a comma", async () => {
  const { speechPieces } = await load("voicePhrases.js");
  assert.deepEqual(speechPieces("Done. React 18.2.0 is in use! Next?"), ["Done.", "React 18.2.0 is in use!", "Next?"]);
  const long = speechPieces(`${"word ".repeat(30)}end, ${"more ".repeat(30)}stop.`);
  assert.equal(long.length, 2);
  assert.ok(long[0].endsWith("end,"));
  assert.ok(speechPieces("x".repeat(500)).every((piece) => piece.length <= 220));
  assert.deepEqual(speechPieces("I fixed the login bug in the auth file, and added a test so that it can't come back. Good, done."),
    ["I fixed the login bug in the auth file,", "and added a test so that it can't come back.", "Good, done."]);
  assert.deepEqual(speechPieces(""), []);
});

test("the speaker plays sentences in order, stops at once, and falls back to Windows", async () => {
  const playing = [];
  const windows = [];
  globalThis.AudioContext = class {
    resume() {}
    createGain() { return { connect() {}, gain: { value: 1, setTargetAtTime() {} } }; }
    createBuffer(_channels, length) { return { getChannelData: () => new Float32Array(length) }; }
    createBufferSource() {
      const source = { connect() {}, start: () => playing.push(source), stop: () => { source.stopped = true; source.onended(); } };
      return source;
    }
  };
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  globalThis.window = { speechSynthesis: { getVoices: () => [], cancel() {}, speak: (utterance) => { windows.push(utterance.text); utterance.onend(); } } };
  try {
    const { createSpeaker } = await load("voiceDevices.js");
    const asked = [];
    const answer = async (request) => { asked.push(request); return { audio: "AQACAA==", sampleRate: 24000 }; };
    const speaker = createSpeaker(() => ({ voiceName: "", voiceRate: 1.2, voiceQuality: "light" }), answer);
    const done = speaker.speak("One. Two. Three.");
    await tick();
    assert.deepEqual(asked.map((request) => request.text), ["One.", "Two."], "the next one is made early");
    assert.deepEqual([asked[0].voice, asked[0].speed, asked[0].quality], ["af_heart", 1.2, "light"]);
    assert.equal(playing.length, 1);
    playing[0].onended();
    await tick();
    assert.equal(playing.length, 2);
    speaker.stop();
    await done;
    await tick();
    assert.equal(playing[1].stopped, true);
    assert.equal(playing.length, 2, "nothing plays after a stop");

    let calls = 0;
    const flaky = createSpeaker(() => ({ voiceName: "", voiceRate: 1 }), async (request) => {
      calls += 1;
      if (calls > 1) throw new Error("engine stopped");
      return answer(request);
    });
    const rest = flaky.speak("One. Two. Three.");
    await tick();
    playing[2].onended();
    await rest;
    assert.deepEqual(windows, ["Two. Three."]);

    await createSpeaker(() => ({ voiceName: "Microsoft David", voiceRate: 1 }), () => assert.fail("not asked")).speak("Hi.");
    assert.equal(windows.at(-1), "Hi.");
  } finally {
    delete globalThis.AudioContext;
    delete globalThis.SpeechSynthesisUtterance;
    delete globalThis.window;
  }
});
