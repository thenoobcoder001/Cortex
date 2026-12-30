"use strict";

// Keeps a chat's `claude` process open between messages, so the next message
// skips starting Claude and loading its plugins and MCP servers.
//
// What must hold, whatever happens:
// - A process answers for one turn at a time. It asks on its own pipe before
//   every tool call (a PreToolUse callback), and once more if it has a question
//   itself (--permission-prompt-tool stdio); claudeGate.js decides. There is no
//   token and no file to leak, and with no turn running all are refused.
// - A process that does anything on its own between turns (a background task
//   that finished, a scheduled wake-up) is stopped at once and reported: its
//   work would belong to no turn, so it would miss the diff and the audit.
//   One that could do so is not kept in the first place.
// - A process is only used again for exactly the same launch: chat, project
//   folder, model, effort, permission mode, session and settings files. Any
//   difference closes it and starts a new one that resumes the session.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { PASSED_GATE } = require("./claudeGate");
const platform = require("./platform");

const IDLE_MS = 5 * 60 * 1000;
const MAX_IDLE = 2;
const MIN_FREE_BYTES = 1024 * 1024 * 1024;
const CLOSE_WAIT_MS = 3000;
// What a process started can hold its output open for seconds after it ended.
const DRAIN_MS = 300;
// A turn whose answer came while a command still runs in the background stays
// open until that ends and Claude has reported it, as `claude -p` does itself.
const BACKGROUND_WAIT_MS = 10 * 60 * 1000;
const REPORT_WAIT_MS = 15 * 1000;

// The callback Claude calls before each tool, and how long it waits for it:
// longer than an approval card stays open (approvalRegistry.js).
const GATE = "cortex";
const GATE_SECONDS = 15 * 60;

// From this version on Claude is known to keep to all this. An older one, or
// one that doesn't say, gets the approval server it was used with before.
const PIPE_VERSION = [2, 1, 341];
const HELLO_MS = 15 * 1000;

function isTooOld(version) {
  const numbers = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ""))?.slice(1).map(Number);
  if (!numbers) return true;
  const at = numbers.findIndex((number, i) => number !== PIPE_VERSION[i]);
  return at >= 0 && numbers[at] < PIPE_VERSION[at];
}

// `old`: it said so itself, so there is no use in trying that file again.
const noPipe = (old) => Object.assign(new Error("Claude does not let Cortex check what it does."), { code: "NO_PIPE", old });

// Tools that make Claude act again after its answer.
const WAKES_LATER = new Set(["CronCreate", "ScheduleWakeup", "Monitor", "RemoteTrigger", "Workflow"]);
function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stamp(file) {
  try {
    const stats = fs.statSync(file);
    return `${stats.size}:${stats.mtimeMs}`;
  } catch {
    return "";
  }
}

// Files Claude reads when it starts. A change in one means a fresh start.
function launchStamp(repoRoot) {
  const home = path.join(os.homedir(), ".claude");
  return [
    path.join(home, "settings.json"), path.join(home, "CLAUDE.md"),
    ...["CLAUDE.md", "CLAUDE.local.md", ".mcp.json", ".claude/CLAUDE.md", ".claude/settings.json", ".claude/settings.local.json"].map((file) => path.join(repoRoot, file)),
  ].map(stamp).join("|");
}

class ClaudeProcess {
  constructor(child, { signature, sessionId = "", onStray = null, backgroundMs = BACKGROUND_WAIT_MS, helloMs = HELLO_MS, pipe = true }) {
    this.child = child;
    this.pipe = pipe; // false: an older Claude, for one turn, that asks elsewhere
    this.signature = signature;
    this.sessionId = sessionId;
    this.onStray = onStray;
    this.backgroundMs = backgroundMs;
    this.used = Boolean(sessionId);
    this.turn = null;
    this.dead = false;
    this.killed = false;
    this.wakesLater = false;
    this.idle = null; // Claude's own word that nothing runs or is queued; null until it gives one
    this.tasks = new Set();
    this.asking = new Map(); // question id -> how to withdraw it
    this.stderr = "";
    this.spoke = false; // it got as far as a session
    this.exited = new Promise((resolve) => {
      const gone = (code) => {
        if (this.dead) return;
        this.dead = true;
        this.greeted?.no(false);
        resolve(code);
        this.turn?.onExit(code);
      };
      child.once("close", gone);
      child.once("exit", (code) => setTimeout(gone, DRAIN_MS, code));
      child.once("error", (error) => { this.stderr ||= String(error?.message || error); gone(null); });
    });
    child.stdin.on("error", () => {});
    child.stderr.on("data", (chunk) => { this.stderr = (this.stderr + chunk.toString("utf8")).slice(-8000); });
    readline.createInterface({ input: child.stdout }).on("line", (line) => this.onLine(line));
    // Finishes starting now instead of when the first message comes.
    // The callback comes before Claude's own rules and before any hook of the
    // project can answer. If Cortex can't answer it, the tool may not run.
    this.ready = Promise.resolve();
    if (!pipe) return;
    const hello = crypto.randomUUID();
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(noPipe(false)), helloMs);
      timer.unref?.();
      this.greeted = { id: hello, yes: () => { clearTimeout(timer); resolve(); }, no: (old) => { clearTimeout(timer); reject(noPipe(old)); } };
    });
    this.ready.catch(() => {}); // reported where it is awaited
    this.write({ type: "control_request", request_id: hello, request: { subtype: "initialize", hooks: { PreToolUse: [{ matcher: "*", hookCallbackIds: [GATE], timeout: GATE_SECONDS, onFailure: "block" }] } } });
  }

  write(message) {
    if (this.dead || this.child.stdin.destroyed || this.child.stdin.writableEnded) return false;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  onLine(line) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (!isObject(event)) return;
    try {
      this.onMessage(event);
    } catch (error) {
      // What it did can't be followed any more, so it may not go on.
      this.turn?.onFailure(new Error(`Cortex could not read what Claude sent: ${String(error?.message || error)}`));
      this.kill();
    }
  }

  onMessage(event) {
    if (event.type === "system" && event.subtype === "task_started") this.tasks.add(String(event.task_id || ""));
    if (event.type === "system" && event.subtype === "task_notification") this.tasks.delete(String(event.task_id || ""));
    // The full list, which also drops a task that ended without a word.
    if (event.type === "system" && event.subtype === "background_tasks_changed" && Array.isArray(event.tasks)) this.tasks = new Set(event.tasks.map((task) => String(task?.task_id || "")));
    if (event.type === "system" && event.subtype === "session_state_changed") this.idle = event.state === "idle";
    for (const part of event.type === "assistant" && Array.isArray(event.message?.content) ? event.message.content : []) {
      if (part?.type === "tool_use" && (WAKES_LATER.has(part.name) || part.input?.run_in_background === true)) this.wakesLater = true;
    }
    if (event.type === "control_request") {
      void this.answer(event);
      return;
    }
    if (event.type === "control_response" && event.response?.request_id === this.greeted?.id) {
      const said = event.response.response || {};
      if (said.hooks_applied === true && said.hook_on_failure_supported === true && !isTooOld(said.claude_code_version)) this.greeted.yes();
      else this.greeted.no(true);
      return;
    }
    if (event.type === "control_cancel_request") {
      this.asking.get(event.request_id)?.abort();
      return;
    }
    if (event.type === "system" && event.subtype === "init") this.spoke = true;
    if (this.turn) {
      if (event.session_id) this.sessionId = String(event.session_id);
      this.turn.onEvent(event);
    } else if (event.type === "assistant") {
      // It speaks or uses a tool. Its other events are the tail of the turn.
      this.stray("a reply");
    }
  }

  stray(what) {
    this.kill();
    this.onStray?.(what);
  }

  async answer({ request_id: requestId, request: asked }) {
    const request = isObject(asked) ? asked : {};
    const send = (response) => this.write({ type: "control_response", response: { request_id: requestId, ...response } });
    const before = request.subtype === "hook_callback" && request.callback_id === GATE;
    if (!before && request.subtype !== "can_use_tool") {
      send({ subtype: "error", error: `Cortex does not handle ${request.subtype}.` });
      return;
    }
    const call = before
      ? { tool: request.input?.tool_name, input: request.input?.tool_input, id: request.input?.tool_use_id, cwd: request.input?.cwd, transcript: request.input?.transcript_path }
      : { tool: request.tool_name, input: request.input, id: request.tool_use_id, reason: request.decision_reason };
    call.tool = String(call.tool || "");
    const deny = (message) => send({
      subtype: "success",
      response: before
        ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: message } }
        : { behavior: "deny", message },
    });
    const turn = this.turn;
    if (!turn) {
      deny("No request is running in Cortex, so nothing can be approved.");
      this.stray(call.tool || "a tool");
      return;
    }
    if (!isObject(call.input)) {
      deny("Cortex could not read this request, so it was refused.");
      return;
    }
    let answer = null;
    const withdrawn = new AbortController();
    this.asking.set(requestId, withdrawn);
    try {
      answer = await (before ? turn.gate.before(call, withdrawn.signal) : turn.gate.question(call, withdrawn.signal));
    } catch {
      // Refused below.
    } finally {
      this.asking.delete(requestId);
    }
    if (withdrawn.signal.aborted) return; // nobody waits for this answer
    // An answer that comes after its turn must not reach a later one.
    if (this.turn !== turn || !(answer?.decision === "approve" || (before && answer?.decision === "pass"))) {
      deny(String(answer?.message || "") || `The user declined this action in Cortex (${answer?.by || "declined"}). Do not retry it; continue without it or ask the user.`);
    } else if (!before) {
      send({ subtype: "success", response: { behavior: "allow", updatedInput: call.input } });
    } else if (answer.decision === "pass") {
      send({ subtype: "success", response: {} });
    } else {
      // "ask", not "allow": Claude then comes back with what it is about to
      // run, so a hook that changed the call after the approval is noticed.
      send({ subtype: "success", response: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: PASSED_GATE } } });
    }
  }

  // Runs one turn. Resolves when Claude has answered everything it was given;
  // rejects with { code: "EXITED" } if the process ends first.
  run(text, { onEvent, gate, onReady = null }) {
    this.used = true;
    this.idle &&= false;
    // Its warnings only explain an end that came before it said anything.
    const died = (code) => Object.assign(new Error((!this.spoke && this.stderr.trim()) || (code === null ? "Claude stopped unexpectedly" : `Claude stopped before it was done (exit code ${code})`)), { code: "EXITED", exitCode: code });
    // Claude would run a text that starts with "/" as its own command (/model,
    // /clear). It is what the user wrote to the agent, so a line goes before it.
    const plain = (content) => (/^\s*\//.test(content) ? `The user wrote:\n${content}` : content);
    const say = (content, uuid = crypto.randomUUID()) => this.write({ type: "user", uuid, message: { role: "user", content: [{ type: "text", text: plain(content) }] } });
    // Messages added while it works, until Claude repeats them back.
    const unread = new Set();
    const add = (content) => {
      const uuid = crypto.randomUUID();
      const sent = this.turn === turn && say(content, uuid);
      if (sent) unread.add(uuid);
      return sent;
    };
    let turn = null;
    return new Promise((resolve, reject) => {
      let answered = false;
      let timer = null;
      const endAfter = (ms) => { clearTimeout(timer); timer = setTimeout(() => end(resolve), ms); };
      const end = (settle, value) => {
        if (this.turn !== turn) return;
        this.turn = null;
        clearTimeout(timer);
        settle(value);
      };
      turn = {
        gate,
        onEvent: (event) => {
          if (event.type === "user" && event.isReplay) unread.delete(String(event.uuid || ""));
          onEvent(event);
          if (event.type === "system" && event.subtype === "init") onReady?.(add);
          if (event.type === "result") {
            if (event.is_error) return end(resolve);
            answered = true;
            // An older Claude reports what still runs, then ends by itself.
            if (!this.pipe) this.child.stdin.end();
          }
          if (!this.pipe && answered) endAfter(this.backgroundMs);
          if (!this.pipe) return;
          if (!answered) return;
          // The answer is not the end: a command that finished just before it,
          // or a message added in the last moment, makes Claude act once more.
          // The turn is over when Claude says it is idle. What it did later
          // would belong to no turn and be missing from the audit.
          if (this.tasks.size || unread.size || this.idle === false) endAfter(this.backgroundMs);
          else if (this.idle === null || ["task_notification", "background_tasks_changed"].includes(event.subtype)) endAfter(REPORT_WAIT_MS);
          else if (event.type === "result" || event.subtype === "session_state_changed") end(resolve);
        },
        onFailure: (error) => end(reject, error),
        // Gone before it said hello: this may be one that can't, so not the end.
        onExit: (exitCode) => (answered && !this.pipe ? end(resolve) : this.ready.then(() => end(reject, died(exitCode)), (error) => end(reject, error))),
      };
      this.turn = turn;
      // Nothing is asked of Claude before it is known that it asks Cortex first.
      this.ready.then(
        () => { if (this.turn === turn && !say(text)) end(reject, died(this.child.exitCode)); },
        (error) => { end(reject, error); this.kill(); },
      );
    });
  }

  get canStay() {
    return this.pipe && !this.dead && !this.killed && !this.turn && !this.wakesLater && !this.tasks.size;
  }

  kill() {
    this.killed = true; // it takes a moment to be gone
    if (!this.dead) platform.killProcessTree(this.child);
  }

  // Lets Claude finish writing its session, then makes sure it is gone.
  async close() {
    if (this.dead) return;
    this.child.stdin.end();
    const gone = (ms) => {
      let timer = null;
      return Promise.race([this.exited, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
    };
    await gone(CLOSE_WAIT_MS);
    if (this.dead) return;
    this.kill();
    await gone(CLOSE_WAIT_MS);
  }
}

class ClaudeLive {
  constructor({ idleMs = IDLE_MS, maxIdle = MAX_IDLE, minFreeBytes = MIN_FREE_BYTES, freeBytes = os.freemem, backgroundMs, helloMs } = {}) {
    Object.assign(this, { idleMs, maxIdle, minFreeBytes, freeBytes, backgroundMs, helloMs });
    this.tooOld = new Set(); // CLI files (with size and time) that can't be asked on their pipe
    this.kept = new Map(); // chat -> { process, timer }, oldest first
    this.ending = new Map(); // chat -> its process that is still closing
    this.onStray = null; // ({ chatId, what, repoRoot }) -> audit
  }

  static signature({ command, args, repoRoot, env = {} }) {
    return JSON.stringify([command, args, path.resolve(repoRoot), env, launchStamp(repoRoot)]);
  }

  // A process for this turn: the chat's own if it still fits, else a new one.
  async take(key, { signature, sessionId, start, repoRoot = "", spare = "", pipe = true }) {
    await this.ending.get(key);
    for (const name of [key, spare].filter(Boolean)) {
      const entry = this.kept.get(name);
      if (!entry) continue;
      this.kept.delete(name);
      clearTimeout(entry.timer);
      const { process: ready } = entry;
      if (ready.canStay && ready.signature === signature && ready.sessionId === sessionId && (name === key || !ready.used)) return ready;
      // Gone before its replacement starts: two must never share a session,
      // and one with wider permissions must not outlive the change.
      await this.end(name, ready);
    }
    return this.open(key, { signature, sessionId, start, repoRoot, pipe });
  }

  open(key, { signature, sessionId, start, repoRoot, pipe }) {
    return new ClaudeProcess(start(), { signature, sessionId, backgroundMs: this.backgroundMs, helloMs: this.helloMs, pipe, onStray: (what) => { this.kept.delete(key); this.onStray?.({ chatId: key, what, repoRoot }); } });
  }

  // Closes a process that isn't kept. The chat's next turn waits until it is
  // gone, because two must never write to one session.
  end(key, ready) {
    const done = Promise.all([this.ending.get(key), ready.close()]).finally(() => { if (this.ending.get(key) === done) this.ending.delete(key); });
    this.ending.set(key, done);
    return done;
  }

  // Keeps it for the next message, or closes it. Never waits.
  keep(key, ready) {
    const old = this.kept.get(key);
    if (old && old.process !== ready) this.drop(key);
    if (!key || !ready.canStay || this.freeBytes() < this.minFreeBytes) {
      void this.end(key, ready);
      return false;
    }
    const timer = setTimeout(() => this.drop(key), this.idleMs);
    timer.unref?.();
    this.kept.delete(key);
    this.kept.set(key, { process: ready, timer });
    void ready.exited.then(() => { if (this.kept.get(key)?.process === ready) this.drop(key); });
    while (this.kept.size > this.maxIdle) this.drop(this.kept.keys().next().value);
    return true;
  }

  drop(key) {
    const entry = this.kept.get(key);
    if (!entry) return null;
    this.kept.delete(key);
    clearTimeout(entry.timer);
    return this.end(key, entry.process);
  }

  closeAll() {
    for (const key of [...this.kept.keys()]) this.drop(key);
    return Promise.all(this.ending.values());
  }
}

module.exports = { REPORT_WAIT_MS, ClaudeLive, ClaudeProcess, launchStamp, stamp };
