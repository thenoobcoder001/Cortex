"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadWeb } = require("./support/webModule");

async function setup(t) {
  const [{ default: VoiceSettings, MicrophoneRow, ModelRows, QualityRow }, { DEFAULT_UI_PREFS }] = [
    await loadWeb(t, "/src/components/VoiceSettings.jsx"), await loadWeb(t, "/src/app/constants.js"),
  ];
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  global.window ||= {};
  return {
    page: (prefs) => renderToStaticMarkup(createElement(VoiceSettings, { backendUrl: "", uiPrefs: { ...DEFAULT_UI_PREFS, ...prefs } })),
    microphone: (props) => renderToStaticMarkup(createElement(MicrophoneRow, props)),
    quality: (props) => renderToStaticMarkup(createElement(QualityRow, props)),
    models: (props) => renderToStaticMarkup(createElement(ModelRows, props)),
  };
}

test("what Cortex says aloud is one choice, and shows what was chosen before", async (t) => {
  const { page } = await setup(t);
  assert.match(page(), /What Cortex says aloud[^]*?selected="">A short answer</);
  assert.match(page({ voiceReplies: "off", voiceUpdates: true }), /selected="">Progress and when it&#x27;s done</);
  assert.match(page({ voiceReplies: "full", voiceUpdates: false }), /selected="">The whole answer</);
  assert.match(page(), /Start a call[^]*?Ctrl\+Shift\+D/);
  assert.doesNotMatch(page(), /Progress updates|Read answers aloud/);
});

test("the voice models share one line once both are ready", async (t) => {
  const { models } = await setup(t);
  const ready = (name) => ({ state: "ready", name });
  const both = models({ speech: ready("Parakeet"), voice: ready("Kokoro") });
  assert.equal(both.split('class="setting-row"').length - 1, 1);
  assert.match(both, /Parakeet[^]*Kokoro/);
  const one = models({ speech: ready("Parakeet"), voice: { state: "missing", name: "Kokoro", sizeBytes: 90 * 1024 * 1024 } });
  assert.equal(one.split("<button").length - 1, 1);
  assert.match(one, /90 MB/);
  assert.match(one, /uses a Windows voice/);
  assert.match(models({ speech: ready("Parakeet"), voice: { state: "missing", sizeBytes: 1 }, other: ready("Kokoro") }), /uses the other natural voice/);
});

test("the natural voice can be full or light, with the size of each", async (t) => {
  const { page, quality } = await setup(t);
  assert.match(page(), /Natural voice[^]*?value="full" selected=""/);
  assert.match(page({ voiceQuality: "light" }), /Natural voice[^]*?value="light" selected=""/);
  const voices = { full: { sizeBytes: 312 * 1024 * 1024 }, light: { sizeBytes: 90 * 1024 * 1024 } };
  assert.match(quality({ quality: "light", voices }), />Full, 312 MB<[^]*selected="">Light, 90 MB</);
});

test("the chosen microphone is asked for, and the default one is used without a choice", async (t) => {
  const { listMicrophones, openMicrophone } = await loadWeb(t, "/src/app/voiceDevices.js");
  const asked = [];
  const devices = [["default", "Default - Desk"], ["communications", "Communications - Desk"], ["a1", "Desk"], ["b2", "Headset"], ["c3", ""]];
  const own = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: {
    enumerateDevices: async () => [...devices.map(([deviceId, label]) => ({ kind: "audioinput", deviceId, label })), { kind: "audiooutput", deviceId: "s", label: "Speakers" }],
    getUserMedia: async ({ audio }) => { asked.push(audio.deviceId); throw new Error("no sound in tests"); },
  } } });
  t.after(() => Object.defineProperty(globalThis, "navigator", own));
  assert.deepEqual((await listMicrophones()).map((device) => device.label), ["Desk", "Headset"]);
  await assert.rejects(openMicrophone(() => {}, "b2"));
  await assert.rejects(openMicrophone(() => {}));
  assert.deepEqual(asked, [{ ideal: "b2" }, undefined]);
});

test("the microphone list keeps a choice that is not plugged in", async (t) => {
  const { microphone } = await setup(t);
  const microphones = [{ deviceId: "a1", label: "Desk" }];
  assert.match(microphone({ microphones, chosen: "" }), /selected="">Windows default/);
  assert.match(microphone({ microphones, chosen: "a1" }), /selected="">Desk/);
  assert.match(microphone({ microphones, chosen: "b2" }), /selected="">Not plugged in/);
});
