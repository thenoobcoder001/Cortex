"use strict";

// Child process that turns text into speech with Kokoro, so the work can't
// slow down or crash the backend. Messages:
//   { id, type: "load", modelPath }
//   { id, type: "speak", text, voice, speed }
// Each gets { id, ok, pcm?, error? }; pcm is 16-bit mono at 24 kHz.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { toPhonemes, toTokens } = require("./kokoroText");

const STYLE_SIZE = 256;
const voices = new Map();
let folder = "";
let ort = null;
let session = null;

async function load(modelPath) {
  ort = require("onnxruntime-web");
  ort.env.wasm.numThreads = Math.max(1, Math.min(8, os.availableParallelism() >> 1));
  folder = path.dirname(modelPath);
  session = await ort.InferenceSession.create(fs.readFileSync(modelPath), { executionProviders: ["wasm"] });
}

// One style per sentence length, 256 numbers each.
function styleFor(voice, length) {
  if (!voices.has(voice)) {
    const bytes = fs.readFileSync(path.join(folder, `${voice}.bin`));
    voices.set(voice, new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length)));
  }
  const styles = voices.get(voice);
  const row = Math.min(length, styles.length / STYLE_SIZE - 1);
  return styles.slice(row * STYLE_SIZE, (row + 1) * STYLE_SIZE);
}

async function speak({ text, voice, speed }) {
  const { phonemize } = require("phonemizer");
  const tokens = toTokens(await toPhonemes(text, phonemize, voice.startsWith("b") ? "en" : "en-us"));
  if (!tokens.length) return Buffer.alloc(0);
  const { waveform } = await session.run({
    input_ids: new ort.Tensor("int64", BigInt64Array.from([0, ...tokens, 0], BigInt), [1, tokens.length + 2]),
    style: new ort.Tensor("float32", styleFor(voice, tokens.length), [1, STYLE_SIZE]),
    speed: new ort.Tensor("float32", [speed], [1]),
  });
  const pcm = Buffer.alloc(waveform.data.length * 2);
  waveform.data.forEach((sample, i) => pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), i * 2));
  return pcm;
}

let queue = Promise.resolve();
process.on("message", (message) => {
  queue = queue.then(async () => {
    try {
      if (message.type === "load") await load(message.modelPath);
      const pcm = message.type === "speak" ? await speak(message) : null;
      process.send({ id: message.id, ok: true, pcm });
    } catch (error) {
      process.send({ id: message.id, ok: false, error: String(error?.message || error) });
    }
  });
});
process.on("disconnect", () => process.exit(0));
