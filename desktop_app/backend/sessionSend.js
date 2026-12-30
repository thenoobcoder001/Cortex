const { ProjectChatStore } = require("./chatStore");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { ANDROID_EMULATOR_SYSTEM_PROMPT, DEFAULT_MODEL, resolveModelId } = require("./constants");
const { normalizeMessages, normalizeChanges, nowIso, safeSessionId } = require("./sessionShared");
const { InterruptError, isInterruptError, toUserFacingProviderError } = require("./providers");
const {
  UNKNOWN_CHAT_MODE,
  chatPermissionMode,
  describePermissionMode,
  providerFamily,
  stricterMode,
  resolveRequestPermissionMode,
  supervisedTurnMode,
} = require("./permissionModes");
const { agyToolSummary } = require("./approvalBridge");
const { READ_ONLY, declineMessage, riskLabel, riskyGate } = require("./riskyCommands");
const { gitWarning } = require("./readCommands");
const { tidyProject } = require("./claudeSettings");
const { labelReplies } = require("./contextCarry");
const { notesVersion, projectBrief, projectNotes } = require("./projectContext");
const { ActivityLog } = require("./activity");
const { projectFile } = require("./projectPath");
const { fileSignature } = require("./turnChanges");
const { ActionHold, AloudHold, VOICE_NOTE, finishedOpening, spokenReply, takeAloud, takeCortexAction } = require("./voiceText");

function buildPlanMeta(chatStore, chatId, userPrompt, assistantText) {
  const titleSource = String(userPrompt || "").split(/\r?\n/, 1)[0].trim() || "Implementation Plan";
  const title = titleSource.length > 64 ? `${titleSource.slice(0, 64).trimEnd()}...` : titleSource;
  return chatStore.savePlan(chatId, title, userPrompt, assistantText);
}

// The assistant reply, plus a small summary of the files this turn changed
// (full diffs live in the turn record and load on demand).
// `model` records who wrote it, so a later provider can be told.
// `activity` is the turn's step log (commands, reads, edits), when it had any.
function assistantReply(content, turn, model, activity = null) {
  const reply = { role: "assistant", content, model: String(model || "") };
  if (turn) reply.turnChanges = turn;
  if (activity?.size) reply.activity = activity.end().toJSON();
  return reply;
}

// Every command a CLI agent ran goes in the audit trail, whatever the
// permission mode: approvals only cover the commands that asked. Declined
// commands didn't run (the decline is already audited). Returns the entry's
// sequence number, which the activity log links to.
function auditRanCommand(service, step, { auditMeta, repoRoot, note = "" }) {
  if (!step?.command || step.status === "declined") return null;
  const record = service.recordAuditEntry({
    ...auditMeta,
    source: "agent",
    action: "run_command",
    command: step.command,
    exitCode: Number.isInteger(step.exitCode) ? step.exitCode : null,
    success: step.status !== "failed",
    detail: note || (step.status === "failed" ? "failed" : ""),
  }, repoRoot);
  return Number.isInteger(record?.seq) ? record.seq : null;
}

const fileKey = (file) => (process.platform === "win32" ? String(file).toLowerCase() : String(file));

// Logs the files, pages and MCP tools of a finished step (toolTargets.js). The
// scan after the turn misses files outside the project, in folders such as
// .git and node_modules, and those that are gone by then. `logged` remembers
// the files, so the scan doesn't log them once more.
function auditTargets(service, step, { auditMeta, repoRoot, logged = new Map(), note = "" }) {
  if (step.status === "declined") return null;
  let first = null;
  for (const { action, path: file = "", oldPath = "", newPath = "", detail = "" } of step.targets || []) {
    const success = step.status !== "failed";
    const record = service.recordAuditEntry({
      ...auditMeta,
      source: "agent",
      action,
      path: file,
      oldPath,
      newPath,
      success,
      detail: [detail, note || (success ? "" : "failed")].filter(Boolean).join("; "),
    }, repoRoot);
    if (!record) continue;
    first ??= record.seq;
    if (!success || note || !["create", "write", "edit", "delete", "rename"].includes(action)) continue;
    if (oldPath) logged.set(fileKey(oldPath), "delete");
    if (file || newPath) logged.set(fileKey(newPath || file), action === "delete" ? "delete" : "change");
  }
  return first;
}

// Feeds one provider tool event into the turn's activity log (and, once it is
// finished, the audit). Returns the payload to stream to the UI.
function trackActivityEvent(service, type, { targets, ...payload }, { activity, auditMeta, repoRoot, logged }) {
  if (!activity || (type !== "tool_call" && type !== "tool_result")) return payload;
  if (type === "tool_call") {
    const last = activity.byId.get(String(payload.id || ""))?.at(-1);
    const before = last?.command;
    const step = activity.start({ ...payload, targets });
    // Before it runs: if Cortex or the PC goes down now, the trail still has it.
    // Again when a hook put another command in its place.
    if (step.command && (step !== last || step.command !== before)) {
      service.recordAuditEntry({ ...auditMeta, source: "agent", action: "command_requested", command: step.command }, repoRoot);
    }
    return { ...payload, id: step.id, kind: step.kind, label: step.label };
  }
  const step = activity.finish({ ...payload, targets });
  if (!step) return payload;
  activity.noteFiles(step, (name) => {
    const { full } = projectFile(repoRoot, name);
    return full ? fileSignature(full) : "";
  });
  const auditSeq = auditRanCommand(service, step, { auditMeta, repoRoot }) ?? auditTargets(service, step, { auditMeta, repoRoot, logged });
  if (auditSeq !== null) step.auditSeq = auditSeq;
  return { ...payload, id: step.id, kind: step.kind, label: step.label, status: step.status, exitCode: step.exitCode ?? null, durationMs: step.durationMs, auditSeq: step.auditSeq ?? null };
}

// Steps the CLI started but never reported a result for (an interrupted
// or crashed run) are still audited, marked as such.
function auditUnfinishedSteps(service, { activity, auditMeta, repoRoot }) {
  for (const step of activity?.running() || []) {
    if (!step.command && !step.targets?.length) continue;
    step.status = "unknown";
    const how = { auditMeta, repoRoot, note: "outcome not reported by the agent" };
    const auditSeq = auditRanCommand(service, step, how) ?? auditTargets(service, step, how);
    if (auditSeq !== null) step.auditSeq = auditSeq;
  }
}

async function *drainQueuedEvents(worker, queue, takeWaiter) {
  let queueWaiter = null;
  const notify = () => {
    if (queueWaiter) {
      queueWaiter();
      queueWaiter = null;
    }
  };
  takeWaiter.current = notify;
  try {
    while (!worker.done || queue.length) {
      if (queue.length) {
        yield queue.shift();
        continue;
      }
      await new Promise((resolve) => {
        queueWaiter = resolve;
      });
    }
  } finally {
    takeWaiter.current = null;
  }
}

// What the agent wrote to be heard, ready for the voice; "" when it didn't.
const aloudWords = (answer) => {
  const { aloud } = takeAloud(answer);
  return aloud ? spokenReply(aloud, { mode: "full" }) : "";
};

// `tracking` = { activity, auditMeta, repoRoot } for the activity log and audit.
async function *runCliRequest(provider, messages, model, service, chatId, extraOptions = {}, tracking = {}) {
  const queue = [];
  const waiter = { current: null };
  let cliError = null;
  let finalText = "";
  // Text since the last tool step: the answer, without the narration before it.
  let sinceTool = "";
  let finalAnswer = "";
  const worker = { done: false };
  // Approval requests raised while the CLI runs go out on the same stream.
  const unsubscribe = service.approvalRegistry.subscribe(chatId, (event) => {
    queue.push(service.event(event.type, event));
    waiter.current?.();
  });

  const push = (type, payload) => {
    queue.push(service.event(type, { ...payload, chatId }));
    waiter.current?.();
  };
  tracking.push = push;
  // On a call the last line can be a request to Cortex itself; it is held
  // back so that it never shows up on screen.
  const hold = new ActionHold();
  let aloudHold = new AloudHold();
  // On a call the agent's words for the ear, or else the opening of the
  // answer, are read out as soon as they are there.
  let opening = "";
  const speakOpening = (text) => {
    if (!text || opening || !tracking.onCall?.()) return;
    opening = text;
    push("answer_opening", { spoken: text });
  };
  const job = (async () => {
    try {
      finalText = await provider.chatCompletionStreamRaw(messages, model, {
        ...extraOptions,
        signal: service.requestRegistry.get(chatId)?.controller.signal || null,
        onProcessStart: (pid) => service.requestRegistry.attachProcess(chatId, pid),
        onOutput: (chunk) => {
          if (!chunk) return;
          sinceTool += chunk;
          tracking.said = (tracking.said || "") + chunk;
          const text = hold.push(aloudHold.push(chunk, Boolean(tracking.onCall?.())));
          if (text) push("cli_output", { stream: "stdout", text });
          if (!opening && tracking.onCall?.()) {
            if (sinceTool.includes("</aloud>")) speakOpening(aloudWords(sinceTool));
            else if (!sinceTool.includes("<aloud>")) speakOpening(finishedOpening(sinceTool));
          }
        },
        // What went out was not the reply after all; this is, so far.
        onReplace: (all) => {
          sinceTool = all;
          tracking.said = all;
          hold.rest();
          aloudHold = new AloudHold();
          push("assistant", { text: hold.push(aloudHold.push(all, Boolean(tracking.onCall?.()))) });
        },
        // Tool steps (commands, reads, edits): the activity log and audit.
        onEvent: (type, payload, { subAgent = false } = {}) => {
          // A sub-agent can work while the answer is being written.
          if (!subAgent) {
            sinceTool = "";
            opening = "";
          }
          push(type, trackActivityEvent(service, type, payload, tracking));
        },
        onFinalAnswer: (text) => { finalAnswer = text; },
        // Complete, though the agent has yet to exit: a call needn't wait.
        onAnswerDone: () => {
          const { text } = takeCortexAction(finalAnswer);
          if (text) speakOpening(aloudWords(text) || spokenReply(text));
        },
        // A permission fallback decided at run time (e.g. no approval hook).
        onNotice: (message) => push("status", { phase: "permissions", message }),
      });
      const rest = hold.push(aloudHold.rest()) + hold.rest();
      if (rest && !(tracking.onCall?.() && takeCortexAction(rest).action)) push("cli_output", { stream: "stdout", text: rest });
    } catch (error) {
      cliError = error;
      tracking.heldBack = hold.rest();
    } finally {
      auditUnfinishedSteps(service, tracking);
      worker.done = true;
      waiter.current?.();
    }
  })();

  try {
    for await (const event of drainQueuedEvents(worker, queue, waiter)) {
      yield event;
    }
  } finally {
    unsubscribe();
  }

  await job;
  if (cliError) throw cliError;
  tracking.finalAnswer = String(finalAnswer || sinceTool).trim();
  return finalText;
}

// Answers one tool call from Antigravity's approval hook: reads pass, the
// hook's own folder is refused, everything else goes to an approval card
// (or is auto-approved and audited for repo edits in Auto-accept edits).
async function answerAgyTool(service, bridge, toolName, input, { chatId, repoRoot, modeNow, auditMeta }) {
  const summary = agyToolSummary(toolName, input, { repoRoot, permissionMode: modeNow(), controlDir: bridge.controlDir });
  if (summary.pass) {
    return { decision: "approve", by: summary.by };
  }
  if (summary.block) {
    service.recordAuditEntry({
      ...auditMeta,
      source: "cortex",
      chatId,
      action: "declined",
      success: true,
      detail: `tool ${String(toolName || "")}; ${summary.block}`,
    }, repoRoot);
    return { decision: "decline", by: "cortex" };
  }
  return bridge.ask(summary);
}

function restoreCliSession(provider, storedId) {
  provider.sessionId = safeSessionId(storedId);
  provider.sessionMode = provider.sessionId ? "resume_id" : "fresh";
}

function clearCliSession(provider) {
  provider.sessionId = "";
  provider.sessionMode = "fresh";
}

// The provider object is shared by every chat, so each turn works on its own
// copy: its session id and working folder can't leak into another running chat.
function turnCliEntry(model, service, repoRoot, providerState) {
  const entry = cliProviderEntry(model, service);
  if (!entry) return null;
  const provider = Object.create(entry.provider);
  provider.repoRoot = repoRoot;
  restoreCliSession(provider, providerState[entry.sessionKey]);
  return { ...entry, provider };
}

function cliProviderEntry(model, service) {
  if (model.startsWith("codex:"))      return { provider: service.codexProvider,    sessionKey: "codex_session_id" };
  if (model.startsWith("agy:"))        return { provider: service.agyProvider,       sessionKey: "agy_conversation_id" };
  if (model.startsWith("claude:"))     return { provider: service.claudeProvider,    sessionKey: "claude_session_id" };
  if (model.startsWith("hermes:"))     return { provider: service.hermesProvider,    sessionKey: "hermes_session_id" };
  return null;
}

async function *sendMessageEvents(service, text, { chatId = null, repoRoot = null, model = null, promptPreset = null, toolSafetyMode = null, permissionMode = null, superviseTurn = false, inputMethod = "", by = "desktop" } = {}) {
  const spoken = inputMethod === "voice";
  const message = String(text || "").trim();
  if (!message) {
    throw new Error("Message is required.");
  }

  if (chatId && service.requestRegistry.has(chatId)) {
    throw new Error("This chat is already running a request.");
  }
  if (chatId) await service.requestRegistry.waitForUnwind(chatId);
  if (service.closing) throw new Error("Cortex is closing.");

  const requestRepoRoot = repoRoot ? path.resolve(repoRoot) : service.repoRoot;
  const requestPromptPreset = String(promptPreset || service.promptPreset).trim() || "code";
  const effectivePromptPreset = service.effectivePromptPreset(message, requestPromptPreset);
  const requestChatStore = new ProjectChatStore(requestRepoRoot);
  const existingPayload = chatId ? requestChatStore.loadChat(chatId) : null;
  // Going on as if it were empty would write over what is left of it.
  if (chatId && !existingPayload && fs.existsSync(requestChatStore.chatFile(chatId))) throw new Error(requestChatStore.whyNoChat(chatId));
  const requestModel = resolveModelId(model) || resolveModelId(existingPayload ? service.chatModel(existingPayload).model : service.model) || DEFAULT_MODEL;
  const existingProviderState = existingPayload?.provider_state && typeof existingPayload.provider_state === "object"
    ? { ...existingPayload.provider_state }
    : {};
  const existingPlan = existingPayload?.plan && typeof existingPayload.plan === "object"
    ? { ...existingPayload.plan }
    : null;
  // The chat keeps its own mode; superviseTurn tightens this turn only.
  const chatMode = resolveRequestPermissionMode({
    permissionMode,
    toolSafetyMode,
    stored: existingPayload ? chatPermissionMode(existingPayload) : null,
    // A chat whose file can't be read is not a new one.
    fallback: chatId ? UNKNOWN_CHAT_MODE : service.modeForNewChats(requestRepoRoot),
  });
  const requestPermissionMode = superviseTurn ? supervisedTurnMode(chatMode) : chatMode;
  // A stricter mode picked while the agent works counts at once, a looser one
  // with the next message.
  const modeNow = () => run.applies;
  const provider = service.providerForRequest(requestModel);
  if (!provider) throw new Error("Pick a model for this chat first.");
  if (!provider.connected) {
    throw new Error(`${service.providerNameForModel(requestModel)} is not ready for requests.`);
  }

  let baseMessages = existingPayload ? normalizeMessages(existingPayload.messages) : [];
  let storedChanges = existingPayload ? normalizeChanges(existingPayload.changes) : [];
  const existingModel = existingPayload ? resolveModelId(existingPayload.model) : "";

  const cliEntry = turnCliEntry(requestModel, service, requestRepoRoot, existingProviderState);

  // Codex threads keep the sandbox they started with; start a fresh thread
  // when the permission mode changes so the new mode really applies.
  const storedCodexMode = existingProviderState.codex_permission_mode
    || (existingProviderState.codex_tool_safety_mode
      ? chatPermissionMode({ tool_safety_mode: existingProviderState.codex_tool_safety_mode })
      : "");
  if (requestModel.startsWith("codex:") && cliEntry.provider.sessionId && storedCodexMode !== requestPermissionMode) {
    clearCliSession(cliEntry.provider);
  }

  // When the user switches provider families, start the new provider fresh.
  const switchedFamily = Boolean(existingModel) && service.modelFamily(existingModel) !== service.modelFamily(requestModel);
  if (switchedFamily && cliEntry) clearCliSession(cliEntry.provider);

  // A CLI provider with no session to resume only knows what we hand it:
  // the recent conversation within a budget (the stored chat keeps
  // everything). Replies by other models are labelled with their author.
  const carried = cliEntry && !cliEntry.provider.sessionId && baseMessages.length
    ? service.recentChatContext(baseMessages, service.config.contextCarryMessages ?? 5, undefined, requestChatStore.chatFile(chatId))
    : null;
  const family = providerFamily(requestModel);
  const notes = projectNotes(service.config, requestRepoRoot);
  const startsFresh = !cliEntry?.provider.sessionId;
  const brief = projectBrief({
    repoRoot: requestRepoRoot,
    family,
    notes,
    chatId: chatId || "",
    store: startsFresh && (service.config.contextCarryMessages ?? 5) > 0 ? requestChatStore : null,
  });
  // Claude gets its standing instructions again only when they changed.
  const standing = notesVersion(service.messagesWithContext([], effectivePromptPreset, requestPermissionMode, {
    repoRoot: requestRepoRoot,
    brief: projectBrief({ repoRoot: requestRepoRoot, family, notes }),
  })[0].content);
  // Codex and Antigravity only get the message once their session runs, so
  // notes that changed since go with it.
  const notesNews = !startsFresh && ["codex", "agy"].includes(family) && String(existingProviderState.notes_version || "") !== notesVersion(notes)
    ? `[Cortex: ${notes ? `the user's project notes now say:\n${notes}` : "the user removed their project notes."}]`
    : "";
  const userMessage = { role: "user", content: message };
  // Sent with the message because resumed CLI turns only pass that on.
  const additions = [notesNews, spoken ? VOICE_NOTE : ""].filter(Boolean);
  const providerMessage = additions.length ? { ...userMessage, content: [message, ...additions].join("\n\n") } : userMessage;
  if (spoken) userMessage.inputMethod = "voice";
  const contextForProvider = labelReplies(carried ? [...carried, providerMessage] : [...baseMessages, providerMessage], {
    currentModel: requestModel,
    fallbackModel: switchedFamily ? existingModel : "",
  });

  baseMessages = [...baseMessages, userMessage];
  // What the agent's session may not have: everything since its last finished
  // reply. More than this message only after a turn that was stopped or failed.
  const unread = baseMessages.length - 1 - baseMessages.findLastIndex((entry) => entry.role === "assistant" && !entry.incomplete);
  const shouldCreatePlan = effectivePromptPreset === "plan";

  if (chatId && service.requestRegistry.has(chatId)) {
    throw new Error("This chat is already running a request.");
  }
  if (!chatId) {
    chatId = requestChatStore.createChat(baseMessages, {
      model: requestModel,
      providerState: {},
      changes: storedChanges,
      permissionMode: chatMode,
    });
    if (service.repoRoot === requestRepoRoot && !service.activeChatId) {
      service.activeChatId = chatId;
    }
  } else {
    // A new message means the user is working in this chat again, so a
    // settled chat comes back to the main list.
    try {
      requestChatStore.saveChat(chatId, baseMessages, {
        model: requestModel,
        providerState: existingProviderState,
        changes: storedChanges,
        permissionMode: chatMode,
        plan: existingPlan,
        pickedModel: "",
        unsettle: true,
      });
    } catch (error) {
      throw new Error("Your message was not sent: this chat's file can't be written right now. Another program may have it open (a backup, a sync tool or an editor). Try again in a moment.", { cause: error });
    }
  }

  if (service.repoRoot === requestRepoRoot && service.activeChatId === chatId) {
    service.messages = normalizeMessages(baseMessages);
    service.changes = normalizeChanges(storedChanges);
    service.permissionMode = chatMode;
    service.modeNote = "";
    service.activeChatModel = requestModel;
    service.model = requestModel;
    service.modelNote = "";
  }

  // A mode that came with the message, instead of from the menu. The window
  // sends the mode of a new chat too, a phone only when it was picked there.
  const modeBefore = existingPayload ? chatPermissionMode(existingPayload) : by === "desktop" ? chatMode : service.modeForNewChats(requestRepoRoot);
  if (chatMode !== modeBefore) {
    service.recordAuditEntry({ source: "user", chatId, action: "permission_mode_changed", detail: `${modeBefore} -> ${chatMode}; by ${by}` }, requestRepoRoot);
  }

  // Written to again, from a phone that still showed it: Undo must not put an
  // older ending over this.
  service.deletedChats.delete(chatId);
  if (service.trash.has(chatId)) service.trash.get(chatId).late = [];
  const run = service.requestRegistry.start(chatId, { repoRoot: requestRepoRoot, model: requestModel, started: requestPermissionMode, applies: requestPermissionMode, picked: "", gated: family === "claude" });
  run.pickMode = (mode) => {
    run.picked = mode;
    run.applies = stricterMode(run.applies, superviseTurn ? supervisedTurnMode(mode) : mode);
  };
  // The user can change the chat's mode while the agent works; that stays.
  const savedMode = () => chatPermissionMode(requestChatStore.loadChat(chatId), chatMode);
  const deleted = () => service.deletedChats.has(chatId);
  let unwound = () => {};
  service.requestRegistry.trackUnwind(chatId, new Promise((resolve) => { unwound = resolve; }));
  service.trackActiveRun({ chatId, repoRoot: requestRepoRoot, model: requestModel, lastUserMessage: message });
  const startSnapshot = service.viewSnapshot();
  // The project as it is before the agent touches it. The scan runs while the
  // window already shows the turn; the agent only starts once it is complete.
  let repoStateBefore = null;
  const scannedBefore = Promise.resolve(service.baselines?.get(requestRepoRoot))
    .then(() => service.scanRepoState(requestRepoRoot));
  scannedBefore.catch(() => {}); // reported where it is awaited

  yield service.event("user_message", { message, chatId, snapshot: startSnapshot });
  yield service.event("status", { phase: "started", message: `Running ${service.providerNameForModel(requestModel)}...`, chatId });

  const auditMeta = { provider: service.providerNameForModel(requestModel), model: requestModel, chatId };
  const modeInfo = describePermissionMode(requestModel, requestPermissionMode, { bridge: Boolean(service.approvalBridgeUrl) });
  if (modeInfo.note) {
    yield service.event("status", { phase: "permissions", message: modeInfo.note, permissionMode: modeInfo, chatId });
  }
  const auditProblem = service.auditProblem(requestRepoRoot);
  if (auditProblem) yield service.event("status", { phase: "audit", message: auditProblem, chatId });
  const approvalContext = { provider: auditMeta.provider, model: requestModel, repoRoot: requestRepoRoot };
  // What the agent does this turn, shown live and saved on the reply.
  const activity = new ActivityLog();
  const tracking = { activity, auditMeta, repoRoot: requestRepoRoot, logged: new Map() };
  const alreadyLogged = ({ action, path: file }) => tracking.logged.get(fileKey(file)) === (action === "delete" ? "delete" : "change");
  // Speech can be misheard, so the trail says which requests were spoken.
  // The hash ties the entry to the chat message without copying its text.
  const auditSpoken = (said) => service.recordAuditEntry({
    ...auditMeta,
    source: "user",
    action: "voice_message",
    detail: `sha256 ${crypto.createHash("sha256").update(said).digest("hex")}; ${said.length} characters; mode ${requestPermissionMode}`,
  }, requestRepoRoot);
  if (spoken) auditSpoken(message);
  // Providers call this to ask the user; it resolves to { decision, by,
  // message? }. Risky commands ask in every mode (Full access included),
  // the rest of Full access is answered here without a card. `signal` says the
  // agent took its question back.
  const askApproval = async (summary, { signal = null } = {}) => {
    const verdict = riskyGate(modeNow(), summary, { repoRoot: requestRepoRoot });
    const refused = summary.autoDecline || (verdict.gate === "block" && "safety policy") || (modeNow() === "read-only" && READ_ONLY);
    if (verdict.gate === "allow" && !refused) return { decision: "approve", by: "full access" };
    const note = summary.kind === "command" ? gitWarning(summary.command, { repoRoot: requestRepoRoot, cwd: summary.cwd }) : "";
    const warning = note && note[0].toUpperCase() + note.slice(1);
    const request = { ...summary, ...approvalContext, risk: [riskLabel(verdict.risk), warning].filter(Boolean).join(". ") };
    if (refused) request.autoDecline = refused;
    const { approval, promise } = service.approvalRegistry.request(chatId, request);
    const withdraw = () => service.approvalRegistry.withdraw(approval.id);
    if (signal?.aborted) withdraw();
    signal?.addEventListener("abort", withdraw, { once: true });
    const answer = await promise;
    return answer.decision === "approve" ? answer : { ...answer, message: declineMessage(verdict.risk, answer.by, note) };
  };
  let bridgeToken = "";

  // What the user adds while the agent works goes into this turn. Resolves to
  // false when the agent can't take it; it never answers a waiting approval.
  let onCall = spoken;
  tracking.onCall = () => onCall;
  let give = null;
  let ready = () => {};
  const started = new Promise((resolve) => { ready = resolve; });
  const agentReady = (next) => { give = next; ready(); };
  let adding = Promise.resolve();
  if (cliEntry?.provider.takesMessagesWhileWorking) {
    run.addMessage = (added, { byVoice = false, supervise = false } = {}) => {
      // A call that asks for supervision can't join a turn that runs freely.
      if (supervise && supervisedTurnMode(modeNow()) !== modeNow()) return Promise.resolve(false);
      const result = adding.then(async () => {
        await started;
        if (!give || !(await give(byVoice ? `${added}\n\n${VOICE_NOTE}` : added))) return false;
        baseMessages = [...baseMessages, { role: "user", content: added, ...(byVoice ? { inputMethod: "voice" } : {}) }];
        if (deleted() || !service.requestRegistry.owns(chatId, run)) return true;
        requestChatStore.saveOrKeep(chatId, baseMessages, {
          model: requestModel, providerState: existingProviderState, changes: storedChanges, permissionMode: savedMode(), plan: existingPlan,
        });
        if (service.repoRoot === requestRepoRoot && service.activeChatId === chatId) service.messages = normalizeMessages(baseMessages);
        if (byVoice) {
          onCall = true;
          auditSpoken(added);
        }
        tracking.push?.("message_added", { message: added, snapshot: service.viewSnapshot() });
        return true;
      });
      adding = result.catch(() => {});
      return result;
    };
  }

  // Stopped halfway through a request to Cortex: that part was never shown.
  const shownPart = (partial) => {
    const text = onCall ? takeAloud(partial).text : String(partial || "");
    const held = onCall ? String(tracking.heldBack || "").trimEnd() : "";
    return held && text.trimEnd().endsWith(held) ? text.trimEnd().slice(0, -held.length) : text;
  };

  // The reply as far as it came when Stop or an error ended the turn.
  const writtenPart = (error) => shownPart(error?.partialText || (isInterruptError(error) ? "" : tracking.said));

  // `incomplete`: Stop or an error ended the turn; the partial reply is kept as is.
  const finishTurn = async (finalText, changes, { incomplete = false } = {}) => {
    if (deleted()) {
      service.saveTurnEnd(chatId, () => finishTurn(finalText, changes, { incomplete }));
      return service.viewSnapshot();
    }
    // A chat that another turn has taken over is that turn's.
    if (!service.requestRegistry.owns(chatId, run)) return service.viewSnapshot();
    const plan = shouldCreatePlan && !incomplete ? buildPlanMeta(requestChatStore, chatId, message, finalText) : existingPlan;
    const reply = assistantReply(finalText, changes.turn, requestModel, activity);
    if (incomplete) reply.incomplete = true;
    return service.saveCompletedChat({
      run,
      chatStore: requestChatStore,
      chatId,
      messages: [...baseMessages, reply],
      model: requestModel,
      providerState: changes.providerState,
      permissionMode: savedMode(),
      repoRoot: requestRepoRoot,
      changes: changes.finalChanges,
      plan,
      isCurrent: () => !deleted() && service.requestRegistry.owns(chatId, run),
    });
  };

  // What the agent did before Stop or an error still counts: its file changes
  // go in the audit and the turn's diff (otherwise the next turn's "before"
  // snapshot would swallow them unaudited), and the partial reply and its
  // steps are saved with the chat. Returns the snapshot, or null when there
  // was nothing to save.
  const keepPartialTurn = async (error, superseded) => {
    try {
      // Ended before the first scan was done: the agent never started.
      const { changes: finalChanges, turn } = repoStateBefore
        ? await service.finishTurnChanges(requestRepoRoot, repoStateBefore, auditMeta, { chatId, alreadyLogged, edits: activity.edits() })
        : { changes: [], turn: null };
      const stopped = isInterruptError(error);
      const partial = writtenPart(error).trim();
      if (superseded || !service.requestRegistry.owns(chatId, run) || !(partial || activity.size || turn)) return null;
      return await finishTurn(partial || (stopped ? "(Stopped before replying.)" : "(An error ended this turn before the reply.)"), {
        providerState: { ...existingProviderState },
        finalChanges,
        turn,
      }, { incomplete: true });
    } catch {
      // Saving the partial turn must never hide why it ended.
      return null;
    }
  };

  try {
    const scanned = await scannedBefore;
    // Before it is kept: with no agent started, nothing that changes is its work.
    if (run.controller.signal.aborted) throw new InterruptError();
    repoStateBefore = scanned;
    const providerState = {};
    const baseForProvider = service.messagesWithContext(contextForProvider, effectivePromptPreset, requestPermissionMode, { repoRoot: requestRepoRoot, brief });

    // carriedContext: the messages are already trimmed to the carry budget;
    // providers pass them on whole instead of their own last-8 cut.
    const cliOptions = { permissionMode: requestPermissionMode, modeNow, onNoGate: () => { run.gated = false; }, askApproval, carriedContext: Boolean(carried), onSteerReady: agentReady };
    if (family === "claude") {
      cliOptions.chatId = chatId;
      cliOptions.keepReady = service.config.keepAgentsReady === true;
      cliOptions.unread = unread;
      cliOptions.instructionsChanged = String(existingProviderState.instructions_version || "") !== standing
        || baseForProvider[0].content.includes(ANDROID_EMULATOR_SYSTEM_PROMPT);
    }
    // Claude asks on its own pipe (claudeLive.js). Antigravity's PreToolUse hook
    // and an older Claude's approval server call back into Cortex, with a
    // per-turn token that ties those calls to this chat.
    const openBridge = (bridge) => {
      bridgeToken ||= crypto.randomBytes(24).toString("hex");
      service.approvalBridges.set(bridgeToken, bridge);
      return { url: service.approvalBridgeUrl, token: bridgeToken };
    };
    // A repo opened by an older Cortex still denies risky commands in its
    // .claude/settings.json (deny beats ask); move those rules to ask.
    if (family === "claude") tidyProject(requestRepoRoot);
    if (family === "claude" && service.approvalBridgeUrl) cliOptions.openBridge = (handle) => openBridge({ chatId, handle });
    if (family === "agy" && modeInfo.interactive && service.approvalBridgeUrl) {
      const bridge = { chatId, ask: askApproval, controlDir: "" };
      bridge.handle = (toolName, input) => answerAgyTool(service, bridge, toolName, input, {
        chatId,
        repoRoot: requestRepoRoot,
        modeNow,
        auditMeta,
      });
      cliOptions.approvalBridge = {
        ...openBridge(bridge),
        // The provider says which folder holds this turn's hook.
        onWorkspace: (dir) => { bridge.controlDir = dir; },
      };
    }
    let finalText = "";
    const cliStream = runCliRequest(cliEntry.provider, baseForProvider, requestModel, service, chatId, cliOptions, tracking);
    while (true) {
      const next = await cliStream.next();
      if (next.done) { finalText = String(next.value || ""); break; }
      yield next.value;
    }
    agentReady(null);
    await adding;
    let cortexAction = "";
    let aloud = "";
    if (onCall) {
      ({ text: finalText, action: cortexAction } = takeCortexAction(finalText));
      tracking.finalAnswer = takeCortexAction(tracking.finalAnswer).text;
      aloud = aloudWords(tracking.finalAnswer);
      finalText = takeAloud(finalText).text;
      tracking.finalAnswer = takeAloud(tracking.finalAnswer).text;
      if (cortexAction) finalText ||= "Okay.";
    }
    providerState[cliEntry.sessionKey] = cliEntry.provider.sessionId || "";
    if (family === "claude") providerState.instructions_version = standing;
    if (notes) providerState.notes_version = notesVersion(notes);
    if (requestModel.startsWith("codex:")) providerState.codex_permission_mode = requestPermissionMode;
    const { changes: finalChanges, turn } = await service.finishTurnChanges(requestRepoRoot, repoStateBefore, auditMeta, { chatId, alreadyLogged, edits: activity.edits() });
    const snapshot = await finishTurn(finalText, { providerState, finalChanges, turn });
    if (!deleted()) service.onTurnEnd?.({ chatId, repoRoot: requestRepoRoot, ok: true });
    yield service.event("assistant", { text: finalText, chatId });
    yield service.event("completed", { assistantMessage: finalText, finalAnswer: tracking.finalAnswer || finalText, elapsedSeconds: 0, usedTools: 0, snapshot, chatId, ...(aloud ? { spoken: aloud } : {}), ...(cortexAction ? { cortexAction } : {}) });
  } catch (error) {
    agentReady(null);
    await adding;
    // Another turn can only be running here if this one took too long to stop.
    // The chat is that turn's now, so leave its lock and messages alone.
    const superseded = !service.requestRegistry.owns(chatId, run);
    if (!superseded) {
      service.requestRegistry.finish(chatId, run);
      service.clearActiveRun(chatId);
    }
    const snapshot = await keepPartialTurn(error, superseded);
    if (isInterruptError(error)) {
      yield service.event("interrupted", {
        chatId,
        partialText: writtenPart(error),
        snapshot: snapshot || service.viewSnapshot(),
      });
      return;
    }
    const userError = toUserFacingProviderError(error, { model: requestModel });
    if (!deleted()) service.interruptedRuns.set(chatId, {
      chat_id: chatId,
      repo_root: requestRepoRoot,
      model: requestModel,
      last_user_message: message,
      started_at: nowIso(),
      recovered_at: "",
    });
    service.persistConfig();
    if (!deleted()) service.onTurnEnd?.({ chatId, repoRoot: requestRepoRoot, ok: false });
    yield service.event("error", { message: String(userError?.message || userError), chatId, partialText: writtenPart(error), ...(snapshot ? { snapshot } : {}) });
  } finally {
    if (bridgeToken) service.approvalBridges.delete(bridgeToken);
    // Nothing may stay pending once the turn is over.
    if (service.requestRegistry.owns(chatId, run)) service.approvalRegistry.cancelChat(chatId, "turn ended");
    unwound();
  }
}

// Starts the agent for the chat the user is about to write in. Uses the same
// launch as the message will, or it would be thrown away again.
async function warmAgent(service, { chatId = null, repoRoot = null, model = null, permissionMode = null, superviseTurn = false } = {}) {
  if (service.closing || service.config.keepAgentsReady !== true || (chatId && service.requestRegistry.has(chatId))) return false;
  const root = repoRoot ? path.resolve(repoRoot) : service.repoRoot;
  const saved = chatId ? new ProjectChatStore(root).loadChat(chatId) : null;
  const requestModel = resolveModelId(model) || resolveModelId(saved ? service.chatModel(saved).model : service.model) || DEFAULT_MODEL;
  if (providerFamily(requestModel) !== "claude" || !service.claudeProvider?.connected || typeof service.claudeProvider.warm !== "function") return false;
  const chatMode = resolveRequestPermissionMode({ permissionMode, stored: saved ? chatPermissionMode(saved) : null, fallback: chatId ? UNKNOWN_CHAT_MODE : service.modeForNewChats(root) });
  const sameFamily = saved && service.modelFamily(resolveModelId(saved.model)) === "claude";
  const { provider } = turnCliEntry(requestModel, service, root, sameFamily ? saved.provider_state || {} : {});
  tidyProject(root);
  // The real answers come from the turn; until there is one all are refused.
  await provider.warm(chatId || `new:${root}`, requestModel, { permissionMode: superviseTurn ? supervisedTurnMode(chatMode) : chatMode, askApproval: () => ({ decision: "decline" }) });
  return true;
}

// Gives a message to the agent already working in this chat. False when it
// can't take one, so the caller keeps it for the next turn.
async function addToRunningTurn(service, text, { chatId = null, inputMethod = "", superviseTurn = false } = {}) {
  const message = String(text || "").trim();
  if (!message) throw new Error("Message is required.");
  const run = chatId ? service.requestRegistry.get(chatId) : null;
  if (!run?.addMessage || run.controller.signal.aborted) return false;
  return run.addMessage(message, { byVoice: inputMethod === "voice", supervise: superviseTurn });
}

module.exports = {
  addToRunningTurn,
  sendMessageEvents,
  warmAgent,
};
