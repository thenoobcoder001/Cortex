"use strict";

const { SpeechEngine } = require("./speechEngine");
const { SpeechModel, VOICE_MODELS } = require("./speechModel");

const VOICES = ["af_heart", "af_bella", "am_michael", "bf_emma"];
const VOICE_SAMPLE_RATE = 24000;
const MAX_CHARS = 600;

// Speaks with Kokoro. Same life cycle as the engine that listens: a child
// process that starts on first use and goes away when idle.
class VoiceEngine extends SpeechEngine {
  constructor({ quality = "full", ...options } = {}) {
    super({
      model: new SpeechModel({ model: VOICE_MODELS[quality], sharedDirs: [] }),
      workerFile: "voiceWorker.js",
      missing: "The natural voice is not downloaded yet.",
      ...options,
    });
  }

  // One sentence or so -> 16-bit mono PCM at VOICE_SAMPLE_RATE.
  async say(text, { voice = VOICES[0], speed = 1 } = {}) {
    const said = String(text || "").trim();
    if (!said) throw new Error("There is nothing to say.");
    if (said.length > MAX_CHARS) throw new Error("That is too long to say at once.");
    await this.prepare();
    const reply = await this._send({
      type: "speak",
      text: said,
      voice: VOICES.includes(voice) ? voice : VOICES[0],
      speed: Math.min(2, Math.max(0.5, Number(speed) || 1)),
    });
    this._touch();
    return Buffer.from(reply.pcm || []);
  }
}

// The full and the light voice, each with a process of its own: a sentence that
// is being made isn't lost when the person switches. The one no longer used
// goes away when idle.
class Voices {
  constructor({ full = new VoiceEngine({ quality: "full" }), light = new VoiceEngine({ quality: "light" }) } = {}) {
    this.engines = { full, light };
  }

  chosen(quality) {
    return this.engines[quality === "light" ? "light" : "full"];
  }

  // The chosen one, or the other when only that is downloaded.
  engine(quality) {
    const chosen = this.chosen(quality);
    if (chosen.model.find()) return chosen;
    return Object.values(this.engines).find((engine) => engine.model.find()) || chosen;
  }

  status() {
    return { full: this.engines.full.status(), light: this.engines.light.status() };
  }

  stop(reason) {
    for (const engine of Object.values(this.engines)) engine.stop(reason);
  }
}

module.exports = { VOICES, VOICE_SAMPLE_RATE, VoiceEngine, Voices };
