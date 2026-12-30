const { spawn, spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { buildCleanEnv } = require("./androidEnv");
const { CLAUDE_EFFORTS } = require("./constants");
const platform = require("./platform");
const { spawnAgent } = require("./agentJob");
const { CLAUDE_APPROVAL_SERVER_TOOL, codexPolicy, claudePermissionArgs, agyPermissionConfig, agyFallbackNote, normalizePermissionMode } = require("./permissionModes");
const { claudeToolSummary, writeAgyHookWorkspace, writeClaudeMcpConfig } = require("./approvalBridge");
const { ClaudeGate, editableFile, projectAnswersQuestions } = require("./claudeGate");
const { ClaudeLive, stamp } = require("./claudeLive");
const { claudeTurnSettings } = require("./claudeSettings");
const { claudeRiskyAskSettings, claudeShellAskSettings } = require("./riskyCommands");
const { agyTargets, claudeTargets, codexTargets } = require("./toolTargets");
const { codexItemResult, describeAgyTool, describeClaudeTool, describeCodexItem } = require("./activity");

// Strip ANSI escape sequences from PTY output
function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b[()][A-Z0-9]/g, "").replace(/\x1b[=>]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

// The input of a CLI that reads one JSON message per line. It stays open while
// the agent works, so the user can add to the request. After the first result
// it is closed: the CLI answers whatever it was already given, then exits.
function openCliInput(child, toLine) {
  let open = true;
  // The CLI can exit before it has read the prompt; see writeAppServerMessage.
  child.stdin.on("error", () => { open = false; });
  const send = (text) => {
    if (!open || child.stdin.destroyed || child.exitCode !== null) return false;
    child.stdin.write(`${JSON.stringify(toLine(text))}\n`);
    return true;
  };
  return { send, close: () => { open = false; child.stdin.end(); } };
}

const CLI_ABORT_SETTLE_MS = 6000;
const CLI_TURN_TIMEOUT_MS = 15 * 60 * 1000;

// Names in each PATH folder, kept for a moment: finding every CLI asks for
// about a dozen names in the same folders.
const FOLDER_NAMES_TTL_MS = 2000;
const folderNames = new Map(); // folder -> { at, names }

function namesIn(folder) {
  const known = folderNames.get(folder);
  if (known && Date.now() - known.at < FOLDER_NAMES_TTL_MS) return known.names;
  let names = new Map();
  try {
    const files = fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => !entry.isDirectory());
    names = new Map(files.map((entry) => [entry.name.toLowerCase(), entry.name]));
  } catch { /* PATH often lists folders that are gone */ }
  folderNames.set(folder, { at: Date.now(), names });
  return names;
}

// What where.exe does, without starting a process for each name, and only in
// PATH: where.exe also looks in the current folder, first.
function findOnWindowsPath(command, env) {
  const extensions = ["", ...String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";").filter(Boolean)];
  for (const entry of String(env.PATH || env.Path || "").split(";")) {
    const folder = entry.trim().replace(/^"|"$/g, "");
    if (!path.isAbsolute(folder)) continue;
    const names = namesIn(folder);
    for (const extension of extensions) {
      const name = names.get(command.toLowerCase() + extension);
      if (name) return path.join(folder, name);
    }
  }
  return null;
}

function which(command) {
  const env = buildCleanEnv();
  if (platform.isWin) return findOnWindowsPath(command, env);
  const result = spawnSync("which", [command], { encoding: "utf8", env });
  if (result.status !== 0) {
    return null;
  }
  const first = String(result.stdout || "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return first || null;
}

function spawnCommand(command, args, options = {}) {
  const effectiveOptions = {
    ...options,
    env: buildCleanEnv(options.env || {}),
  };

  if (!platform.isWin) {
    return spawn(command, args, { ...effectiveOptions, shell: false });
  }

  // .exe files are spawned directly; .cmd shims and bare names go through
  // cmd.exe with every argument escaped (see platform.windowsSpawnSpec).
  const spec = platform.windowsSpawnSpec(command, args);
  return spawnAgent(spec.file, spec.args, {
    ...effectiveOptions,
    ...spec.options,
    shell: false,
  });
}

function buildCompactPrompt(messages, { head = "", keep = 8 } = {}) {
  const systemMessages = messages
    .filter((message) => String(message.role || "") === "system" && String(message.content || "").trim())
    .map((message) => String(message.content || "").trim());
  const turns = messages.filter((message) => ["user", "assistant"].includes(String(message.role || "")));
  const tail = turns.slice(-keep);
  let latestUser = "";
  for (let index = tail.length - 1; index >= 0; index -= 1) {
    if (tail[index].role === "user") {
      latestUser = String(tail[index].content || "").trim();
      break;
    }
  }
  if (!latestUser) {
    latestUser = String(messages.at(-1)?.content || "").trim();
  }
  const context = tail.slice(0, -1)
    .map((entry) => `${entry.role}: ${String(entry.content || "").trim()}`)
    .filter(Boolean)
    .join("\n");
  let prompt = head || "";
  if (systemMessages.length) {
    prompt += `${prompt ? "\n" : ""}Instructions:\n${systemMessages.join("\n\n")}\n`;
  }
  if (context) {
    prompt += `${prompt ? "\n" : ""}Conversation context:\n${context}\n\nLatest request:\n${latestUser}`;
    return prompt.trim();
  }
  return `${prompt ? `${prompt}\n\n` : ""}${latestUser}`.trim();
}

function latestUserMessage(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (String(messages[index]?.role || "") === "user") {
      return String(messages[index]?.content || "").trim();
    }
  }
  return String(messages.at(-1)?.content || "").trim();
}

function buildCodexInitializeParams() {
  return {
    clientInfo: {
      name: "cortex",
      title: "Cortex",
      version: "0.1.0",
    },
    capabilities: {
      experimentalApi: true,
    },
  };
}

// App-server errors arrive as { message } where message may itself be a JSON
// API error body; surface the human-readable part.
function codexErrorText(error) {
  const raw = String(error?.message || "").trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw);
    return String(parsed?.error?.message || parsed?.message || raw);
  } catch {
    return raw;
  }
}

// Asks the user through Cortex; with no handler (e.g. a connection test) the
// answer is always "decline", never a silent approve.
async function askOrDecline(askApproval, summary, options) {
  if (typeof askApproval !== "function") {
    return { decision: "decline", by: "no approval handler" };
  }
  try {
    return await askApproval(summary, options);
  } catch {
    return { decision: "decline", by: "approval error" };
  }
}

// The reply text of one Codex turn. A turn can hold several agentMessage
// items (text, a command, more text); keep a paragraph break between them
// instead of running them together ("...tests pass.Now the build...").
class CodexAgentText {
  constructor() {
    this.text = "";
    this.lastItemId = null;
    this.seen = new Set();
    this.anonymousDeltas = false;
  }

  // Returns what was appended (separator included), for streaming.
  add(itemId, delta) {
    if (!itemId) this.anonymousDeltas = true;
    let added = delta;
    if (itemId && itemId !== this.lastItemId && this.text && !this.text.endsWith("\n\n")) {
      added = `${this.text.endsWith("\n") ? "\n" : "\n\n"}${delta}`;
    }
    if (itemId) {
      this.lastItemId = itemId;
      this.seen.add(itemId);
    }
    this.text += added;
    return added;
  }

  // A finished message: only appended if it never streamed.
  complete(itemId, fullText) {
    if (!fullText) return "";
    if (this.anonymousDeltas || (itemId && this.seen.has(itemId))) {
      if (!this.text) {
        this.text = fullText;
        return fullText;
      }
      return "";
    }
    if (!itemId && this.text) return "";
    return this.add(itemId, fullText);
  }
}

// Claude's reply while it is being written. The CLI sends each text block in
// pieces ("stream_event") and then once more whole ("assistant"). What is
// saved (`text`) is built from the whole messages only, so it is the same with
// or without the pieces; `shown` is what has gone out live.
class ClaudeReplyText {
  // onText(added): more of the reply. onReplace(all): what went out was wrong
  // (the CLI dropped a half-written message and started it again).
  constructor({ onText = null, onReplace = null } = {}) {
    this.onText = onText;
    this.onReplace = onReplace;
    this.text = "";
    this.shown = "";
    this.block = null; // the text block being written, as far as it has come
  }

  // A "stream_event". Thinking, tool input and sub-agents are not the reply.
  piece(event) {
    if (event.parent_tool_use_id) return;
    const part = event.event || {};
    if (part.type === "message_start") {
      this.block = null;
      // The last message broke off and will not be completed.
      if (!this.text.startsWith(this.shown)) this._replace();
    } else if (part.type === "content_block_start") {
      this.block = part.content_block?.type === "text" ? "" : null;
      this._grow(part.content_block?.text);
    } else if (part.type === "content_block_delta" && part.delta?.type === "text_delta") {
      this._grow(part.delta.text);
    }
  }

  _grow(added) {
    if (this.block === null || !added) return;
    const started = this.block.trim() !== "";
    this.block += added;
    if (started) this._show(String(added));
    else if (this.block.trim()) this._show(`${this.shown ? "\n\n" : ""}${this.block}`);
  }

  // A whole message. `show` false: keep it for now, it may be an error.
  whole(content, { paragraph = true, show = true } = {}) {
    if (!content) return;
    this.text += `${this.text && paragraph ? "\n\n" : ""}${content}`;
    this.block = null;
    if (show) this.finish();
  }

  // Sends whatever has not gone out yet.
  finish() {
    if (this.text.startsWith(this.shown)) this._show(this.text.slice(this.shown.length));
    // Longer than the whole messages: the next block is already under way.
    else if (!this.shown.startsWith(this.text)) this._replace();
  }

  // The reply so far, with a block that was cut off by Stop.
  get partial() {
    const cut = this.block?.trim() ? this.block : "";
    return cut ? `${this.text}${this.text ? "\n\n" : ""}${cut}` : this.text;
  }

  _show(added) {
    if (!added) return;
    this.shown += added;
    this.onText?.(added);
  }

  _replace() {
    this.shown = this.text;
    this.onReplace?.(this.text);
  }
}

function codexFileChangeSummary(changes) {
  const list = Array.isArray(changes) ? changes : [];
  return {
    path: list.map((change) => String(change?.path || "")).filter(Boolean).join(", "),
    diff: list.map((change) => String(change?.diff || "")).filter(Boolean).join("\n"),
  };
}

class InterruptError extends Error {
  constructor(message = "Request interrupted.", partialText = "") {
    super(message);
    this.name = "InterruptError";
    this.code = "INTERRUPTED";
    this.partialText = String(partialText || "");
  }
}

function isInterruptError(error) {
  return error instanceof InterruptError || String(error?.name || "") === "InterruptError" || String(error?.code || "") === "INTERRUPTED";
}

function isApiLimitError(error) {
  const message = String(error?.message || error || "").toLowerCase();
  if (!message) {
    return false;
  }
  const patterns = [
    /\brate limit\b/,
    /\btoo many requests\b/,
    /\b429\b/,
    /\bquota exceeded\b/,
    /\bquota\b/,
    /\busage limit\b/,
    /\blimit reached\b/,
    /\blimit will reset\b/,
    /\brequest limit\b/,
    /\bmonthly spend limit\b/,
    /\binsufficient credits?\b/,
    /\bcredit balance is too low\b/,
    /\bexceeded your current quota\b/,
  ];
  return patterns.some((pattern) => pattern.test(message));
}

function providerDisplayName(model) {
  const value = String(model || "");
  if (value.startsWith("codex:")) return "Codex";
  if (value.startsWith("claude:")) return "Claude";
  if (value.startsWith("hermes:")) return "Hermes";
  if (value.startsWith("agy:")) return "Antigravity";
  return "API";
}

function toUserFacingProviderError(error, { model = "" } = {}) {
  if (isInterruptError(error)) {
    return error;
  }
  if (isApiLimitError(error)) {
    const providerName = providerDisplayName(model);
    const nextError = new Error(`API limits reached for ${providerName}.`);
    nextError.code = "API_LIMIT_REACHED";
    nextError.cause = error;
    return nextError;
  }
  return error;
}

class CodexProvider {
  constructor(repoRoot, apiKey = "") {
    this.repoRoot = path.resolve(repoRoot);
    this.takesMessagesWhileWorking = true;
    this.apiKey = String(apiKey || "").trim();
    this.sessionId = "";
    this.sessionMode = "fresh";
    this._cliAvailable = null;
  }

  setRepoRoot(repoRoot) {
    const resolved = path.resolve(repoRoot);
    if (resolved !== this.repoRoot) {
      this.sessionId = "";
      this.sessionMode = "fresh";
    }
    this.repoRoot = resolved;
  }

  get available() {
    if (this._cliAvailable === null) {
      this._cliAvailable = Boolean(which("codex.cmd") || which("codex"));
    }
    return Boolean(this.apiKey || this._cliAvailable);
  }

  get connected() {
    return this.available;
  }

  cliModelName(model) {
    const parts = String(model || "").startsWith("codex:") ? String(model).split(":") : null;
    return parts ? parts[1] : String(model || "");
  }

  cliReasoningEffort(model) {
    const parts = String(model || "").startsWith("codex:") ? String(model).split(":") : null;
    return parts && parts[2] ? parts[2] : null;
  }

  setApiKey(apiKey) {
    this.apiKey = String(apiKey || "").trim();
  }

  /**
   * Asks `codex app-server` which models this account can use. Returns
   * [{ model, displayName, efforts: [..], defaultEffort, isDefault }] or
   * null when the CLI is missing or doesn't answer in time.
   */
  async listModels({ timeoutMs = 20000 } = {}) {
    const command = which("codex.cmd") || which("codex");
    if (!command) return null;
    const child = spawnCommand(command, ["app-server"], {
      cwd: this.repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output = readline.createInterface({ input: child.stdout });
    try {
      return await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), timeoutMs);
        const done = (value) => {
          clearTimeout(timer);
          resolve(value);
        };
        child.once("error", () => done(null));
        child.once("exit", () => done(null));
        output.on("line", (line) => {
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            return;
          }
          if (message.id === 1) {
            this.writeAppServerMessage(child, { method: "initialized" });
            this.writeAppServerMessage(child, { id: 2, method: "model/list", params: {} });
            return;
          }
          if (message.id === 2) {
            const data = Array.isArray(message.result?.data) ? message.result.data : null;
            done(
              data
                ?.filter((entry) => entry?.model && !entry.hidden)
                .map((entry) => ({
                  model: String(entry.model),
                  displayName: String(entry.displayName || entry.model),
                  efforts: (entry.supportedReasoningEfforts || [])
                    .map((effort) => String(effort?.reasoningEffort || ""))
                    .filter(Boolean),
                  defaultEffort: entry.defaultReasoningEffort ? String(entry.defaultReasoningEffort) : null,
                  isDefault: Boolean(entry.isDefault),
                })) || null,
            );
          }
        });
        this.writeAppServerMessage(child, { id: 1, method: "initialize", params: buildCodexInitializeParams() });
      });
    } catch {
      return null;
    } finally {
      output.close();
      this.killChild(child);
    }
  }

  killChild(child) {
    platform.killProcessTree(child);
  }

  writeAppServerMessage(child, message) {
    if (!child.stdin.writable) {
      throw new Error("Cannot write to codex app-server stdin.");
    }
    // A write can still fail after this check: the process may exit between
    // the check and the write (an approval answered just as the turn ends).
    // That arrives later as an "error" event, and with no listener Node
    // treats it as fatal and the whole backend goes down. The turn's own
    // exit handler already reports a dead process, so the event is dropped.
    if (child.stdin.listenerCount("error") === 0) {
      child.stdin.on("error", () => {});
    }
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  // Answers an app-server request for approval (or anything else the server
  // asks the client). Unknown requests get a JSON-RPC error so the turn
  // never hangs waiting for us.
  changesInsideRepo(changes) {
    const list = Array.isArray(changes) ? changes : [];
    return list.length > 0 && list.every((change) => [change?.path, ...(change?.kind?.move_path ? [change.kind.move_path] : [])]
      .every((file) => editableFile(String(file || ""), { repoRoot: this.repoRoot })));
  }

  // `modeNow()`: a mode picked while the agent works, when that is stricter.
  async answerServerRequest(child, message, { askApproval, items, permissionMode = "full-access", modeNow = () => permissionMode }) {
    const params = message.params || {};
    const send = (payload) => {
      try {
        this.writeAppServerMessage(child, { id: message.id, ...payload });
      } catch {
        // The process may already be gone (interrupt); nothing to answer.
      }
    };
    const approved = (answer) => answer.decision === "approve";

    switch (message.method) {
      case "item/commandExecution/requestApproval": {
        const item = items.get(String(params.itemId || "")) || {};
        const answer = await askOrDecline(askApproval, {
          kind: "command",
          toolName: "shell",
          command: String(params.command || item.command || ""),
          cwd: String(params.cwd || item.cwd || ""),
          reason: String(params.reason || ""),
        });
        send({ result: { decision: approved(answer) ? "accept" : "decline" } });
        return;
      }
      case "item/fileChange/requestApproval": {
        const item = items.get(String(params.itemId || "")) || {};
        // Codex's "untrusted" policy asks for every patch. In Auto-accept
        // edits, Cortex answers patches inside the repo itself (still
        // audited) and only asks the user about commands and outside paths.
        const autoApprove = modeNow() === "auto-accept-edits" && !params.grantRoot && this.changesInsideRepo(item.changes)
          ? "auto-accept edits mode"
          : false;
        const answer = await askOrDecline(askApproval, {
          kind: "file_change",
          toolName: "apply_patch",
          ...codexFileChangeSummary(item.changes),
          reason: String(params.reason || ""),
          autoApprove,
        });
        send({ result: { decision: approved(answer) ? "accept" : "decline" } });
        return;
      }
      case "execCommandApproval": {
        const answer = await askOrDecline(askApproval, {
          kind: "command",
          toolName: "shell",
          command: Array.isArray(params.command) ? params.command.join(" ") : String(params.command || ""),
          cwd: String(params.cwd || ""),
          reason: String(params.reason || ""),
        });
        send({ result: { decision: approved(answer) ? "approved" : "denied" } });
        return;
      }
      case "applyPatchApproval": {
        const files = params.fileChanges && typeof params.fileChanges === "object" ? params.fileChanges : {};
        const answer = await askOrDecline(askApproval, {
          kind: "file_change",
          toolName: "apply_patch",
          path: Object.keys(files).join(", "),
          diff: Object.values(files).map((change) => String(change?.unified_diff || change?.content || "")).join("\n"),
          reason: String(params.reason || ""),
        });
        send({ result: { decision: approved(answer) ? "approved" : "denied" } });
        return;
      }
      case "item/permissions/requestApproval": {
        const answer = await askOrDecline(askApproval, {
          kind: "permissions",
          toolName: "permissions",
          path: String(params.cwd || ""),
          reason: [params.reason, JSON.stringify(params.permissions || {})].filter(Boolean).join(" "),
        });
        send({ result: approved(answer) ? { permissions: params.permissions || {}, scope: "turn" } : { permissions: {} } });
        return;
      }
      default:
        send({ error: { code: -32601, message: `Cortex does not handle ${message.method}.` } });
    }
  }

  async chatCompletionAppServerStream(messages, model, { onOutput = null, onEvent = null, signal = null, onProcessStart = null, permissionMode = "full-access", modeNow = undefined, askApproval = null, carriedContext = false, onSteerReady = null } = {}) {
    if (signal?.aborted) {
      throw new InterruptError("Request interrupted.");
    }
    const command = which("codex.cmd") || which("codex");
    if (!command) {
      throw new Error("codex CLI not found in PATH");
    }
    const child = spawnCommand(command, ["app-server"], {
      cwd: this.repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });
    onProcessStart?.(child.pid);
    const output = readline.createInterface({ input: child.stdout });
    let nextRequestId = 1;
    const pending = new Map();
    let stderr = "";
    let threadId = this.sessionId || "";
    let currentTurnId = "";
    let assistantText = "";
    const agentText = new CodexAgentText();
    let lastErrorMessage = "";
    let aborted = false;
    let abortListener = null;
    // Command and file-change items by id: approval requests only carry the
    // item id, the command / diff arrive on item/started.
    const items = new Map();
    // Steps already reported to the activity log, by item id.
    const reportedSteps = new Set();
    const endedSteps = new Map(); // item id -> the item, to tell a repeat from an id used again
    const reportStep = (item) => {
      const id = String(item?.id || "");
      if (!id || reportedSteps.has(id)) return reportedSteps.has(id);
      const step = describeCodexItem(item, this.repoRoot);
      if (!step) return false;
      reportedSteps.add(id);
      onEvent?.("tool_call", { id, ...step, targets: codexTargets(item, { repoRoot: this.repoRoot }) });
      return true;
    };
    const policy = codexPolicy(permissionMode);
    const reasoningEffort = this.cliReasoningEffort(model);
    const turnSettings = {
      model: this.cliModelName(model),
      approvalPolicy: policy.approvalPolicy,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };

    // Messages given to the running turn that Codex hasn't read yet.
    const unread = new Map();
    const userInput = (text) => [{ type: "text", text, text_elements: [] }];
    let finished = false;

    const sendRequest = (method, params, timeoutMs = 20000) =>
      new Promise((resolve, reject) => {
        const id = nextRequestId;
        nextRequestId += 1;
        const timeout = setTimeout(() => {
          pending.delete(String(id));
          reject(new Error(`Timed out waiting for ${method}.`));
        }, timeoutMs);
        pending.set(String(id), { resolve, reject, timeout, method });
        this.writeAppServerMessage(child, { id, method, params });
      });

    const settlePendingWithError = (error) => {
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.reject(error);
      }
      pending.clear();
    };

    const finishTurn = new Promise((resolve, reject) => {
      output.on("line", (line) => {
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return;
        }

        // Server -> client request (has both an id and a method).
        if (message.id !== undefined && message.method) {
          void this.answerServerRequest(child, message, { askApproval, items, permissionMode: normalizePermissionMode(permissionMode), modeNow });
          return;
        }

        if (message.id !== undefined) {
          const request = pending.get(String(message.id));
          if (!request) {
            return;
          }
          clearTimeout(request.timeout);
          pending.delete(String(message.id));
          if (message.error?.message) {
            request.reject(new Error(String(message.error.message)));
            return;
          }
          request.resolve(message.result);
          return;
        }

        if (message.method === "thread/started") {
          threadId = String(message.params?.thread?.id || threadId || "");
          return;
        }
        if (message.method === "turn/started") {
          currentTurnId = String(message.params?.turn?.id || currentTurnId || "");
          return;
        }
        if (message.params?.item?.type === "userMessage") {
          unread.delete(String(message.params.item.clientId || message.params.item.clientUserMessageId || ""));
          return;
        }
        if (message.method === "item/started" || message.method === "item/updated") {
          const item = message.params?.item;
          if (item?.id && (item.type === "commandExecution" || item.type === "fileChange")) {
            items.set(String(item.id), item);
          }
          if (message.method === "item/started") reportStep(item);
          return;
        }
        if (message.method === "item/completed" && message.params?.item?.type !== "agentMessage") {
          // A step finished: report it (and its start, if item/started was
          // missed) so the activity log and the audit see it.
          const item = message.params?.item;
          const said = JSON.stringify(item || null);
          if (!reportedSteps.has(String(item?.id)) && endedSteps.get(String(item?.id)) === said) return;
          if (reportStep(item)) {
            reportedSteps.delete(String(item.id));
            endedSteps.set(String(item.id), said);
            onEvent?.("tool_result", { id: String(item.id), ...codexItemResult(item), targets: codexTargets(item, { repoRoot: this.repoRoot }) });
          }
          return;
        }
        if (message.method === "item/agentMessage/delta") {
          const delta = String(message.params?.delta || "");
          if (delta) {
            const text = agentText.add(String(message.params?.itemId || ""), delta);
            assistantText = agentText.text;
            onOutput?.(text);
          }
          return;
        }
        if (message.method === "item/completed" && message.params?.item?.type === "agentMessage") {
          // A message that never streamed (no deltas) still belongs in the reply.
          const added = agentText.complete(String(message.params?.item?.id || ""), String(message.params?.item?.text || ""));
          assistantText = agentText.text;
          if (added) onOutput?.(added);
          return;
        }
        if (message.method === "error") {
          lastErrorMessage = codexErrorText(message.params?.error) || lastErrorMessage;
          return;
        }
        if (message.method === "turn/completed") {
          const status = String(message.params?.turn?.status || "completed");
          if (status !== "completed") {
            const detail = codexErrorText(message.params?.turn?.error) || lastErrorMessage;
            reject(new Error(detail ? `Codex: ${detail}` : `Codex turn failed with status: ${status}`));
            return;
          }
          if (unread.size) {
            // It ended just as the user added something: carry on with that.
            const text = [...unread.values()].join("\n\n");
            unread.clear();
            sendRequest("turn/start", { threadId, input: userInput(text), ...turnSettings }).catch(reject);
            return;
          }
          finished = true;
          resolve({
            threadId,
            turnId: currentTurnId || String(message.params?.turn?.id || ""),
            assistantText,
          });
        }
      });

      child.once("error", (error) => {
        settlePendingWithError(error);
        reject(error);
      });
      // The app-server exiting before turn/completed always ends the turn
      // (once it has resolved, reject is a no-op). Stopped mid-reply used to
      // fall through here when some text had already streamed, and the
      // request then waited forever.
      child.once("exit", (code, signal) => {
        const error = aborted
          ? new InterruptError("Request interrupted.", assistantText)
          : new Error(stderr.trim() || `codex app-server exited before the turn finished (code=${code ?? "null"}, signal=${signal ?? "null"}).`);
        settlePendingWithError(error);
        reject(error);
      });
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    if (signal) {
      abortListener = () => {
        aborted = true;
        if (!child.killed) {
          this.killChild(child);
        }
      };
      signal.addEventListener("abort", abortListener, { once: true });
    }

    try {
      await sendRequest("initialize", buildCodexInitializeParams());
      this.writeAppServerMessage(child, { method: "initialized" });

      const threadStartParams = {
        approvalPolicy: policy.approvalPolicy,
        // Approval requests come to this client, never to Codex's own reviewer.
        approvalsReviewer: "user",
        sandbox: policy.sandbox,
        cwd: this.repoRoot,
        model: this.cliModelName(model),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        experimentalRawEvents: false,
      };

      let threadResponse;
      if (this.sessionMode === "resume_id" && this.sessionId) {
        try {
          threadResponse = await sendRequest("thread/resume", {
            ...threadStartParams,
            threadId: this.sessionId,
          });
        } catch {
          this.sessionId = "";
          this.sessionMode = "fresh";
          threadResponse = await sendRequest("thread/start", threadStartParams);
        }
      } else {
        threadResponse = await sendRequest("thread/start", threadStartParams);
      }

      threadId =
        String(threadResponse?.thread?.id || threadResponse?.threadId || threadId || "").trim();
      if (!threadId) {
        throw new Error("Codex thread start did not return a thread id.");
      }

      await sendRequest("turn/start", {
        threadId,
        input: userInput(this.sessionMode === "resume_id" && this.sessionId
          ? latestUserMessage(messages)
          : buildCompactPrompt(messages, { keep: carriedContext ? Infinity : 8 })),
        ...turnSettings,
      });
      onSteerReady?.(async (text) => {
        if (finished || !currentTurnId) return false;
        const clientUserMessageId = crypto.randomUUID();
        // Noted first: Codex can read it before it answers this request.
        unread.set(clientUserMessageId, text);
        try {
          await sendRequest("turn/steer", { threadId, expectedTurnId: currentTurnId, clientUserMessageId, input: userInput(text) });
          return true;
        } catch {
          // False if the turn ended meanwhile and took the message with it.
          return !unread.delete(clientUserMessageId);
        }
      });

      const result = await Promise.race([
        finishTurn,
        new Promise((_resolve, reject) =>
          setTimeout(
            () => reject(new InterruptError(aborted ? "Request timed out after abort." : "Request timed out.", assistantText)),
            aborted ? CLI_ABORT_SETTLE_MS : CLI_TURN_TIMEOUT_MS,
          )
        ),
      ]);
      this.sessionId = String(result.threadId || threadId || "").trim();
      this.sessionMode = this.sessionId ? "resume_id" : "fresh";
      return String(result.assistantText || "(No response from codex.)");
    } finally {
      finished = true;
      settlePendingWithError(new Error("Codex has stopped."));
      if (signal && abortListener) {
        signal.removeEventListener("abort", abortListener);
      }
      output.removeAllListeners();
      output.close();
      child.removeAllListeners();
      if (!child.killed) {
        this.killChild(child);
      }
    }
  }

  async chatCompletionStreamRaw(messages, model, options = {}) {
    return this.chatCompletionAppServerStream(messages, model, options);
  }

  async chatCompletion(messages, model, options = {}) {
    return this.chatCompletionStreamRaw(messages, model, options);
  }

  async chatWithTools(messages, model, _tools, options = {}) {
    return [await this.chatCompletion(messages, model, options), null, null];
  }
}

// ── Antigravity CLI (agy) ────────────────────────────────────────────────
// Replaced Gemini CLI. Runs `agy -p` in print mode with NDJSON in and out:
//   stdin   {"event":"user","message":{"role":"user","content":"..."}}
//   stdout  {"event":"init","conversation_id":...,"init":{model,cwd,tools,permission_mode}}
//           {"event":"step_update","step_update":{conversation_id,step_index,state,step_type,...}}
//             step_type "agent_response": text_delta (state ACTIVE/DONE)
//             step_type "tool": tool_name, tool_info {name, parameters, output | error}
//                               (state ACTIVE, then DONE or ERROR)
//           {"event":"result","result":{conversation_id,status,response,error?,denied_actions?,finished_reason?}}
// Samples: tests/fixtures/agy. Resume is --conversation <id>; an unknown id
// makes agy warn on stderr and start a new conversation.

const AGY_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const AGY_EFFORT_LABEL = /^(.*?)\s*\((minimal|low|medium|high|extra high|xhigh|max)\)$/i;

/**
 * Parses `agy models` output ("<id>\t<label>" per line). Effort variants
 * ("gemini-3.8-flash-high" / "Gemini 3.8 Flash (High)") share a `base` so the
 * picker can group them like Codex. Returns
 * [{ model, displayName, base, effort }].
 */
function parseAgyModels(text) {
  const entries = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const [rawId, ...rest] = line.split("\t");
    const model = String(rawId || "").trim();
    if (!model || !rest.length || /\s/.test(model)) continue;
    const label = rest.join(" ").trim() || model;
    const idMatch = model.match(new RegExp(`^(.+)-(${AGY_EFFORTS.join("|")})$`));
    const labelMatch = label.match(AGY_EFFORT_LABEL);
    if (idMatch && labelMatch) {
      entries.push({ model, displayName: labelMatch[1].trim(), base: idMatch[1], effort: idMatch[2] });
    } else {
      entries.push({ model, displayName: label, base: model, effort: null });
    }
  }
  return entries;
}

/**
 * Follows one agy stream-json run. Calls onText(delta) for reply text (with a
 * paragraph break between separate agent responses), onToolCall / onToolResult
 * for tool steps, and keeps the conversation id and the final result.
 */
class AgyStreamParser {
  constructor({ onText = null, onToolCall = null, onToolResult = null } = {}) {
    this.onText = onText;
    this.onToolCall = onToolCall;
    this.onToolResult = onToolResult;
    this.conversationId = "";
    this.text = "";
    this.result = null;
    this.responses = []; // one for each user message
    this.lastTextStep = null;
    this.startedTools = new Set();
    this.endedTools = new Map(); // step -> what it was, to tell a repeat from a number used again
  }

  emitText(delta) {
    if (!delta) return;
    this.text += delta;
    this.onText?.(delta);
  }

  push(event) {
    if (!event || typeof event !== "object") return;
    if (event.event === "init") {
      this.conversationId = String(event.conversation_id || this.conversationId || "");
      return;
    }
    if (event.event === "result") {
      // One result per user message; a later one must not hide what the first was denied.
      const denied = this.result?.denied_actions;
      this.result = event.result && typeof event.result === "object" ? event.result : {};
      if (Array.isArray(denied)) this.result = { ...this.result, denied_actions: [...denied, ...(this.result.denied_actions || [])] };
      this.responses.push(String(this.result.response || "").trim());
      this.conversationId = String(this.result.conversation_id || this.conversationId || "");
      return;
    }
    if (event.event !== "step_update") return;
    const step = event.step_update || {};
    if (!this.conversationId && step.conversation_id) this.conversationId = String(step.conversation_id);
    if (step.step_type === "agent_response") {
      const delta = String(step.text_delta || "");
      if (!delta) return;
      if (this.lastTextStep !== step.step_index && this.text.trim()) {
        // A new response after a tool call: start a new paragraph.
        const trimmed = this.text.replace(/[ \t]+$/, "");
        const gap = trimmed.endsWith("\n\n") ? "" : trimmed.endsWith("\n") ? "\n" : "\n\n";
        this.emitText(gap);
      }
      this.lastTextStep = step.step_index;
      this.emitText(delta);
      return;
    }
    if (step.step_type === "tool") {
      const info = step.tool_info || {};
      const id = String(step.step_index ?? "");
      const name = String(step.tool_name || info.name || "tool");
      const args = info.parameters && typeof info.parameters === "object" ? info.parameters : {};
      const ended = step.state === "DONE" || step.state === "ERROR";
      const said = JSON.stringify([name, args]);
      if (ended && !this.startedTools.has(id) && this.endedTools.get(id) === said) return;
      if (!this.startedTools.has(id)) {
        this.startedTools.add(id);
        this.onToolCall?.({ id, name, args });
      }
      if (ended) {
        this.startedTools.delete(id);
        this.endedTools.set(id, said);
      }
      if (step.state === "DONE") {
        this.onToolResult?.({ id, name, ok: true, result: String(info.output || "done") });
      } else if (step.state === "ERROR") {
        this.onToolResult?.({ id, name, ok: false, result: `ERROR: ${String(info.error?.message || "tool failed")}` });
      }
    }
  }

  // The reply: streamed text, or the result's response if nothing streamed.
  finalText() {
    const streamed = this.text.trim();
    return streamed || String(this.result?.response || "").trim();
  }

  // Several messages, several answers: their openings together, then the rest,
  // because a voice call reads out the first paragraph. "" for a single answer.
  joinedAnswer() {
    const answers = this.responses.filter(Boolean).map((text) => text.split(/\n\s*\n/));
    if (answers.length < 2) return "";
    return [answers.map(([opening]) => opening.replace(/\s*\n\s*/g, " ")).join(" "), ...answers.flatMap(([, ...rest]) => rest)].join("\n\n");
  }

  deniedActions() {
    const list = Array.isArray(this.result?.denied_actions) ? this.result.denied_actions : [];
    return list.map((item) => String(item?.display_name || item?.action || "")).filter(Boolean);
  }
}

// One `agy -p` error line: the structured AGY_ERROR JSON, an "error:" line,
// or the last non-empty stderr line.
function agyErrorText(stderr) {
  const lines = String(stderr || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const structured = lines.find((line) => line.startsWith("AGY_ERROR:"));
  if (structured) {
    try {
      const parsed = JSON.parse(structured.slice("AGY_ERROR:".length));
      return String(parsed?.message || parsed?.error || structured);
    } catch {
      return structured;
    }
  }
  const marked = lines.find((line) => /^error:/i.test(line));
  return (marked || lines.at(-1) || "").replace(/^error:\s*/i, "");
}

class AgyCliProvider {
  constructor(repoRoot) {
    this.repoRoot = path.resolve(repoRoot);
    this.takesMessagesWhileWorking = true;
    this.sessionId = "";
    this.sessionMode = "fresh";
    this._available = null;
    // Live `agy models` list ([{ model, displayName, base, effort }]) once known.
    this.models = null;
    // Whether agy has been seen loading Cortex's hook from an added workspace.
    // An object, so a turn working on a copy of this provider still shares it.
    this._hook = { verified: false };
  }

  setRepoRoot(repoRoot) {
    const resolved = path.resolve(repoRoot);
    if (resolved !== this.repoRoot) {
      this.sessionId = "";
      this.sessionMode = "fresh";
    }
    this.repoRoot = resolved;
  }

  resolveCli() {
    return which("agy.exe") || which("agy.cmd") || which("agy");
  }

  get available() {
    if (this._available === null) {
      this._available = Boolean(this.resolveCli());
    }
    return this._available;
  }

  get connected() {
    return this.available;
  }

  // The --model value for a Cortex id, or "" to let agy pick its default
  // (agy:default, or a model agy no longer lists).
  cliModelName(model) {
    const value = String(model || "");
    const id = value.startsWith("agy:") ? value.slice("agy:".length) : value;
    if (!id || id === "default") return "";
    if (Array.isArray(this.models) && this.models.length && !this.models.some((entry) => entry.model === id)) {
      return "";
    }
    return id;
  }

  // Runs agy to completion and returns { code, stdout, stderr } (code null on
  // timeout). For short subcommands such as `agy models`.
  _runQuick(args, { timeoutMs = 30000, env = {} } = {}) {
    const cli = this.resolveCli();
    if (!cli) return Promise.resolve(null);
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let child;
      try {
        child = spawnCommand(cli, args, { cwd: this.repoRoot, stdio: ["ignore", "pipe", "pipe"], env });
      } catch {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => {
        platform.killProcessTree(child);
        resolve({ code: null, stdout, stderr });
      }, timeoutMs);
      child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.once("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  }

  /**
   * Asks `agy models` which models this account can use. Returns the parsed
   * list (see parseAgyModels) or null when agy is missing, signed out or
   * slow. Keeps the list for cliModelName.
   */
  async listModels({ timeoutMs = 30000 } = {}) {
    const result = await this._runQuick(["models"], { timeoutMs });
    if (!result || result.code !== 0) return null;
    const models = parseAgyModels(result.stdout);
    if (!models.length) return null;
    this.models = models;
    return models;
  }

  // Checks once that agy loads hooks from an added workspace (asking `/hooks`
  // costs no model turn). Without that check a Supervised turn would run
  // approved-by-rule commands with nobody asking.
  async verifyHook(hook) {
    if (this._hook.verified) return true;
    const result = await this._runQuick(
      ["-p", "/hooks", "--output-format", "json", "--add-dir", hook.dir],
      { timeoutMs: 30000, env: hook.env },
    );
    let hooks = [];
    try {
      hooks = JSON.parse(String(result?.stdout || "").trim())?.command?.data?.hooks || [];
    } catch {
      hooks = [];
    }
    const hookDir = path.resolve(hook.dir).toLowerCase();
    this._hook.verified = hooks.some((entry) => entry?.enabled !== false
      && path.resolve(String(entry?.source || "")).toLowerCase().startsWith(hookDir));
    return this._hook.verified;
  }

  buildArgs(model, { permission = agyPermissionConfig("full-access"), hookDir = "" } = {}) {
    const args = [
      "-p", "",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      // A message starting with "/" is the user's text, not an agy command.
      "--disable-slash-commands",
      ...permission.args,
    ];
    if (permission.settings) {
      // Session-only settings; never written to the user's agy config.
      args.push("--settings", JSON.stringify(permission.settings));
    }
    if (hookDir) {
      args.push("--add-dir", hookDir);
    }
    if (this.sessionMode === "resume_id" && this.sessionId) {
      args.push("--conversation", this.sessionId);
    }
    const cliModel = this.cliModelName(model);
    if (cliModel) {
      args.push("--model", cliModel);
    }
    return args;
  }

  async chatCompletionStreamRaw(messages, model, options = {}) {
    const { signal = null, permissionMode = "full-access", approvalBridge = null, onNotice = null } = options;
    if (signal?.aborted) {
      throw new InterruptError("Request interrupted.");
    }
    const cli = this.resolveCli();
    if (!cli) {
      throw new Error("agy CLI not found in PATH");
    }
    const mode = normalizePermissionMode(permissionMode);
    const wantsHook = (mode === "supervised" || mode === "auto-accept-edits")
      && Boolean(approvalBridge?.url && approvalBridge?.token);
    let hook = null;
    if (wantsHook) {
      try {
        hook = writeAgyHookWorkspace({ url: approvalBridge.url, token: approvalBridge.token, repoRoot: this.repoRoot });
        if (!(await this.verifyHook(hook))) {
          hook.cleanup();
          hook = null;
        }
      } catch {
        hook?.cleanup();
        hook = null;
      }
      if (!hook) onNotice?.(agyFallbackNote(mode));
    }
    try {
      approvalBridge?.onWorkspace?.(hook?.dir || "");
      const permission = agyPermissionConfig(mode, { hook: Boolean(hook) });
      return await this._runAgy(cli, messages, model, options, { permission, hook });
    } finally {
      hook?.cleanup();
    }
  }

  async _runAgy(cli, messages, model, options, { permission, hook, retried = false }) {
    const { onOutput = null, onEvent = null, signal = null, onProcessStart = null, onSteerReady = null } = options;
    const resuming = this.sessionMode === "resume_id" && Boolean(this.sessionId);
    const prompt = resuming
      ? latestUserMessage(messages)
      : buildCompactPrompt(messages, {
        head: [
          "You are running inside Cortex in non-interactive print mode.",
          `Work in ${this.repoRoot}.`,
          "Return the final answer to the user's request.",
        ].join("\n"),
        keep: options.carriedContext ? Infinity : 8,
      });
    const child = spawnCommand(cli, this.buildArgs(model, { permission, hookDir: hook?.dir || "" }), {
      cwd: this.repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
      env: hook ? hook.env : {},
    });
    onProcessStart?.(child.pid);
    const input = openCliInput(child, (text) => ({ event: "user", message: { role: "user", content: text } }));
    input.send(prompt);

    let stderr = "";
    let aborted = false;
    let staleResume = false;
    let abortListener = null;
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    if (signal) {
      abortListener = () => {
        aborted = true;
        platform.killProcessTree(child);
      };
      signal.addEventListener("abort", abortListener, { once: true });
    }
    const parser = new AgyStreamParser({
      onText: (delta) => onOutput?.(delta),
      onToolCall: ({ id, name, args }) => onEvent?.("tool_call", { id, name, args, ...describeAgyTool(name, args, this.repoRoot), targets: agyTargets(name, args, { repoRoot: this.repoRoot }) }),
      onToolResult: ({ id, name, ok, result }) => onEvent?.("tool_result", { id, name, ok, result, change: null }),
    });
    const closed = new Promise((resolve) => child.once("close", resolve));
    const stream = readline.createInterface({ input: child.stdout });
    try {
      for await (const line of stream) {
        const trimmed = String(line || "").trim();
        if (!trimmed) continue;
        let event;
        try {
          event = JSON.parse(trimmed);
        } catch {
          continue;
        }
        parser.push(event);
        // A stale --conversation id: agy starts a new conversation instead.
        // Stop before the model runs and retry with the full context.
        if (event.event === "init" && resuming && parser.conversationId && parser.conversationId !== this.sessionId) {
          staleResume = true;
          input.close();
          platform.killProcessTree(child);
          break;
        }
        if (event.event === "init") onSteerReady?.(async (text) => input.send(text));
        if (event.event === "result") input.close();
      }
      let settleTimer = null;
      const exitCode = await Promise.race([
        closed,
        new Promise((resolve) => {
          settleTimer = setTimeout(() => resolve(null), aborted || staleResume ? CLI_ABORT_SETTLE_MS : CLI_TURN_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(settleTimer);
      if (aborted) {
        throw new InterruptError("Request interrupted.", parser.text);
      }
      if (staleResume && !retried) {
        this.sessionId = "";
        this.sessionMode = "fresh";
        return this._runAgy(cli, messages, model, options, { permission, hook, retried: true });
      }
      if (parser.conversationId) {
        this.sessionId = parser.conversationId;
        this.sessionMode = "resume_id";
      }
      const status = String(parser.result?.status || "");
      if (exitCode !== 0 || status === "ERROR") {
        const detail = String(parser.result?.error || "").trim() || agyErrorText(stderr) || `exit code ${exitCode}`;
        throw new Error(`agy CLI failed: ${detail}`);
      }
      const joined = parser.joinedAnswer();
      if (joined) options.onFinalAnswer?.(joined);
      let text = parser.finalText();
      const denied = parser.deniedActions();
      if (denied.length) {
        const note = `Antigravity was not allowed to: ${[...new Set(denied)].join(", ")} (blocked by this chat's permission mode).`;
        const addition = text ? `\n\n_${note}_` : note;
        onOutput?.(addition);
        text = `${text}${addition}`;
      }
      return text || "(No response from Antigravity.)";
    } finally {
      if (signal && abortListener) {
        signal.removeEventListener("abort", abortListener);
      }
      stream.removeAllListeners();
      stream.close();
    }
  }

  async chatCompletion(messages, model, options = {}) {
    return this.chatCompletionStreamRaw(messages, model, options);
  }

  async chatWithTools(messages, model, _tools, options = {}) {
    return [await this.chatCompletion(messages, model, options), null, null];
  }
}

// How long an approval card may stay open.
const CLAUDE_ASK_MS = 15 * 60 * 1000;

class ClaudeCliProvider {
  constructor(repoRoot) {
    this.repoRoot = path.resolve(repoRoot);
    this.takesMessagesWhileWorking = true;
    this.sessionId = "";
    this.sessionMode = "fresh";
    this._available = null;
    // Shared by every turn's copy of this provider.
    this.live = new ClaudeLive();
  }

  setRepoRoot(repoRoot) {
    const resolved = path.resolve(repoRoot);
    if (resolved !== this.repoRoot) {
      this.sessionId = "";
      this.sessionMode = "fresh";
    }
    this.repoRoot = resolved;
  }

  resolveCli() {
    const shim =
      which("claude.cmd")
      || which("claude.ps1")
      || which("claude");
    if (!shim) {
      return null;
    }
    const basedir = path.dirname(shim);
    const cliJs = path.join(basedir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    const node = which("node");
    if (node && require("node:fs").existsSync(cliJs)) {
      // Full path (node.exe on Windows) so it is spawned directly, not via cmd.exe.
      return { command: node, argsPrefix: [cliJs] };
    }
    return { command: shim, argsPrefix: [] };
  }

  get available() {
    if (this._available === null) {
      this._available = Boolean(this.resolveCli());
    }
    return this._available;
  }

  get connected() {
    return this.available;
  }

  cliModelName(model) {
    if (!String(model || "").startsWith("claude:")) {
      return model;
    }
    const raw = String(model).split(":", 2)[1];
    if (raw === "sonnet") return "sonnet";
    if (raw === "opus") return "opus";
    if (raw === "haiku") return "haiku";
    return raw;
  }

  cliEffort(model) {
    const effort = String(model || "").startsWith("claude:") ? String(model).split(":")[2] : "";
    return CLAUDE_EFFORTS.includes(effort) ? effort : "";
  }

  extractEventText(event) {
    // A sub-agent's messages carry the id of the call that started it. They go
    // to the agent, which answers in its own words; "user" events are prompts
    // and tool results.
    if (event?.parent_tool_use_id || event?.type === "user") return "";
    const assistantParts = Array.isArray(event?.message?.content)
      ? event.message.content
      : Array.isArray(event?.content)
        ? event.content
        : [];
    const assistantText = assistantParts
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && part.type === "text") return String(part.text || "");
        return "";
      })
      .join("");
    if (assistantText) return assistantText;
    return String(event?.delta?.text ?? event?.text ?? event?.completion ?? event?.result ?? "");
  }

  // `asks`: permission questions come back on the CLI's own pipe and Cortex
  // answers them; without it they are refused. `mcpConfig` is for a Claude too
  // old for that: it asks an MCP server, and starts slower because it then waits
  // for every MCP server the user has.
  buildArgs(model, { permissionMode = "full-access", asks = false, settings = "", mcpConfig = "" } = {}) {
    const args = [
      "--print",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      // The reply as it is written, not only each message once it is whole.
      "--include-partial-messages",
    ];

    // Restrict Claude Code's native tools to the active repo directory only.
    // --add-dir tells Claude Code that this is the only filesystem path its
    // Read/Write/Edit/Bash tools are permitted to access. Without this flag,
    // Bash can `cd` anywhere and Read can open any file on the system.
    args.push("--add-dir", this.repoRoot);

    // Full access: skip permissions except risky shell commands, which ask
    // (Bash still confined to repoRoot via --add-dir). Read-only: reads and
    // searches only. Supervised / auto-accept edits: everything else goes
    // through the approval prompt tool.
    args.push(...claudePermissionArgs(permissionMode, { promptTool: asks && mcpConfig ? CLAUDE_APPROVAL_SERVER_TOOL : asks, settingsPath: settings }));
    if (mcpConfig) args.push("--mcp-config", mcpConfig);
    // The approval card can't answer a multiple-choice question.
    if (asks) args.push("--disallowedTools", "AskUserQuestion");
    args.push("--replay-user-messages");
    if (this.sessionMode === "resume_id" && this.sessionId) {
      args.push("--resume", this.sessionId);
    }
    const cliModel = this.cliModelName(model);
    if (cliModel) {
      args.push("--model", cliModel);
    }
    const effort = this.cliEffort(model);
    if (effort) args.push("--effort", effort);
    return args;
  }

  // What this turn's `claude` is started with. `asks` needs someone to answer.
  // `pipe` false is for a Claude too old for its pipe, and `mcpConfig` its way to ask.
  launch(model, { permissionMode = "full-access", askApproval = null, pipe = true, mcpConfig = "" } = {}) {
    const entry = this.resolveCli();
    if (!entry) throw new Error("claude CLI not found in PATH");
    const mode = normalizePermissionMode(permissionMode);
    const asks = typeof askApproval === "function" && mode !== "read-only" && (pipe || Boolean(mcpConfig));
    // Full access: every shell call asks Cortex, which only shows risky ones;
    // with nobody to ask, Claude's own risky-pattern rules decline. The other
    // modes get the risky patterns and may read this project's earlier chats.
    const settings = mode === "full-access" ? JSON.stringify(asks ? claudeShellAskSettings() : claudeRiskyAskSettings()) : JSON.stringify(claudeTurnSettings(this.repoRoot));
    const env = {
      // Claude says when it is idle: that is when a turn is over (claudeLive.js).
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
      ...(mcpConfig ? { MCP_TOOL_TIMEOUT: String(CLAUDE_ASK_MS) } : {}),
      // This variable outranks --effort, so one set on the PC would win over
      // the level picked here.
      ...(process.env.CLAUDE_CODE_EFFORT_LEVEL && this.cliEffort(model) ? { CLAUDE_CODE_EFFORT_LEVEL: this.cliEffort(model) } : {}),
    };
    const sessionId = this.sessionMode === "resume_id" ? this.sessionId : "";
    const args = (resume) => {
      const copy = Object.create(this);
      Object.assign(copy, { sessionId: resume, sessionMode: resume ? "resume_id" : "fresh" });
      return [...entry.argsPrefix, ...copy.buildArgs(model, { permissionMode: mode, asks, settings, mcpConfig })];
    };
    return {
      sessionId,
      pipe,
      repoRoot: this.repoRoot,
      signature: ClaudeLive.signature({ command: entry.command, args: args(""), repoRoot: this.repoRoot, env }),
      start: () => spawnCommand(entry.command, args(sessionId), { cwd: this.repoRoot, stdio: ["pipe", "pipe", "pipe"], env }),
    };
  }

  // Which CLI file is used, and which build of it.
  cliStamp() {
    const { command = "", argsPrefix = [] } = this.resolveCli() || {};
    const file = argsPrefix[0] || command;
    // An npm install is replaced behind its launcher.
    return [file, stamp(file), stamp(path.join(path.dirname(command), "node_modules", "@anthropic-ai", "claude-code", "package.json"))].join("|");
  }

  // One turn with a Claude that Cortex can't ask on its pipe.
  async _withApprovalServer(messages, model, options) {
    // It lets a project's own hooks answer in place of the person.
    if (projectAnswersQuestions(this.repoRoot)) {
      throw new Error("This project has Claude hooks that could approve things in your place, and this version of Claude Code gives Cortex no way to ask you first. Run `claude update` (2.1.341 or later) and send the message again.");
    }
    options.onNoGate?.();
    const { askApproval = null, openBridge = null, permissionMode } = options;
    const refused = new Set();
    let files = null;
    try {
      if (askApproval && openBridge && normalizePermissionMode(permissionMode) !== "read-only") {
        files = writeClaudeMcpConfig(openBridge(async (toolName, input, id) => {
          const answer = await askOrDecline(askApproval, claudeToolSummary(toolName, input));
          if (answer?.decision !== "approve" && id) {
            refused.add(id);
            options.onEvent?.("tool_result", { id, ok: false, status: "declined" });
          }
          return answer;
        }));
      }
      return await this.chatCompletionStreamRaw(messages, model, { ...options, pipe: false, mcpConfig: files?.configPath || "", refused });
    } finally {
      files?.cleanup();
    }
  }

  // Starts the process for a chat before its message is sent. Costs no tokens.
  async warm(key, model, options = {}) {
    const launch = this.launch(model, options);
    this.live.keep(key, await this.live.take(key, launch));
  }

  async chatCompletionStreamRaw(messages, model, options = {}) {
    const { signal = null, chatId = "", keepReady = false, instructionsChanged = true, unread = 1 } = options;
    if (signal?.aborted) {
      throw new InterruptError("Request interrupted.");
    }
    const pipe = options.pipe !== false;
    if (pipe && this.live.tooOld.has(this.cliStamp())) return this._withApprovalServer(messages, model, options);
    const launch = this.launch(model, options);
    const live = await this.live.take(chatId, { ...launch, spare: `new:${this.repoRoot}` });
    // A resumed session has the conversation already: sending it again would
    // put a second copy in the session with every message.
    const news = messages.filter((message) => message.role !== "system").slice(-unread);
    if (instructionsChanged) news.unshift(...messages.filter((message) => message.role === "system"));
    const prompt = launch.sessionId ? buildCompactPrompt(news, { keep: Infinity }) : buildCompactPrompt(messages, {
      head: [
        "You are running in non-interactive print mode.",
        "Return only the final answer to the user's request.",
        "Do not output planning or tool chatter.",
      ].join("\n"),
      keep: options.carriedContext ? Infinity : 8,
    });
    try {
      return await this._runTurn(live, prompt, messages, model, options, launch);
    } catch (error) {
      if (error?.code !== "NO_PIPE") throw error;
      // It was given nothing to do yet.
      if (error.old) this.live.tooOld.add(this.cliStamp());
    } finally {
      if (keepReady && chatId && !live.dead && !signal?.aborted) this.live.keep(chatId, live);
      else void this.live.end(chatId, live);
    }
    return this._withApprovalServer(messages, model, options);
  }

  // Tool steps in one stream-json event: tool_use blocks in assistant
  // messages start a step, tool_result blocks in the next user message end it.
  // A step in `refused` never ran, so it ends as declined, whatever Claude says.
  // `onResult(id)` hears that a call is over, so its id may be used again, and
  // returns what ran if it knows better than the first event.
  reportClaudeSteps(event, onEvent, refused = new Set(), onResult = null) {
    if (!onEvent || (event?.type !== "assistant" && event?.type !== "user")) return;
    const parts = Array.isArray(event?.message?.content) ? event.message.content : [];
    const from = { subAgent: Boolean(event.parent_tool_use_id) };
    for (const part of parts) {
      if (part?.type === "tool_use" && part.id) {
        onEvent("tool_call", { id: String(part.id), name: String(part.name || ""), ...describeClaudeTool(part.name, part.input, this.repoRoot), targets: claudeTargets(part.name, part.input, { repoRoot: this.repoRoot }) }, from);
        if (refused.has(part.id)) onEvent("tool_result", { id: part.id, ok: false, status: "declined" }, from);
      } else if (part?.type === "tool_result" && part.tool_use_id) {
        const ran = onResult?.(part.tool_use_id);
        const targets = ran ? claudeTargets(ran.tool, ran.input, { repoRoot: this.repoRoot, cwd: ran.cwd, result: parts.length === 1 ? event.tool_use_result : null }) : null;
        if (!refused.delete(part.tool_use_id)) onEvent("tool_result", { id: String(part.tool_use_id), ok: part.is_error !== true, ...(targets ? { targets } : {}) }, from);
      }
    }
  }

  async _runTurn(live, prompt, messages, model, options, launch) {
    const { onOutput = null, onReplace = null, onEvent = null, signal = null, onProcessStart = null, onFinalAnswer = null, onSteerReady = null, onAnswerDone = null, askApproval = null } = options;
    onProcessStart?.(live.child.pid);
    const reply = new ClaudeReplyText({ onText: onOutput, onReplace });
    let cliErrorMessage = "";
    let lostSession = false;
    let worked = false;
    // Said at once: when Stop closes the card, Claude is gone before it can
    // report the step, and an unreported command is taken for one that ran.
    const refused = options.refused || new Set();
    const onRefused = (id) => {
      refused.add(id);
      onEvent?.("tool_result", { id, ok: false, status: "declined" });
    };
    const onAbort = () => live.kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const mode = normalizePermissionMode(options.permissionMode);
    const gate = new ClaudeGate({
      mode: options.modeNow || (() => mode),
      repoRoot: this.repoRoot,
      onRefused,
      // A hook rewrote a command: the audit names the one that runs.
      onChanged: (id, tool, input) => onEvent?.("tool_call", { id, name: tool, changed: true, ...describeClaudeTool(tool, input, this.repoRoot) }),
      ask: (toolName, input, { signal: withdrawn, cwd = "", refuse = "" }) => askOrDecline(askApproval, { ...claudeToolSummary(toolName, input), cwd, ...(refuse ? { autoDecline: refuse } : {}) }, { signal: withdrawn }),
    });
    try {
      await live.run(prompt, {
        gate,
        onReady: (say) => onSteerReady?.(async (text) => say(text)),
        onEvent: (event) => {
          if (event.isReplay || event.type === "system") return;
          if (event.type === "stream_event") {
            reply.piece(event);
            return;
          }
          this.reportClaudeSteps(event, onEvent, refused, (id) => gate.finish(id));
          if (event.type === "assistant") worked = true;
          // Capture CLI-level errors reported in the result event (e.g. bad --resume ID)
          if (event.type === "result" && event.is_error === true) {
            // Only this field, and only before any work: other errors name a session too (a usage limit).
            lostSession = !worked && /--resume|session/.test(String(event.errors?.[0] || ""));
            cliErrorMessage = String(event.errors?.[0] || event.result || "claude reported an error");
            return;
          }
          const content = event.type === "result" && reply.text ? "" : this.extractEventText(event);
          // Each assistant event is a whole message (text before a tool call,
          // then text after it), so start a new paragraph between them.
          if (content) {
            const assistant = event.type === "assistant";
            // Errors come as a made-up message, or as the result. They only
            // belong in the reply if the run ends well after all.
            const show = assistant && !event.error && event.message?.model !== "<synthetic>";
            reply.whole(content, { paragraph: assistant, show });
            // The last message is the answer; earlier ones narrate the work.
            onFinalAnswer?.(content);
          }
          // The turn can go on for a command left running; the answer is complete.
          if (event.type === "result") onAnswerDone?.();
        },
      });
    } catch (error) {
      if (signal?.aborted) throw new InterruptError("Request interrupted.", reply.partial);
      if (error?.code === "NO_PIPE") throw error;
      cliErrorMessage ||= String(error?.message || error);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
    if (signal?.aborted) throw new InterruptError("Request interrupted.", reply.partial);
    if (cliErrorMessage) {
      // If resume failed with a bad session ID, clear the session and retry fresh.
      if (launch.sessionId && lostSession) {
        this.sessionId = "";
        this.sessionMode = "fresh";
        if (reply.shown) onReplace?.("");
        await this.live.end(options.chatId, live);
        return this.chatCompletionStreamRaw(messages, model, options);
      }
      throw new Error(`claude CLI failed: ${cliErrorMessage.trim()}`);
    }
    this.sessionId = live.sessionId;
    this.sessionMode = "resume_id";
    reply.finish();
    return reply.text || "(No response from Claude.)";
  }

  async chatCompletion(messages, model, options = {}) {
    return this.chatCompletionStreamRaw(messages, model, options);
  }

  async chatWithTools(messages, model, _tools, options = {}) {
    return [await this.chatCompletion(messages, model, options), null, null];
  }
}

class HermesCliProvider {
  constructor(repoRoot) {
    this.repoRoot = path.resolve(repoRoot);
    this.sessionId = "";
    this.sessionMode = "fresh";
    this._available = null;
  }

  setRepoRoot(repoRoot) {
    const resolved = path.resolve(repoRoot);
    if (resolved !== this.repoRoot) {
      this.sessionId = "";
      this.sessionMode = "fresh";
    }
    this.repoRoot = resolved;
  }

  resolveCli() {
    return which("hermes.exe") || which("hermes.cmd") || which("hermes");
  }

  get available() {
    if (this._available === null) {
      this._available = Boolean(this.resolveCli());
    }
    return this._available;
  }

  get connected() {
    return this.available;
  }

  buildArgs(prompt) {
    const args = ["chat", "-Q", "-q", prompt];
    if (this.sessionMode === "resume_id" && this.sessionId) {
      args.push("--resume", this.sessionId);
    }
    return args;
  }

  async chatCompletionStreamRaw(messages, model, { onOutput = null, signal = null, onProcessStart = null, carriedContext = false } = {}) {
    if (signal?.aborted) {
      throw new InterruptError("Request interrupted.");
    }
    const cli = this.resolveCli();
    if (!cli) {
      throw new Error("hermes CLI not found in PATH");
    }
    const prompt = buildCompactPrompt(messages, {
      head: [
        "You are running in non-interactive single-query mode.",
        "Return only the final answer to the user's request.",
      ].join("\n"),
      keep: carriedContext ? Infinity : 8,
    });
    // Spawn the hermes executable directly (not through cmd.exe) so the
    // multi-line prompt survives as a single -q argument; cmd.exe would
    // truncate the command line at the first newline.
    const child = spawnAgent(cli, this.buildArgs(prompt), {
      cwd: this.repoRoot,
      env: buildCleanEnv(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
    });
    onProcessStart?.(child.pid);
    let stdout = "";
    let stderr = "";
    let aborted = false;
    let abortListener = null;
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    if (signal) {
      abortListener = () => {
        aborted = true;
        platform.killProcessTree(child);
      };
      signal.addEventListener("abort", abortListener, { once: true });
    }
    try {
      const exitCode = await Promise.race([
        new Promise((resolve) => child.once("close", resolve)),
        new Promise((resolve) => setTimeout(() => resolve(null), aborted ? CLI_ABORT_SETTLE_MS : CLI_TURN_TIMEOUT_MS)),
      ]);
      // Quiet mode prints the answer to stdout and a "session_id: <id>"
      // line to stderr. Resumed turns prepend an ANSI-colored
      // "↻ Resumed session <id> (...)" banner line — drop it.
      let fullText = stripAnsi(String(stdout || ""))
        .replace(/^\s*↻?\s*Resumed session \S+[^\n]*\n?/, "")
        .trim();
      const sessionMatch = String(stderr || "").match(/session_id:\s*(\S+)/);
      if (sessionMatch) {
        this.sessionId = sessionMatch[1];
        this.sessionMode = "resume_id";
      }
      if (aborted) {
        throw new InterruptError("Request interrupted.", fullText);
      }
      if (exitCode !== 0) {
        // A stale --resume ID can fail the run; clear the session and retry fresh.
        if (this.sessionMode === "resume_id" && this.sessionId) {
          this.sessionId = "";
          this.sessionMode = "fresh";
          return this.chatCompletionStreamRaw(messages, model, { onOutput, signal, onProcessStart });
        }
        throw new Error(`hermes CLI failed: ${(stderr || `exit code ${exitCode}`).trim()}`);
      }
      // hermes -Q only prints the finished answer, so there is nothing to pace.
      if (fullText) onOutput?.(fullText);
      return fullText || "(No response from Hermes.)";
    } finally {
      if (signal && abortListener) {
        signal.removeEventListener("abort", abortListener);
      }
    }
  }

  async chatCompletion(messages, model, options = {}) {
    return this.chatCompletionStreamRaw(messages, model, options);
  }

  async chatWithTools(messages, model, _tools, options = {}) {
    return [await this.chatCompletion(messages, model, options), null, null];
  }
}

module.exports = {
  spawnCommand,
  which,
  CodexProvider,
  AgyCliProvider,
  AgyStreamParser,
  parseAgyModels,
  CodexAgentText,
  ClaudeReplyText,
  ClaudeCliProvider,
  HermesCliProvider,
  InterruptError,
  isInterruptError,
  isApiLimitError,
  toUserFacingProviderError,
  buildCompactPrompt,
};
