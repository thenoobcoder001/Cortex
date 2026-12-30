"use strict";

// The speech models: one that listens (dictation and voice calls) and one that
// speaks. Where they live, whether they are ready, and downloading them when
// the user asks. Audio never leaves the PC.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const platform = require("./platform");

const SPEECH_MODEL = {
  name: "Parakeet Unified English 0.6B",
  filename: "parakeet-unified-en-0.6b-Q8_0.gguf",
  size: 731357568,
  sha256: "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
  url: "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/7e948f21b7bdbac698d3318db9d350f1096f3b6c/parakeet-unified-en-0.6b-Q8_0.gguf",
};

const KOKORO_URL = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231";
const kokoroVoice = (id, sha256) => ({ filename: `${id}.bin`, size: 522240, sha256, url: `${KOKORO_URL}/voices/${id}.bin` });
const KOKORO_VOICES = [
  kokoroVoice("af_heart", "d583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b"),
  kokoroVoice("af_bella", "f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b"),
  kokoroVoice("am_michael", "1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1"),
  kokoroVoice("bf_emma", "669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73"),
];
// The same voices from two versions of the model: the full one, and one with
// rounded numbers that starts about a quarter sooner. They share a folder.
const kokoro = (quality, filename, size, sha256) => ({
  name: `Kokoro 82M, ${quality}`,
  quality,
  folder: "kokoro-82m-v1.0",
  files: [{ filename, size, sha256, url: `${KOKORO_URL}/onnx/${filename}` }, ...KOKORO_VOICES],
});
const VOICE_MODELS = {
  full: kokoro("full", "model.onnx", 325532232, "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb"),
  light: kokoro("light", "model_quantized.onnx", 92361116, "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478"),
};

const hasFile = (dir, { filename, size }) => {
  try {
    return fs.statSync(path.join(dir, filename)).size === size;
  } catch {
    return false;
  }
};

// `model` is one file, or { files } that belong together in one folder.
class SpeechModel {
  constructor({ model = SPEECH_MODEL, dir = null, sharedDirs = null, fetchImpl = null } = {}) {
    this.model = model;
    this.files = model.files || [model];
    this.size = this.files.reduce((sum, file) => sum + file.size, 0);
    this.dir = dir || path.join(platform.getAppDataDir(), "speech", model.folder || "");
    // T3 Code keeps the same file; reading it there saves a 700 MB download.
    this.sharedDirs = sharedDirs || [path.join(os.homedir(), ".t3", "userdata", "speech", "models")];
    this.fetch = fetchImpl || ((...args) => fetch(...args));
    this.received = 0;
    this.error = "";
    this.controller = null;
  }

  // Path of the complete model (its first file), or "".
  find() {
    const dir = [this.dir, ...this.sharedDirs].find((folder) => this.files.every((file) => hasFile(folder, file)));
    return dir ? path.join(dir, this.files[0].filename) : "";
  }

  status() {
    const file = this.find();
    const state = file ? "ready" : this.controller ? "downloading" : this.error ? "error" : "missing";
    return {
      state,
      name: this.model.name,
      sizeBytes: this.size,
      receivedBytes: state === "downloading" ? this.received : 0,
      shared: Boolean(file) && path.dirname(file) !== this.dir,
      error: state === "error" ? this.error : "",
    };
  }

  // Starts a download unless the model is ready or already downloading.
  // Resolves when it ends; failures land in status().
  async download() {
    if (this.controller || this.find()) return;
    const controller = new AbortController();
    this.controller = controller;
    this.error = "";
    this.received = 0;
    try {
      await fs.promises.mkdir(this.dir, { recursive: true });
      for (const file of this.files) {
        if (hasFile(this.dir, file)) this.received += file.size;
        else await this._fetchFile(file, controller.signal);
      }
    } catch (error) {
      this.error = controller.signal.aborted ? "" : `Could not download ${this.model.name}: ${error.message}`;
    } finally {
      this.controller = null;
    }
  }

  // Written under another name until its checksum matches.
  async _fetchFile(file, signal) {
    const target = path.join(this.dir, file.filename);
    // Two models can fetch the same voice at once.
    const partial = `${target}${this.model.quality ? `.${this.model.quality}` : ""}.part`;
    let handle = null;
    let size = 0;
    try {
      const response = await this.fetch(file.url, { signal });
      if (!response.ok || !response.body) throw new Error(`The download server answered ${response.status}.`);
      handle = await fs.promises.open(partial, "w");
      const hash = crypto.createHash("sha256");
      for await (const chunk of response.body) {
        hash.update(chunk);
        await handle.writeFile(chunk);
        size += chunk.length;
        this.received += chunk.length;
        if (size > file.size) throw new Error("The downloaded file is larger than expected.");
      }
      await handle.close();
      handle = null;
      if (hash.digest("hex") !== file.sha256) throw new Error("The downloaded file failed its checksum.");
      await fs.promises.rename(partial, target);
    } catch (error) {
      await handle?.close().catch(() => {});
      await fs.promises.rm(partial, { force: true }).catch(() => {});
      throw error;
    }
  }

  cancel() {
    this.controller?.abort();
  }
}

module.exports = { SPEECH_MODEL, VOICE_MODELS, SpeechModel };
