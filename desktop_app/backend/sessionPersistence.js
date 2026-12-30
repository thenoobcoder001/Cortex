const fs = require("node:fs");
const path = require("node:path");
const { nowIso, normalizeMessages, normalizeChanges, normalizePlan } = require("./sessionShared");
const { chatPermissionMode, legacyToolSafetyMode } = require("./permissionModes");
const { FOREIGN_CHAT_NOTE } = require("./knownChats");

function initialRepoRoot(config) {
  if (config.repoRoot && fs.existsSync(config.repoRoot) && fs.statSync(config.repoRoot).isDirectory()) {
    return path.resolve(config.repoRoot);
  }
  return process.cwd();
}

function persistConfig(service) {
  service.config.repoRoot = service.repoRoot;
  service.config.activeChatId = service.activeChatId;
  service.config.model = service.newChatModel;
  service.config.modelExplicit = Boolean(service.modelExplicit);
  service.config.promptPreset = service.promptPreset;
  // The person's default, never the mode of the chat that happens to be open.
  service.config.toolSafetyMode = legacyToolSafetyMode(service.defaultPermissionMode);
  service.config.permissionMode = service.defaultPermissionMode;
  service.config.codexSessionId = service.codexProvider.sessionId || "";
  service.config.interruptedRuns = [...service.interruptedRuns.values()];
  service.config.save();
}

function recoverInterruptedRuns(service) {
  const activeRuns = Array.isArray(service.config.activeRuns) ? service.config.activeRuns : [];
  const interrupted = Array.isArray(service.config.interruptedRuns) ? service.config.interruptedRuns : [];
  for (const entry of interrupted) {
    if (entry?.chat_id) {
      service.interruptedRuns.set(entry.chat_id, { ...entry });
    }
  }
  for (const entry of activeRuns) {
    if (!entry?.chat_id) continue;
    service.interruptedRuns.set(entry.chat_id, { ...entry, recovered_at: nowIso() });
    if (!fs.existsSync(String(entry.repo_root || ""))) continue;
    try {
      service.recordAuditEntry({
        source: "cortex",
        action: "run_cut_off",
        model: entry.model,
        chatId: entry.chat_id,
        success: false,
        detail: `Cortex was cut off during this run (started ${entry.started_at}). A command requested just before may have gone on, and the run's file changes were not audited.`,
      }, entry.repo_root);
    } catch {
      // A project that can't be written to must not keep Cortex from starting.
    }
  }
  service.config.activeRuns = [];
  persistConfig(service);
}

function restoreActiveChat(service) {
  if (!service.config.activeChatId) {
    return;
  }
  const payload = service.chatStore.loadChat(service.config.activeChatId);
  if (!payload) return; // deleted; the next save clears it
  service.activeChatId = service.config.activeChatId;
  service.activeChatModel = String(payload.model || "");
  service._useModelOf(payload);
  service.messages = normalizeMessages(payload.messages);
  service.changes = normalizeChanges(payload.changes);
  service.activePlan = normalizePlan(payload.plan);
  service.permissionMode = chatPermissionMode(payload);
  service.modeNote = payload.modeLowered ? FOREIGN_CHAT_NOTE : "";
}

function trackActiveRun(service, { chatId, repoRoot, model, lastUserMessage }) {
  service.config.activeRuns = [
    ...service.config.activeRuns.filter((entry) => entry.chat_id !== chatId),
    {
      chat_id: chatId,
      repo_root: repoRoot,
      model,
      last_user_message: lastUserMessage,
      started_at: nowIso(),
    },
  ];
  persistConfig(service);
}

function clearActiveRun(service, chatId) {
  service.config.activeRuns = service.config.activeRuns.filter((entry) => entry.chat_id !== chatId);
  persistConfig(service);
}

// How long a reply waits for a chat file that another program holds: about
// five seconds, as a backup or a sync tool needs.
const SAVE_AGAIN_MS = [200, 400, 800, 1600, 2000];

// `isCurrent()` says whether the turn still speaks for the chat: during the
// wait it can be deleted, or taken over by another turn.
async function saveCompletedChat(service, { run = null, chatStore, chatId, messages, model, providerState, toolSafetyMode, permissionMode, repoRoot, changes, plan = null, isCurrent = () => true }) {
  if (!chatStore.saveOrKeep(chatId, messages, { model, providerState, changes, toolSafetyMode, permissionMode, plan })) {
    for (const ms of SAVE_AGAIN_MS) {
      // Closing doesn't wait for it: stopAll tries once more, and there is a copy.
      for (let waited = 0; waited < ms && !service.closing; waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
      if (!isCurrent()) return service.viewSnapshot();
      if (service.closing) break;
      try {
        chatStore.saveUnsaved(chatId);
        break;
      } catch {
        // Still held. After the last try the window says so.
      }
    }
  }
  service.approvalRegistry?.cancelChat(chatId, "turn finished");
  if (service.activeChatId === chatId && service.repoRoot === repoRoot) {
    service.messages = normalizeMessages(messages);
    service.changes = normalizeChanges(changes);
    service.activePlan = normalizePlan(plan);
    service.activeChatModel = model;
  }
  service.requestRegistry.finish(chatId, run);
  clearActiveRun(service, chatId);
  service.interruptedRuns.delete(chatId);
  service.invalidateSnapshotCaches(repoRoot);
  return service.viewSnapshot();
}

module.exports = {
  initialRepoRoot,
  persistConfig,
  recoverInterruptedRuns,
  restoreActiveChat,
  trackActiveRun,
  clearActiveRun,
  saveCompletedChat,
};
