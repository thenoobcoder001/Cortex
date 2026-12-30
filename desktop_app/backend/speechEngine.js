"use strict";

const { fork } = require("node:child_process");
const path = require("node:path");
const { SpeechModel } = require("./speechModel");

const SAMPLE_RATE = 16000;
const MAX_SECONDS = 120;
const REQUEST_TIMEOUT_MS = 60_000;
// The loaded model takes about 1 GB of memory, so let go of it between calls.
const IDLE_UNLOAD_MS = 5 * 60_000;

// 16-bit little-endian mono PCM at 16 kHz -> the floats the engine wants.
function pcm16ToFloat32(buffer) {
  const samples = new Float32Array(buffer.length >> 1);
  for (let i = 0; i < samples.length; i += 1) samples[i] = buffer.readInt16LE(i * 2) / 32768;
  return samples;
}

class SpeechEngine {
  constructor({
    model = new SpeechModel(), forkWorker = null, idleMs = IDLE_UNLOAD_MS, workerFile = "speechWorker.js",
    missing = "The speech model is not downloaded yet. Open Settings, then Voice.",
  } = {}) {
    this.model = model;
    this.idleMs = idleMs;
    this.missing = missing;
    this.forkWorker = forkWorker || (() => fork(path.join(__dirname, workerFile), [], {
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    }));
    this.worker = null;
    this.ready = null;
    this.pending = new Map();
    this.nextId = 1;
    this.idleTimer = null;
  }

  status() {
    return { ...this.model.status(), loaded: Boolean(this.worker) };
  }

  _send(message) {
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.stop("Speech recognition took too long.");
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      worker.send({ ...message, id });
    });
  }

  // Starts the worker and loads the model; safe to call again.
  prepare() {
    this._touch();
    if (this.ready) return this.ready;
    const modelPath = this.model.find();
    if (!modelPath) return Promise.reject(new Error(this.missing));
    const worker = this.forkWorker();
    this.worker = worker;
    worker.on("message", (reply) => {
      const entry = this.pending.get(reply.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(reply.id);
      if (reply.ok) entry.resolve(reply);
      else entry.reject(new Error(reply.error || "Speech recognition failed."));
    });
    const gone = () => {
      if (this.worker === worker) this.stop("The speech engine stopped. Try again.");
    };
    worker.on("exit", gone);
    worker.on("error", gone);
    const ready = this._send({ type: "load", modelPath });
    this.ready = ready;
    ready.catch(() => { if (this.ready === ready) this.stop("The speech engine could not start."); });
    return ready;
  }

  async transcribe(pcm16, { vocabulary = [] } = {}) {
    if (!Buffer.isBuffer(pcm16) || pcm16.length < 2) throw new Error("No audio was received.");
    if (pcm16.length > SAMPLE_RATE * 2 * MAX_SECONDS) throw new Error("That recording is too long.");
    await this.prepare();
    const reply = await this._send({ type: "transcribe", pcm: pcm16ToFloat32(pcm16), vocabulary });
    this._touch();
    return String(reply.text || "");
  }

  _touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop("Speech engine unloaded."), this.idleMs);
    this.idleTimer.unref?.();
  }

  stop(reason = "Speech engine stopped.") {
    clearTimeout(this.idleTimer);
    const worker = this.worker;
    this.worker = null;
    this.ready = null;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    this.pending.clear();
    worker?.kill();
  }
}

module.exports = { MAX_SECONDS, SAMPLE_RATE, SpeechEngine, pcm16ToFloat32 };
