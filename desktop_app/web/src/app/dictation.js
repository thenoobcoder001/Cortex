// Dictation: speech becomes text in the message box and nothing is sent. No
// React and no browser APIs in here (they are passed in), so it can be tested.

import { FRAME_SIZE, SAMPLE_RATE, SpeechDetector, encodePcm16, frameLevel } from "./voiceAudio.js";

// Don't leave a forgotten microphone on.
const QUIET_LIMIT_MS = 60_000;
const FRAME_MS = (FRAME_SIZE / SAMPLE_RATE) * 1000;
// Live words: how much new audio before looking again, and how far back.
const LIVE_EVERY_FRAMES = 13;
const LIVE_WINDOW_FRAMES = 125;

// phase: "off" | "starting" | "on" | "finishing"
export const IDLE_DICTATION = { phase: "off", hearing: false, live: "", error: "" };

// Puts `text` where the selection is, with a space on either side if needed.
export function spokenInsert(before, after, text) {
  const lead = before && !/[\s([{"'`/]$/.test(before) ? " " : "";
  const trail = after && !/^[\s.,;:!?)\]}"'`]/.test(after) ? " " : "";
  // The sentence already has its ending.
  const said = /^[.,;:!?]/.test(after) ? text.replace(/\.$/, "") : text;
  return `${lead}${said}${trail}`;
}

export class Dictation {
  // api: { prepare(), transcribe(base64), partial(base64) -> { text } }
  // openMic(onFrame): Promise<{ close() }>
  // onText(text): one finished sentence or phrase, in the order it was said
  constructor({ api, openMic, onText, onChange, onLevel = () => {} }) {
    Object.assign(this, { api, openMic, onText, onChange, onLevel });
    this.state = IDLE_DICTATION;
    this.detector = new SpeechDetector();
    this.session = 0; // bumped on start and end: late callbacks check it
    this._forget();
  }

  _forget() {
    this.mic?.close();
    this.mic = null;
    this.detector.reset();
    this.queue = Promise.resolve();
    this.finishing = null;
    this.utterance = null;
    this.quietMs = 0;
  }

  _set(patch) {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  async start() {
    if (this.state.phase !== "off") return;
    const session = ++this.session;
    this._forget();
    this._set({ ...IDLE_DICTATION, phase: "starting" });
    const fail = (error) => {
      if (session !== this.session) return;
      this.cancel();
      this._set({ error: String(error?.message || error) });
    };
    // The model may take a moment to load. What is said meanwhile waits for it.
    Promise.resolve(this.api.prepare()).catch(fail);
    try {
      const mic = await this.openMic((frame) => { if (session === this.session) this._frame(frame); });
      if (session !== this.session) {
        mic.close();
        return;
      }
      this.mic = mic;
      this._set({ phase: "on" });
    } catch (error) {
      fail(error);
    }
  }

  _frame(frame) {
    if (this.state.phase !== "on") return;
    this.onLevel(frameLevel(frame));
    const event = this.detector.push(frame);
    if (event?.type === "start") {
      this.utterance = { liveAt: 0, looking: false };
      this._set({ hearing: true, live: "", error: "" });
    }
    if (event?.type === "end") {
      this.utterance = null;
      this._set({ hearing: false });
      this._write(event.frames);
    }
    if (this.utterance) {
      this.quietMs = 0;
      void this._lookAtLiveWords(this.utterance);
      return;
    }
    this.quietMs += FRAME_MS;
    if (this.quietMs >= QUIET_LIMIT_MS) {
      this.cancel();
      this._set({ error: "Dictation turned off after a minute of silence." });
    }
  }

  async _lookAtLiveWords(utterance) {
    const { frames } = this.detector;
    if (!frames || utterance.looking || frames.length - utterance.liveAt < LIVE_EVERY_FRAMES) return;
    utterance.looking = true;
    utterance.liveAt = frames.length;
    try {
      const { text } = await this.api.partial(encodePcm16(frames.slice(-LIVE_WINDOW_FRAMES)));
      if (this.utterance === utterance && text) {
        this._set({ live: frames.length > LIVE_WINDOW_FRAMES ? `... ${text}` : text });
      }
    } catch { /* the finished sentence is transcribed again anyway */ } finally {
      utterance.looking = false;
    }
  }

  // One at a time, so sentences land in the order they were said.
  _write(frames) {
    const { session } = this;
    const audio = encodePcm16(frames);
    this.queue = this.queue.then(async () => {
      if (session !== this.session) return;
      try {
        const { text } = await this.api.transcribe(audio);
        if (session !== this.session) return;
        if (!this.utterance) this._set({ live: "" });
        if (text) {
          this.written = true;
          this.onText(text);
        }
      } catch (error) {
        if (session === this.session) this._set({ error: `Some words were missed: ${error?.message || error}` });
      }
    });
  }

  // Turns the microphone off and waits for the last words. Resolves to true if
  // any arrived (or were lost) after the call: the message needs another look.
  stop() {
    if (this.state.phase === "off") return Promise.resolve(false);
    if (this.state.phase === "starting") {
      this.cancel();
      return Promise.resolve(false);
    }
    if (this.finishing) return this.finishing;
    const { session } = this;
    const { frames } = this.detector;
    this.mic?.close();
    this.mic = null;
    this.utterance = null;
    this.written = false;
    this._set({ phase: "finishing", hearing: false, error: "" });
    if (frames) this._write(frames);
    this.finishing = this.queue.then(() => {
      if (session !== this.session) return true;
      const { written } = this;
      const { error } = this.state;
      this.cancel();
      if (error) this._set({ error });
      return written || Boolean(error);
    });
    return this.finishing;
  }

  // Off at once; words not written yet are dropped.
  cancel() {
    this.session += 1;
    this._forget();
    this._set(IDLE_DICTATION);
  }
}
