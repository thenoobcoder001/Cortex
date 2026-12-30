"use strict";

// Child process that owns the native speech engine, so a crash in native code
// or a long decode can't take the backend with it. Messages:
//   { id, type: "load", modelPath, threads }
//   { id, type: "transcribe", pcm: Float32Array (16 kHz mono), vocabulary }
// Each gets { id, ok, text?, error? }.

const fs = require("node:fs");
const path = require("node:path");

let model = null;

function loadEngine() {
  const root = path.join(__dirname, "..", "node_modules");
  // Native libraries can't be opened from inside app.asar.
  const native = path.join(root, "@transcribe-cpp", "win32-x64-cpu-vulkan", "transcribe.dll")
    .replace(/\.asar([\\/])/, ".asar.unpacked$1");
  if (process.platform === "win32" && native.includes(".asar.unpacked") && fs.existsSync(native)) {
    process.env.TRANSCRIBE_LIBRARY = native;
  }
  return require(path.join(root, "transcribe-cpp", "dist", "index.js"));
}

async function handle(message) {
  if (message.type === "load") {
    const engine = loadEngine();
    model = await engine.TranscribeModel.load(message.modelPath, { backend: "cpu" });
    return {};
  }
  if (message.type === "transcribe") {
    if (!model) throw new Error("The speech model is not loaded.");
    const options = { timestamps: "none" };
    if (message.vocabulary?.length && model.supports("vocabulary")) options.vocabulary = message.vocabulary;
    const result = await model.transcribe(message.pcm, options);
    return { text: String(result.text || "").trim() };
  }
  throw new Error(`Unknown speech request: ${message.type}`);
}

let queue = Promise.resolve();
process.on("message", (message) => {
  queue = queue.then(async () => {
    try {
      process.send({ id: message.id, ok: true, ...(await handle(message)) });
    } catch (error) {
      process.send({ id: message.id, ok: false, error: String(error?.message || error) });
    }
  });
});
process.on("disconnect", () => process.exit(0));
