// Finding speech in microphone audio. Plain JS so the backend test runner can
// import it.

export const SAMPLE_RATE = 16000;
export const FRAME_SIZE = 1024; // 64 ms

const FRAME_MS = (FRAME_SIZE / SAMPLE_RATE) * 1000;
const PRE_ROLL_FRAMES = 6; // keeps the first syllable
const START_FRAMES = 3; // shorter than this is a click or a key press
const END_SILENCE_MS = 1100; // a thinking pause is shorter than this
const MAX_SPEECH_MS = 90_000;
const MIN_THRESHOLD = 0.01;

export function frameLevel(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
  return Math.sqrt(sum / (frame.length || 1));
}

// Feed it frames; push() returns null, { type: "start" } or
// { type: "end", frames }. The threshold follows the room's own noise.
export class SpeechDetector {
  constructor() {
    this.noise = 0.004;
    this.reset();
  }

  reset() {
    this.recent = [];
    this.frames = null;
    this.loud = 0;
    this.silentMs = 0;
  }

  // Treats the last few frames as the start of something new.
  restart() {
    this.frames = [...this.recent, ...(this.frames || [])].slice(-(PRE_ROLL_FRAMES + START_FRAMES));
    this.recent = [];
    this.silentMs = 0;
  }

  push(frame) {
    const level = frameLevel(frame);
    const loud = level > Math.max(MIN_THRESHOLD, this.noise * 3);
    if (!loud) this.noise = this.noise * 0.95 + level * 0.05;

    if (!this.frames) {
      this.recent.push(frame);
      this.loud = loud ? this.loud + 1 : 0;
      if (this.loud < START_FRAMES) {
        if (this.recent.length > PRE_ROLL_FRAMES) this.recent.shift();
        return null;
      }
      this.frames = this.recent;
      this.recent = [];
      this.silentMs = 0;
      return { type: "start" };
    }

    this.frames.push(frame);
    this.silentMs = loud ? 0 : this.silentMs + FRAME_MS;
    if (this.silentMs < END_SILENCE_MS && this.frames.length * FRAME_MS < MAX_SPEECH_MS) return null;
    const { frames } = this;
    this.reset();
    return { type: "end", frames };
  }
}

// Tells the user's voice from Cortex's own while Cortex talks. The app knows
// how loud it is playing, so it learns how much of that the microphone picks
// up; anything clearly louder is someone else.
const LEARN_FRAMES = 8;
const ECHO_FRAMES = 6; // how long a sound takes to leave the room
export class TalkOver {
  constructor() {
    this.pickup = 0; // microphone level / playing level
    this.learned = 0;
    this.reset();
  }

  reset() {
    this.played = [];
    this.count = 0;
  }

  // Is this frame someone else? `started` once it has lasted a moment.
  push(mic, playing) {
    this.played.push(playing);
    if (this.played.length > ECHO_FRAMES) this.played.shift();
    const loudest = Math.max(...this.played);
    const other = this.learned >= LEARN_FRAMES && mic > Math.max(MIN_THRESHOLD * 1.2, loudest * this.pickup * 1.5);
    if (!other && loudest > 0.01) {
      const ratio = mic / loudest;
      this.pickup = ratio > this.pickup ? this.pickup + (ratio - this.pickup) * 0.5 : this.pickup * 0.99 + ratio * 0.01;
      this.learned += 1;
    }
    this.count = other ? this.count + 1 : Math.max(0, this.count - 1);
    return { other, started: this.count >= START_FRAMES };
  }

  // It was only an echo after all: be less sensitive.
  wrong() {
    this.pickup *= 1.4;
    this.count = 0;
  }
}

// Float frames -> base64 of 16-bit little-endian PCM, as the backend expects.
export function encodePcm16(frames) {
  const total = frames.reduce((sum, frame) => sum + frame.length, 0);
  const view = new DataView(new ArrayBuffer(total * 2));
  let offset = 0;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, frame[i]));
      view.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true);
      offset += 2;
    }
  }
  const bytes = new Uint8Array(view.buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
