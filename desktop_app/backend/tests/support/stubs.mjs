// Stand-ins for the parts of a voice hook that need a page or a microphone.
// Shared, because Vite and Node each load their own copy of this file.
export const made = (globalThis.madeStubs ??= {});

export const IDLE_VOICE_STATE = { phase: "off" };
export const IDLE_DICTATION = { phase: "off" };
export const spokenInsert = (_before, _after, text) => text;
export const createSpeaker = () => ({});
export const naturalVoice = () => null;
export const openMicrophone = async () => ({ close() {} });

class Made {
  constructor(options) {
    Object.assign(this, options, { state: { phase: "off" }, stops: 0 });
    made[this.constructor.name] = this;
  }
}
export class VoiceCall extends Made {
  end() {}
  chatOpened() {}
}
export class Dictation extends Made {
  start() {}
  cancel() {}
  async stop() { this.stops += 1; return false; }
}
