// The voice call loop: listen, transcribe, send, work, speak the answer, and
// keep listening throughout. No React and no browser APIs in here (they are
// passed in), so the whole loop runs in the test runner.
//
// Three rules keep this safe:
// - Nothing said aloud can approve anything: a "yes" while an approval waits
//   gets "that needs your click", and other words only reach the chat.
// - Every message is shown before it is sent, and can be stopped. That goes
//   for one said while the agent works too, which then joins the work under way.
// - What the microphone hears while Cortex talks is compared with what Cortex
//   is saying, so it can't hold a conversation with itself. When the user
//   talks over it, it goes quiet at once, so that their words are clear.

import { SpeechDetector, TalkOver, encodePcm16, frameLevel } from "./voiceAudio.js";
import { parseAppCommand, pickOptions } from "./voiceCommands.js";
import { parseNoteCommand } from "./voiceNotes.js";
import {
  approvalPhrase, asksForMore, isAnswerPhrase, isCancelPhrase, isEndPhrase, isReadAllPhrase, isRepeatPhrase, isStatusPhrase, isStopPhrase,
  newWords, stepPhrase, stopOverEcho, withoutEcho,
} from "./voicePhrases.js";

// The same in every mode: talking again stops the countdown, and Stop the work.
export const SEND_DELAY_MS = 2000;
const UPDATE_EVERY_MS = 20_000;
// An agent can take many seconds to start; that long a silence sounds broken.
const FIRST_UPDATE_MS = 5000;
const ECHO_GUARD_MS = 300;
const WAIT_FOR_USER_MS = 10_000;
// Live words: how much new audio before looking again, and how far back.
const LIVE_EVERY_FRAMES = 13;
const LIVE_EVERY_FRAMES_SPEAKING = 8;
const LIVE_WINDOW_FRAMES = 125;
// While Cortex talks, only the last moments can be an interruption.
const INTERRUPT_WINDOW_FRAMES = 40;
// Talking over Cortex: this much of the user's voice is not an echo, and this
// much silence means they were not talking to it.
const CLEAR_VOICE_FRAMES = 8;
const NO_VOICE_FRAMES = 22; // longer than the pause that ends a sentence

const SLOW_COMMAND_MS = 1500;
const MIC_PHASES = new Set(["listening", "hearing", "transcribing", "review", "working", "approval", "speaking"]);
// The agent has the turn: it is working, or waiting for a click.
const atWork = (phase) => phase === "working" || phase === "approval";
const RECHECK_MS = 500;
const WATCH_EVERY_MS = 1000;
const CHECK_FIRST = "Check the message, then send it.";
const SWITCHED = "You switched chats, so check where this goes.";
const ELSEWHERE = "That was in another chat.";
const OWN_VOICE = "That may have been my own voice, so check it first.";

export const IDLE_VOICE_STATE = {
  phase: "off", hearing: false, live: "", transcript: "", next: "", nextHold: "", nextAt: 0, nextSending: false, hold: "", sendAt: 0,
  speaking: "", reading: false, steps: 0, step: "", error: "",
};

export class VoiceCall {
  // api: { prepare(), transcribe(base64, repoRoot), partial(base64, repoRoot), spoken(text, mode) }
  // send(text, { onEvent }): starts a turn and forwards its stream events
  // addToWork(text, chatId): gives it to the agent at work -> false if it can't take it
  // stopAgent(chatId)
  // speaker: { speak(text): Promise, stop(), cue(name),
  //            level(): how loud it is playing, or null if unknown, duck(quiet) }
  // runCommand(command): does it in the app -> { say, asking?, after? } or null
  // openMic(onFrame): Promise<{ close() }>
  // context(): { chatId, repoRoot, isBusy(chatId), isWaiting(chatId): an approval waits there,
  //              visible, autoSend, caution, replies, interrupt, updates }
  constructor({ api, send, addToWork = async () => false, stopAgent, speaker, openMic, context, onChange, onLevel = () => {}, runCommand = async () => null }) {
    Object.assign(this, { api, send, addToWork, stopAgent, speaker, openMic, context, onChange, onLevel, runCommand });
    this.state = IDLE_VOICE_STATE;
    this.detector = new SpeechDetector();
    this.talkOver = new TalkOver();
    this.mic = null;
    this.session = 0; // bumped on start and end: late callbacks check it
    this.sendTimer = null;
    this.nextTimer = null;
    this.updateTimer = null;
    this.firstUpdate = null;
    this.watchTimer = null;
    this._forget();
  }

  _forget() {
    clearInterval(this.watchTimer);
    clearTimeout(this.firstUpdate);
    this.turn = null;
    this.targetChatId = "";
    this.utterance = null; // what the user is saying right now
    this.deciding = 0; // finished utterances still being worked out
    this.quietWaiters = [];
    // { text, playing, cut, done }: what Cortex is saying, in any phase, until
    // the room is quiet again. Every rule about its own voice asks this.
    this.speech = null;
    this.floor = null; // the one after which the call listens again
    clearTimeout(this.nextTimer);
    this.next = null; // { text, hold, chatId, sending, later } said while the agent worked
    this.lastReply = "";
    this.lastSpoken = "";
    this.replyFrom = ""; // the chat lastReply is from
    this.spokenFrom = ""; // and lastSpoken, if it was an answer
    this.asking = null; // { name, options, rest }: Cortex asked "which one?"
    this._unduck();
  }

  get active() {
    return this.state.phase !== "off";
  }

  get saying() {
    return this.speech?.text || "";
  }

  // state.speaking: the words being heard now; `reading`: they are the start of
  // an answer that is still being written.
  _set(patch) {
    this.state = { ...this.state, ...patch, speaking: this.speech?.playing ? this.speech.text : "", reading: this._reading() };
    this.onChange(this.state);
  }

  async start() {
    if (this.active) return;
    const session = ++this.session;
    this._forget();
    this._set({ ...IDLE_VOICE_STATE, phase: "starting" });
    let mic = null;
    try {
      await this.api.prepare();
      if (session !== this.session) return;
      mic = await this.openMic((frame) => { if (session === this.session) this._frame(frame); });
      if (session !== this.session) {
        mic.close();
        return;
      }
      this.mic = mic;
      if (this._busy()) this._joinWork();
      else this._listen();
    } catch (error) {
      if (session !== this.session) return;
      this.end();
      this._set({ error: String(error?.message || error) });
    }
  }

  // Hangs up. An agent that is still working carries on in the chat.
  end() {
    this.session += 1;
    clearTimeout(this.sendTimer);
    clearInterval(this.updateTimer);
    this.speaker.stop();
    this.mic?.close();
    this.mic = null;
    this.detector.reset();
    this._forget();
    this._set(IDLE_VOICE_STATE);
  }

  // The chat that words said now are for. A new chat has no id yet, so another
  // project's new chat has to look different.
  _here() {
    const { chatId, repoRoot } = this.context();
    return chatId || `new:${repoRoot || ""}`;
  }

  // Another chat was opened: an answer from the one before isn't read on in it.
  // Back there, it is said again in full.
  chatOpened() {
    const { speech, turn } = this;
    if (!speech?.playing || !this._elsewhere(speech.from)) return;
    if (speech === turn?.opening) speech.cut = true;
    this._hush();
  }

  _elsewhere(from) {
    return Boolean(from) && this.context().chatId !== from;
  }

  // The open chat's agent is at work, whoever started it.
  _busy() {
    const { chatId, isBusy } = this.context();
    return Boolean(chatId && isBusy?.(chatId));
  }

  // Takes part in work this call didn't start: a typed message, or one from a
  // call that ended. Its events come through follow() when this window has them.
  _joinWork() {
    const { chatId, isWaiting } = this.context();
    const turn = { chatId, done: false, step: null, joined: true };
    this.turn = turn;
    clearTimeout(this.sendTimer);
    this._set({ ...IDLE_VOICE_STATE, phase: isWaiting?.(chatId) ? "approval" : "working", next: this.next?.text || "" });
    this._startUpdates(turn);
    let quiet = 0;
    clearInterval(this.watchTimer);
    this.watchTimer = setInterval(() => {
      if (this.turn !== turn || turn.done) return clearInterval(this.watchTimer);
      const context = this.context();
      if (context.isBusy(chatId)) {
        quiet = 0;
        const phase = context.isWaiting?.(chatId) ? "approval" : "working";
        if (atWork(this.state.phase) && this.state.phase !== phase) this._set({ phase });
        return undefined;
      }
      // It ended, and nothing here was told how.
      quiet += 1;
      if (quiet < 2) return undefined;
      turn.done = true;
      if (this.next) return this._idle();
      return void this._say("It's finished. The reply is on screen.");
    }, WATCH_EVERY_MS);
  }

  // Every event of the turns this window runs; the call's own come to send().
  follow(event) {
    const { turn } = this;
    if (turn?.joined && event.chatId === turn.chatId) this._turnEvent(turn, event);
  }

  // ---- Hearing ----------------------------------------------------------

  _listen() {
    clearInterval(this.updateTimer);
    clearTimeout(this.sendTimer);
    const fresh = { ...IDLE_VOICE_STATE, next: this.next?.text || "" };
    if (this.utterance) {
      // They started talking before we got here: don't lose it.
      this.targetChatId = this._here();
      this._set({ ...fresh, phase: "hearing", live: this.state.live });
      return;
    }
    this.detector.reset();
    this._set({ ...fresh, phase: "listening" });
    if (this.context().visible) this.speaker.cue?.("listening");
  }

  // Nothing left to do: take what was said during the work, or listen.
  _idle() {
    clearTimeout(this.nextTimer);
    this.saidHeld = "";
    if (!this.next || this.next.sending || this.utterance) return this._listen();
    const { text, hold, chatId } = this.next;
    this.next = null;
    clearInterval(this.updateTimer);
    this.detector.reset();
    this.targetChatId = chatId;
    this._set({ ...IDLE_VOICE_STATE, phase: "review", transcript: text });
    return this._review(hold);
  }

  _frame(frame) {
    const { phase } = this.state;
    const context = this.context();
    if (!MIC_PHASES.has(phase) || !context.visible || (this.speech && !context.interrupt)) {
      if (this.utterance || this.detector.frames) this._dropUtterance();
      if (this.ducked) this._unduck();
      return;
    }
    this.onLevel(frameLevel(frame));
    const event = this.detector.push(frame);
    this._watchForTalkOver(frameLevel(frame));
    if (event?.type === "start" && !this.utterance) {
      this.utterance = { chat: this._here(), echo: "", liveAt: 0, looking: false, voice: 0, over: 0, alone: 0 };
      if (phase === "listening" || phase === "review") {
        if (!this.state.transcript) this.targetChatId = this._here();
        // Talking again during the countdown adds to the message.
        clearTimeout(this.sendTimer);
        this._set({ phase: "hearing", sendAt: 0, live: "", error: "" });
      } else {
        this._set({ hearing: atWork(phase), live: "" });
      }
    }
    const { utterance } = this;
    if (!utterance) return;
    if (this.saying && !utterance.echo.includes(this.saying)) utterance.echo += ` ${this.saying}`;
    if (event?.type !== "end" && !this.detector.silentMs) utterance[this.speech ? "over" : "alone"] += 1;
    if (event?.type === "end") {
      this.utterance = null;
      void this._heard(event.frames, utterance);
    } else {
      void this._lookAtLiveWords(utterance);
    }
  }

  // Cortex is talking: is the user talking too? Then get out of the way.
  _watchForTalkOver(level) {
    const playing = this.saying ? this.speaker.level?.() ?? null : null;
    if (playing === null) return;
    const { other, started } = this.talkOver.push(level, playing);
    if (!this.ducked) {
      if (!started || !this.context().interrupt) return;
      this.ducked = { quiet: 0 };
      this.speaker.duck?.(true);
      // What came before was Cortex.
      this.detector.restart();
      this.utterance = { chat: this._here(), echo: "", liveAt: 0, looking: false, voice: 0, over: 0, alone: 0 };
      if (atWork(this.state.phase)) this._set({ hearing: true, live: "" });
      return;
    }
    if (other) {
      this.ducked.quiet = 0;
      if (this.utterance) this.utterance.voice += 1;
      return;
    }
    this.ducked.quiet += 1;
    if (this.ducked.quiet < NO_VOICE_FRAMES) return;
    if ((this.utterance?.voice || 0) < CLEAR_VOICE_FRAMES) this.talkOver.wrong();
    this._unduck();
  }

  _unduck() {
    if (this.ducked) this.speaker.duck?.(false);
    this.ducked = null;
    this.talkOver.reset();
  }

  // Words that are Cortex's own are taken out, unless it was the user for sure.
  _own(text, utterance) {
    if (utterance.echo && stopOverEcho(text, utterance.echo)) return "stop";
    return utterance.voice >= CLEAR_VOICE_FRAMES ? String(text || "").trim() : withoutEcho(text, utterance.echo);
  }

  // Could these words, misheard, be Cortex's own? Only if they came while it
  // spoke. Then it was the user for sure if the voice was clearly louder than
  // the echo and said other words, or went on after Cortex had gone quiet.
  _mayBeEcho(text, utterance) {
    if (!utterance.echo || utterance.alone > utterance.over) return false;
    return utterance.voice < CLEAR_VOICE_FRAMES || withoutEcho(text, utterance.echo) !== text;
  }

  _dropUtterance() {
    this.utterance = null;
    this.detector.reset();
    this._set({ hearing: false, live: "" });
    if (this.state.phase === "hearing") {
      if (this.state.transcript) this._review(this.state.hold || CHECK_FIRST);
      else this._idle();
    }
    this._releaseQuiet();
  }

  // Words on screen while the user talks; also how they interrupt an answer.
  async _lookAtLiveWords(utterance) {
    const { frames } = this.detector;
    const answering = () => this.state.phase === "speaking" || this._reading();
    const every = answering() ? LIVE_EVERY_FRAMES_SPEAKING : LIVE_EVERY_FRAMES;
    if (!frames || utterance.looking || frames.length - utterance.liveAt < every) return;
    utterance.looking = true;
    utterance.liveAt = frames.length;
    const clear = utterance.voice >= CLEAR_VOICE_FRAMES;
    const window = answering() && !clear ? INTERRUPT_WINDOW_FRAMES : LIVE_WINDOW_FRAMES;
    const cut = frames.length > window;
    try {
      const { text } = await this.api.partial(encodePcm16(frames.slice(-window)), this.context().repoRoot);
      if (this.utterance !== utterance) return;
      const said = this._own(text, utterance);
      if (answering()) {
        // One stray word may be a misheard echo; a command is not.
        const meant = said && (isStopPhrase(said) || isCancelPhrase(said) 
          || (clear ? said.split(/\s+/) : newWords(said, utterance.echo)).length >= 2);
        if (!meant) return;
        this._interrupt();
        utterance.cutIn = true;
        utterance.last = said;
        // Before this it was mostly Cortex's own voice.
        if (this.detector.frames && !this.ducked && !clear) this.detector.frames = this.detector.frames.slice(-INTERRUPT_WINDOW_FRAMES);
        utterance.liveAt = 0;
        this._set({ live: said });
        return;
      }
      if (said) utterance.last = said;
      if (said) this._set({ live: cut ? `... ${said}` : said });
    } catch { /* the finished sentence is transcribed again anyway */ } finally {
      utterance.looking = false;
    }
  }

  _interrupt() {
    if (atWork(this.state.phase)) {
      // The agent has the turn, so the rest of the answer comes after this.
      this.turn.opening.cut = true;
      this._hush();
      return;
    }
    this.targetChatId = this._here();
    this._set({ phase: "hearing", transcript: "", hold: "" });
    this._hush();
  }

  async _heard(frames, utterance) {
    const { session } = this;
    if (this.state.phase === "hearing") this._set({ phase: "transcribing" });
    else this._set({ hearing: false });
    this.deciding += 1;
    try {
      const { text, hold } = await this.api.transcribe(encodePcm16(frames), this.context().repoRoot);
      if (session !== this.session) return;
      this._set({ live: "" });
      // In the whole recording a short "stop" can drown in Cortex's own words.
      const own = this._own(text, utterance) || (utterance.cutIn && isStopPhrase(utterance.last) ? "stop" : "");
      this._understand(own, hold || (this._mayBeEcho(own, utterance) ? OWN_VOICE : ""), utterance.cutIn, utterance.chat);
    } catch (error) {
      if (session !== this.session) return;
      this._set({ live: "", error: String(error?.message || error) });
      if (this.state.phase === "transcribing") {
        const { transcript, error: message } = this.state;
        if (transcript) this._review(CHECK_FIRST);
        else this._idle();
        this._set({ error: message });
      }
    } finally {
      if (session === this.session) {
        this.deciding -= 1;
        this._releaseQuiet();
      }
    }
  }

  // `cutIn`: Cortex went quiet for these words. `chat`: where they were said.
  _understand(text, hold, cutIn = false, chat = this._here()) {
    const { phase, transcript } = this.state;
    if (!MIC_PHASES.has(phase)) return;
    if (text && isEndPhrase(text)) return this.end();
    const command = text && !transcript ? this._command(text) : null;
    // "Use Haiku" was about the chat that was open then.
    if (command && chat !== this._here()) return void this._sayNow("You switched chats, so I didn't do that. Say it again if you want it here.");
    if (atWork(phase)) {
      if (command) return void this._run(command, () => this._whileWorking(text, hold));
      return text ? this._whileWorking(text, hold, cutIn) : undefined;
    }
    if (phase === "speaking") {
      if (!text) return;
      if (isStopPhrase(text) || isCancelPhrase(text)) {
        if (this.turn) this.turn.muted = true;
        return this._hush();
      }
      // A cough can sound like a word; one on its own is not worth stopping for.
      if (!/\s/.test(text.trim())) return;
      this._interrupt();
    }
    if (!text) return transcript ? this._review(this.state.hold) : this._idle();
    if (command) return void this._run(command, () => this._compose(text, hold));
    if (!transcript && this._busy() && (isStopPhrase(text) || isStatusPhrase(text))) {
      this._joinWork();
      return this._whileWorking(text, hold);
    }
    // "Stop" was meant for the voice, and that has stopped.
    if (cutIn && !transcript && (isStopPhrase(text) || isCancelPhrase(text))) {
      if (this.turn) this.turn.muted = true;
      return this._idle();
    }
    if (isCancelPhrase(text) || isStopPhrase(text)) {
      // Said aloud, as they may not be looking; what "repeat" repeats stays.
      const { lastSpoken, spokenFrom } = this;
      void this._say("Okay, dropped.");
      Object.assign(this, { lastSpoken, spokenFrom });
      return;
    }
    if (!transcript && isRepeatPhrase(text) && this.lastSpoken) return void this._sayAgain();
    if (!transcript && isReadAllPhrase(text) && this.lastReply) return void this._readAll();
    this._compose(text, hold);
  }

  // Something for Cortex itself, or the answer to its question.
  _command(text) {
    const { asking } = this;
    const chosen = asking && pickOptions(text, asking.options);
    if (chosen) return { type: "pick", chosen, rest: asking.rest };
    return isStopPhrase(text) || isStatusPhrase(text) ? null : parseNoteCommand(text) || parseAppCommand(text);
  }

  // Does it and says so. `otherwise` runs when it was a message after all.
  async _run(command, otherwise) {
    const { session } = this;
    let result = null;
    // Silence sounds like it wasn't heard.
    const slow = setTimeout(() => {
      if (session === this.session && !this.saying) void this._speak("One moment.");
    }, SLOW_COMMAND_MS);
    try {
      result = await this.runCommand(command);
    } catch (error) {
      result = { say: "That didn't work. The error is on screen.", error: String(error?.message || error) };
    } finally {
      clearTimeout(slow);
    }
    if (session !== this.session || !MIC_PHASES.has(this.state.phase)) return;
    if (!result) return otherwise();
    this.asking = result.asking || null;
    await this._sayNow(result.say);
    if (session !== this.session) return;
    if (result.error) this._set({ error: result.error });
    result.after?.();
  }

  _sayNow(text) {
    return atWork(this.state.phase) ? this._speak(text) : this._say(text);
  }

  _compose(text, hold) {
    this.asking = null;
    this.speaker.cue?.("heard");
    this._set({ transcript: `${this.state.transcript} ${text}`.trim() });
    const reason = this.state.hold || hold;
    if (this.utterance) this._set({ phase: "hearing", hold: reason });
    else this._review(reason);
  }

  _whileWorking(text, hold, cutIn = false) {
    const { turn } = this;
    const waiting = this.state.phase === "approval";
    if (waiting && isAnswerPhrase(text)) {
      void this._speak("That one needs your click on screen.");
    } else if (isStopPhrase(text)) {
      this.quiet();
      if (!turn.done) {
        // What waits to go to this agent has no agent to go to any more.
        clearTimeout(this.nextTimer);
        this._set({ nextHold: "", nextAt: 0 });
        void this._speak("Stopping.");
        this.stopAgent(turn.chatId);
      }
    } else if (isStatusPhrase(text)) {
      const { steps } = this.state;
      const progress = `${steps} ${steps === 1 ? "step" : "steps"} so far.`;
      void this._speak(turn.done ? "It just finished."
        : waiting ? "It's waiting for your click on screen."
          : steps ? `Still working. ${stepPhrase(turn.step)}. ${progress}` : "Still working. It's just getting started.");
    } else if (isCancelPhrase(text)) {
      if (this.next) {
        this.dropNext();
        void this._speak("Okay, I dropped that.");
      } else if (cutIn || this._reading()) this.quiet(); // "never mind": the voice only
    } else if (turn.opening && !turn.opening.past && isReadAllPhrase(text)) {
      turn.readAll = true; // this answer, as soon as it is all there
      this.speaker.cue?.("heard");
    } else if (this.lastReply && isReadAllPhrase(text)) {
      if (this._elsewhere(this.replyFrom)) return void this._speak(ELSEWHERE);
      const from = this.replyFrom;
      void this.api.spoken(this.lastReply, "full").then((full) => this._speak(this._elsewhere(from) ? ELSEWHERE : full.text, from), () => {});
    } else if (this.lastSpoken && isRepeatPhrase(text)) {
      if (this._elsewhere(this.spokenFrom)) void this._speak(ELSEWHERE);
      else if (turn.opening?.text === this.lastSpoken) this._read(turn, this.lastSpoken, turn.opening.past);
      else void this._speak(this.lastSpoken, this.spokenFrom);
    } else {
      this._addNext(text, hold);
      this._offerNext();
    }
  }

  _addNext(text, hold) {
    const before = this.next?.sending ? null : this.next;
    this.next = {
      text: `${before?.text || ""} ${text}`.trim(),
      hold: before?.hold || hold || "",
      chatId: before?.chatId ?? this.turn.chatId,
      later: Boolean(before?.later || this.turn.done),
    };
    this._set({ next: this.next.text });
  }

  // Shows what was said and counts down before the agent gets it. Whatever
  // needs a look first waits for a click; what it can't take now goes next.
  _offerNext() {
    clearTimeout(this.nextTimer);
    const { next } = this;
    const context = this.context();
    if (next.later) {
      this._set({ nextHold: "", nextAt: 0 });
      void this._speak("Got it. I'll do that next.");
      return;
    }
    const reason = next.hold
      || (next.chatId && context.chatId !== next.chatId ? SWITCHED : "")
      || context.caution
      || (context.autoSend ? "" : "Press Send when it looks right.");
    if (reason) {
      this._set({ nextHold: reason, nextAt: 0 });
      if (context.autoSend) this._sayHeld(reason);
      return;
    }
    this._set({ nextHold: "", nextAt: Date.now() + SEND_DELAY_MS });
    const send = () => {
      // Still talking: it may belong to this, or cancel it.
      if (this.utterance || this.deciding) this.nextTimer = setTimeout(send, RECHECK_MS);
      else if (!this.context().visible || (next.chatId && this.context().chatId !== next.chatId)) this._set({ nextHold: CHECK_FIRST, nextAt: 0 });
      else void this.sendNext();
    };
    this.nextTimer = setTimeout(send, SEND_DELAY_MS);
  }

  // The countdown ran out, or the user pressed Send.
  async sendNext() {
    const { next, session, turn } = this;
    if (!next || next.sending || !turn || turn.done || !atWork(this.state.phase)) return;
    clearTimeout(this.nextTimer);
    next.sending = true;
    turn.muted = false; // whatever they stopped before, this wants an answer
    this._set({ nextHold: "", nextAt: 0, nextSending: true });
    let taken = false;
    try {
      taken = Boolean(next.chatId) && await this.addToWork(next.text, next.chatId);
    } catch { /* it goes next instead */ }
    if (session !== this.session) return;
    this._set({ nextSending: false });
    const latest = this.next === next;
    if (taken) {
      turn.more ||= asksForMore(next.text);
      if (latest) this.dropNext();
      if (atWork(this.state.phase)) void this._speak(this.state.phase === "approval" ? "Sent. It's waiting for your click on screen first." : "Sent.");
      return;
    }
    // It goes next instead, before anything said meanwhile.
    const after = latest ? null : this.next;
    this.next = {
      ...next, sending: false, later: true,
      text: `${next.text} ${after?.text || ""}`.trim(),
      hold: next.hold || after?.hold || "",
    };
    this._set({ next: this.next.text });
    if (atWork(this.state.phase) && !turn.done) this._offerNext();
    else if (this.state.phase === "listening") this._idle();
  }

  dropNext() {
    clearTimeout(this.nextTimer);
    this.next = null;
    this._set({ next: "", nextHold: "", nextAt: 0 });
  }

  // Resolves once the user has finished what they are saying.
  _userQuiet() {
    if (!this.utterance && !this.deciding) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, WAIT_FOR_USER_MS);
      this.quietWaiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  _releaseQuiet() {
    if (this.utterance || this.deciding) return;
    this.quietWaiters.splice(0).forEach((release) => release());
  }

  // ---- Sending ----------------------------------------------------------

  _review(hold) {
    const context = this.context();
    const { transcript } = this.state;
    if (transcript && this._here() === this.targetChatId && this._busy()) {
      // The chat is already working, so this goes into that work.
      this._joinWork();
      this._addNext(transcript, hold);
      this._offerNext();
      return;
    }
    const reason = hold
      || (this._here() !== this.targetChatId ? SWITCHED : "")
      || context.caution
      || (context.autoSend ? "" : "Press Send when it looks right.");
    clearTimeout(this.sendTimer);
    if (reason) {
      this._set({ phase: "review", hold: reason, sendAt: 0 });
      if (context.autoSend) this._sayHeld(reason);
      return;
    }
    this._set({ phase: "review", hold: "", sendAt: Date.now() + SEND_DELAY_MS });
    this.sendTimer = setTimeout(() => {
      const now = this.context();
      if (this._here() !== this.targetChatId || !now.visible) this._review(CHECK_FIRST);
      else this.sendNow();
    }, SEND_DELAY_MS);
  }

  // Someone looking away has to hear that a message is waiting, once.
  _sayHeld(reason) {
    if (this.saidHeld === reason) return;
    this.saidHeld = reason;
    void this._speak(`I haven't sent that yet. ${reason}`);
  }

  // The countdown ran out, or the user pressed Send.
  sendNow() {
    if (this.state.phase !== "review" || !this.state.transcript) return;
    clearTimeout(this.sendTimer);
    const text = this.state.transcript;
    if (this._busy()) {
      // Work began during the countdown.
      this._joinWork();
      this._addNext(text, "");
      void this.sendNext();
      return;
    }
    const { session } = this;
    const turn = { chatId: this.context().chatId, done: false, step: null, more: asksForMore(text) };
    this.turn = turn;
    this._set({ ...IDLE_VOICE_STATE, phase: "working", transcript: text, next: this.next?.text || "" });
    this.speaker.cue?.("sent");
    this._startUpdates(turn);
    clearTimeout(this.firstUpdate);
    this.firstUpdate = setTimeout(() => {
      if (this.turn === turn && !turn.step && !turn.opening && !turn.done && this._mayUpdate()) void this._speak("Working on it.");
    }, FIRST_UPDATE_MS);
    void this.send(text, {
      onEvent: (event) => { if (session === this.session && this.turn === turn) this._turnEvent(turn, event); },
    });
  }

  // Throw the transcript away; returns it so it can be edited instead.
  discard() {
    if (this.state.phase !== "review") return "";
    const { transcript } = this.state;
    this._listen();
    return transcript;
  }

  // ---- The agent's turn -------------------------------------------------

  _mayUpdate() {
    return this.state.phase === "working" && this.context().updates && !this.turn?.muted && !this.saying && !this.utterance && !this.deciding;
  }

  _startUpdates(turn) {
    let told = null;
    let quietTicks = 0;
    clearInterval(this.updateTimer);
    this.updateTimer = setInterval(() => {
      if (!this._mayUpdate() || (turn.opening && !turn.opening.past)) return;
      quietTicks += 1;
      let text = "";
      if (turn.step && turn.step !== told) text = `${stepPhrase(turn.step)}.`;
      else if (!turn.step && quietTicks === 1) text = "Still getting started.";
      else if (quietTicks >= 3) text = "Still working on it.";
      if (!text) return;
      told = turn.step;
      quietTicks = 0;
      void this._speak(text);
    }, UPDATE_EVERY_MS);
  }

  _turnEvent(turn, event) {
    if (turn.done) return;
    if (event.chatId) {
      turn.chatId = event.chatId;
      if (this.next && !this.next.chatId) this.next.chatId = event.chatId;
    }
    if (event.type === "tool_call") {
      turn.step = { kind: event.kind, label: event.label };
      // Work goes on, so it was a remark (or a sub-agent is still busy).
      if (turn.opening) turn.opening.past = true;
      this._set({ steps: this.state.steps + 1, step: stepPhrase(turn.step) });
    } else if (event.type === "approval_request") {
      // Claude can ask for several things at once.
      (turn.cards ||= new Set()).add(event.approval?.id);
      this._set({ phase: "approval" });
      const tell = () => { if (this.turn === turn && !turn.muted && turn.cards.has(event.approval?.id)) void this._speak(approvalPhrase(event.approval)); };
      // With interrupting off this closes the microphone, so let them finish.
      if (this.context().interrupt) tell();
      else void this._userQuiet().then(tell);
    } else if (event.type === "approval_resolved") {
      turn.cards?.delete(event.approvalId);
      if (this.state.phase === "approval" && !turn.cards?.size) this._set({ phase: "working" });
    } else if (event.type === "answer_opening") {
      this._speakOpening(turn, event.spoken);
    } else if (event.type === "completed") {
      turn.done = true;
      void this._answer(turn, event.finalAnswer || event.assistantMessage || "", event.cortexAction || "", event.spoken || "");
    } else if (event.type === "error" || event.type === "interrupted") {
      turn.done = true;
      // What was written stays in the chat, so "read it all" means that.
      if (event.partialText && this.context().chatId === turn.chatId) Object.assign(this, { lastReply: event.partialText, replyFrom: turn.chatId });
      if (this.next) this.next.hold ||= "The last request didn't finish, so check this first.";
      if (event.type === "error" && !turn.muted) return void this._say("That didn't work. The error is on screen.");
      // After the word "stop" all that is being said is "Stopping."
      if (!turn.muted) this._hush();
      this._idle();
    }
  }

  // The start of the answer, while the rest is still being written. Not while
  // they talk: then _answer says it once they have finished.
  _speakOpening(turn, text) {
    const context = this.context();
    if (!text || turn.muted || this.state.phase !== "working" || this.utterance || this.deciding) return;
    if (context.chatId !== turn.chatId || context.replies !== "summary") return;
    Object.assign(this, { lastSpoken: text, spokenFrom: turn.chatId });
    this._read(turn, text);
  }

  _read(turn, text, past = false) {
    turn.opening = Object.assign(this._start(text, turn.chatId), { past });
    this._set({});
  }

  // `action`: they asked the agent for something only Cortex can do, in words
  // that Cortex missed, so it is done after the reply. The words are the ones a
  // user could say, so an agent can't do more here than they can.
  // `spoken`: what the agent wrote to be heard, in place of the short version.
  async _answer(turn, reply, action = "", spoken = "") {
    const { session } = this;
    const context = this.context();
    let text = "Done. The reply is on screen.";
    if (context.chatId !== turn.chatId) text = "The other chat has finished.";
    else if (context.replies === "off") text = "Done.";
    else {
      Object.assign(this, { lastReply: reply, replyFrom: turn.chatId });
      try {
        text = (context.replies === "summary" && spoken) || (await this.api.spoken(reply, context.replies)).text || text;
      } catch { /* say the fallback */ }
    }
    // Don't talk over them.
    if (session === this.session) await this._userQuiet();
    const here = () => this.context().chatId === turn.chatId;
    const more = turn.more && !spoken && here() && context.replies === "summary";
    if ((turn.readAll && here()) || more) text = await this._fullText(text);
    const saidMore = () => Boolean(this.next || this.utterance || this.deciding);
    const { opening } = turn;
    let same = opening?.text === text;
    let whole = "";
    if (opening && !same) {
      await opening.done;
      if (session === this.session) await this._userQuiet();
      if (more && !turn.readAll && !opening.cut) {
        // They have heard the start, so go on from there; or have skipped it.
        const rest = opening.skipped ? "" : text.startsWith(opening.text) ? text.slice(opening.text.length).trim() : text;
        if (rest) whole = text;
        text = rest || opening.text;
        same = !rest;
      }
    }
    if (session !== this.session || this.turn !== turn) return;
    // "Stop" can come at any point of the waiting above.
    if (turn.muted) return this._idle();
    // Another chat was opened during the waiting. What it asks of Cortex was
    // meant for its own chat too.
    if (!here()) text = action ? "The other chat has finished. It asked for something in Cortex, but you switched chats, so I didn't do it." : "The other chat has finished.";
    const said = this._say(text, here() && same && !opening.cut ? opening : null, here() ? turn.chatId : "");
    if (whole && here()) this.lastSpoken = whole; // for "say that again"
    await said;
    if (!action || !here() || turn.muted || session !== this.session || this.turn !== turn || this.state.phase !== "listening" || saidMore()) return;
    if (isEndPhrase(action)) this.end();
    else {
      const command = parseAppCommand(action);
      if (command) await this._run(command, () => this._say("I couldn't do that in Cortex."));
    }
  }

  // `short` when it can't be had.
  async _fullText(short) {
    try {
      return (await this.api.spoken(this.lastReply, "full")).text || short;
    } catch {
      return short;
    }
  }

  async _readAll() {
    const { session, replyFrom } = this;
    const text = this._elsewhere(replyFrom) ? "" : await this._fullText(this.lastSpoken);
    if (session !== this.session) return;
    if (this._elsewhere(replyFrom)) await this._say(ELSEWHERE);
    else await this._say(text, null, replyFrom);
  }

  _sayAgain() {
    return this._elsewhere(this.spokenFrom) ? this._say(ELSEWHERE) : this._say(this.lastSpoken, null, this.spokenFrom);
  }

  // ---- Speaking ---------------------------------------------------------

  // Begins to say it, in place of whatever is being said. `from`: the chat whose
  // answer it is.
  _start(text, from = "") {
    const { session } = this;
    const speech = { text, from, playing: true };
    this.speech = speech;
    speech.done = (async () => {
      await this.speaker.speak(text);
      speech.playing = false;
      if (session !== this.session) return;
      if (this.speech === speech) this._set({});
      // Let the last word leave the room before trusting the microphone.
      await new Promise((resolve) => setTimeout(resolve, ECHO_GUARD_MS));
      if (session === this.session && this.speech === speech) {
        this.speech = null;
        this._unduck();
      }
    })();
    this._set({});
    return speech;
  }

  _speak(text, from = "") {
    // The user hears only part of the answer: _answer says it again in full.
    if (this._reading()) this.turn.opening.cut = true;
    return this._start(text, from).done;
  }

  // Is the start of an answer being read while the agent writes on?
  _reading() {
    return Boolean(this.speech?.playing && this.speech === this.turn?.opening);
  }

  // Silent at once, whatever was being said.
  _hush() {
    if (!this.speech?.playing) return;
    this.speech.playing = false;
    this.speaker.stop();
    this._set({});
  }

  // Says something as the call's own turn, then goes back to listening.
  // `speech`: it is being said already. `from`: the chat whose answer it is.
  async _say(text, speech = null, from = "") {
    const { session } = this;
    clearInterval(this.updateTimer);
    Object.assign(this, { lastSpoken: text, spokenFrom: from });
    this._set({ phase: "speaking", transcript: "", hearing: false, live: "" });
    const own = speech || this._start(text, from);
    this.floor = own;
    await own.done;
    if (session === this.session && this.state.phase === "speaking" && this.floor === own) this._idle();
  }

  // Stops the voice, not the agent.
  skip() {
    if (this._reading()) this.turn.opening.skipped = true;
    this._hush();
  }

  // The user said stop, or stopped the agent in `chatId`: silent at once, and
  // nothing more of its turn is read, even if it had just finished.
  quiet(chatId = this.turn?.chatId) {
    if (!this.turn || this.turn.chatId !== chatId) return;
    this.turn.muted = true;
    this._hush();
  }
}
