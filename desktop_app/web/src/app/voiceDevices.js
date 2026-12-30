// Microphone and speech output for voice calls (browser APIs).

import { FRAME_SIZE, SAMPLE_RATE, frameLevel } from "./voiceAudio.js";
import { speechPieces } from "./voicePhrases.js";

function microphoneError(error) {
  if (error?.name === "NotAllowedError") {
    return new Error("Cortex can't use the microphone. In Windows Settings, open Privacy & security, then Microphone, and let desktop apps use it.");
  }
  if (error?.name === "NotFoundError") return new Error("No microphone was found. Plug one in and try again.");
  if (error?.name === "NotReadableError") return new Error("Another app is using the microphone.");
  return error;
}

// The microphones to choose from, without Windows' own two "default" entries.
export async function listMicrophones() {
  const devices = await navigator.mediaDevices?.enumerateDevices?.() || [];
  return devices.filter((device) => device.kind === "audioinput" && device.label && !["default", "communications"].includes(device.deviceId));
}

// `deviceId`: the chosen microphone. "ideal", so that when it is unplugged the
// default one is used.
export async function openMicrophone(onFrame, deviceId = "") {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(deviceId ? { deviceId: { ideal: deviceId } } : {}) },
    });
  } catch (error) {
    throw microphoneError(error);
  }
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  // An AudioWorklet module can't be loaded from file://, where the packaged
  // app runs, so this uses the older node. It only copies samples.
  const tap = context.createScriptProcessor(FRAME_SIZE, 1, 1);
  tap.onaudioprocess = (event) => onFrame(new Float32Array(event.inputBuffer.getChannelData(0)));
  source.connect(tap);
  tap.connect(context.destination); // outputs silence; without it nothing runs
  await context.resume();
  return {
    close() {
      tap.onaudioprocess = null;
      source.disconnect();
      tap.disconnect();
      stream.getTracks().forEach((track) => track.stop());
      void context.close();
    },
  };
}

export function listVoices() {
  return window.speechSynthesis?.getVoices().filter((voice) => voice.localService) || [];
}

// A short, soft tone: rising for "your turn", level for "heard you", high for
// "sent".
let toneContext = null;
function playCue(name) {
  try {
    toneContext ||= new AudioContext();
    const start = toneContext.currentTime;
    const tone = toneContext.createOscillator();
    const volume = toneContext.createGain();
    tone.frequency.setValueAtTime(name === "sent" ? 880 : 520, start);
    if (name === "listening") tone.frequency.linearRampToValueAtTime(780, start + 0.1);
    volume.gain.setValueAtTime(0.0001, start);
    volume.gain.linearRampToValueAtTime(0.05, start + 0.02);
    volume.gain.linearRampToValueAtTime(0.0001, start + 0.12);
    tone.connect(volume).connect(toneContext.destination);
    tone.start(start);
    tone.stop(start + 0.13);
  } catch { /* a missing tone changes nothing */ }
}

// Kokoro's voices, chosen as "kokoro:<id>". The first is the default.
export const NATURAL_VOICES = [
  ["kokoro:af_heart", "Heart (American, female)"],
  ["kokoro:af_bella", "Bella (American, female)"],
  ["kokoro:am_michael", "Michael (American, male)"],
  ["kokoro:bf_emma", "Emma (British, female)"],
];
export const naturalVoice = (name) => (!name ? NATURAL_VOICES[0][0] : name.startsWith("kokoro:") ? name : "").slice("kokoro:".length);

// While the user talks over it. Quiet rather than silent: if it was only a
// cough, nothing was missed.
const DUCKED_VOLUME = 0.12;
const LEVEL_WINDOW = 1536; // 64 ms at 24 kHz

let voiceContext = null;
let voiceVolume = null;
function duckVoice(quiet) {
  voiceVolume?.gain.setTargetAtTime(quiet ? DUCKED_VOLUME : 1, voiceContext.currentTime, quiet ? 0.02 : 0.15);
}
// Plays 16-bit PCM; returns { ended, stop, level }.
function playPcm({ audio, sampleRate }) {
  const bytes = Uint8Array.from(atob(audio), (char) => char.charCodeAt(0));
  const samples = new Int16Array(bytes.buffer, 0, bytes.length >> 1);
  if (!samples.length) return { ended: Promise.resolve(), stop() {}, level: () => 0 };
  if (!voiceContext) {
    voiceContext = new AudioContext();
    voiceVolume = voiceContext.createGain();
    voiceVolume.connect(voiceContext.destination);
  }
  void voiceContext.resume();
  const buffer = voiceContext.createBuffer(1, samples.length, sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i += 1) channel[i] = samples[i] / 32768;
  const source = voiceContext.createBufferSource();
  source.buffer = buffer;
  source.connect(voiceVolume);
  const ended = new Promise((resolve) => { source.onended = resolve; });
  const startedAt = voiceContext.currentTime;
  source.start();
  const level = () => {
    const end = Math.round((voiceContext.currentTime - startedAt) * sampleRate);
    return frameLevel(channel.subarray(Math.max(0, end - LEVEL_WINDOW), Math.max(0, end))) * voiceVolume.gain.value;
  };
  return { ended, stop: () => source.stop(), level };
}

function speakWithWindows(text, { voiceName, voiceRate }) {
  if (!window.speechSynthesis || !text) return { ended: Promise.resolve(), stop() {} };
  const ended = new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text);
    const voices = listVoices();
    utterance.voice = voices.find((voice) => voice.name === voiceName)
      || voices.find((voice) => voice.lang.startsWith("en")) || null;
    utterance.rate = Number(voiceRate) || 1;
    // Some voices never report the end; don't leave the call stuck.
    const timer = setTimeout(resolve, 5000 + text.length * 150);
    utterance.onend = () => { clearTimeout(timer); resolve(); };
    utterance.onerror = utterance.onend;
    window.speechSynthesis.speak(utterance);
  });
  return { ended, stop: () => window.speechSynthesis.cancel() };
}

// speak() resolves when the speech ends, fails or is stopped.
// say({ text, voice, speed }) -> { audio, sampleRate } makes natural speech.
export function createSpeaker(settings, say) {
  let current = null;
  const stop = () => {
    const run = current;
    current = null;
    run?.playing?.stop();
    run?.finish();
  };
  const run = async (self, text) => {
    const { voiceName, voiceRate, voiceQuality } = settings();
    const play = async (playing) => {
      self.playing = playing;
      await playing.ended;
    };
    const voice = naturalVoice(voiceName);
    const pieces = voice ? speechPieces(text) : [text];
    const make = (piece) => {
      const made = piece ? say({ text: piece, voice, speed: Number(voiceRate) || 1, quality: voiceQuality }) : null;
      made?.catch(() => {}); // reported when it is its turn
      return made;
    };
    let made = voice ? make(pieces[0]) : null;
    for (let i = 0; i < pieces.length && current === self; i += 1) {
      let audio = null;
      try {
        audio = await made;
      } catch { /* not downloaded, or it failed: use a Windows voice */ }
      if (current !== self) return;
      if (!audio) {
        self.windows = true;
        await play(speakWithWindows(pieces.slice(i).join(" "), { voiceName, voiceRate }));
        return;
      }
      // The next sentence is made while this one plays.
      made = make(pieces[i + 1]);
      await play(playPcm(audio));
    }
  };
  return {
    stop,
    cue: playCue,
    duck: duckVoice,
    // null: a Windows voice, which can't be measured or turned down.
    level: () => (naturalVoice(settings().voiceName) && !current?.windows ? current?.playing?.level?.() ?? 0 : null),
    speak(text) {
      stop();
      if (!text) return Promise.resolve();
      return new Promise((resolve) => {
        const self = { playing: null, finish: resolve };
        current = self;
        duckVoice(false);
        run(self, text).catch(() => {}).finally(() => {
          if (current === self) current = null;
          resolve();
        });
      });
    },
  };
}
