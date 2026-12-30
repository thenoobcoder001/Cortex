const fs = require("node:fs");
const path = require("node:path");
const { writeWhole } = require("./wholeFile");
const crypto = require("node:crypto");
const { resolveModelId } = require("./constants");
const platform = require("./platform");

function normalizeRepoRootPath(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) {
    return "";
  }
  const separatorsNormalized = platform.isWin
    ? trimmed.replaceAll("/", "\\")
    : trimmed.replaceAll("\\", "/");
  return path.normalize(separatorsNormalized);
}

function normalizeContextCarryMessages(value, fallback = 5) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(0, Math.min(Math.trunc(parsed), 20));
}

function normalizeRecentRepoRoots(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = [];
  for (const entry of value) {
    const normalized = normalizeRepoRootPath(entry);
    if (!normalized || unique.includes(normalized)) {
      continue;
    }
    unique.push(normalized);
  }
  return unique.slice(0, 20);
}

function configFile() {
  return path.join(platform.getAppDataDir(), "config.json");
}

// What a setting looked like when a copy was last read or written, as text.
function settingsOf(config) {
  return Object.fromEntries(Object.keys(config).filter((key) => key !== "path").map((key) => [key, JSON.stringify(config[key])]));
}

// In-memory cache so repeated load() calls don't hit disk on every HTTP request.
let _cachedConfig = null;
let _cachedMtime  = -1;

class AppConfigStore {
  constructor() {
    this.path = configFile();
    this.repoRoot = "";
    this.activeChatId = "";
    // Not a setting: when the chats of older versions were taken over (knownChats.js).
    this.chatsTakenOver = "";
    // Empty until a model is saved; the session picks an installed provider.
    this.model = "";
    // true once the user picks a model; null for configs saved before this
    // flag existed (see isExplicitModelChoice).
    this.modelExplicit = null;
    this.apiKey = "";
    this.geminiApiKey = "";
    this.openaiApiKey = "";
    this.promptPreset = "code";
    this.toolSafetyMode = "write";
    this.permissionMode = "";
    this.assistantMemory = "";
    this.projectNotes = {}; // project folder -> notes, see projectContext.js
    this.contextCarryMessages = 5;
    // Off, and not read from the file: keeping Claude open between messages
    // (claudeLive.js) has faults that must be solved first.
    this.keepAgentsReady = false;
    this.notifyWhenAway = true; // Windows notices while the window is not in front
    this.keepInTray = false; // closing the window leaves Cortex running
    this.defaultEffort = ""; // for new chats; empty keeps the last one used
    // When this version first ran here: no chat settles by itself on account
    // of the time before that (settledSince in chatStore.js).
    this.autoSettleFrom = "";
    this.remoteAccessEnabled = false;
    this.recentRepoRoots = [];
    this.geminiSessionId = "";
    this.codexSessionId = "";
    this.activeRuns = [];
    this.interruptedRuns = [];
    // Cortex relay
    this.cortexToken = "";
    this.cortexDeviceId = "";
    this.cortexReconnectSecret = "";
    // Shared secret for direct mobile→desktop connections
    this.mobileToken = "";
    // Device IDs explicitly approved to send relay commands to this desktop
    this.approvedDeviceIds = [];
    // HMAC secret for relay message signing (P2-I)
    this.relayHmacSecret = "";
    // Time-bound relay pairing window (P2-L)
    this.relaySessionExpiresAt = "";
    // SMTP for email verification
    this.smtpHost = "";
    this.smtpPort = 587;
    this.smtpUser = "";
    this.smtpPass = "";
    this.smtpFrom = "";
    // Not a setting (and not saved): the values this copy started from.
    Object.defineProperty(this, "_base", { value: null, writable: true, enumerable: false });
  }

  static load() {
    const config = new AppConfigStore();
    try {
      // Return the cached copy unless the file has been modified since last read.
      // This avoids a synchronous disk read on every HTTP request, which was
      // stalling the Electron main-process Win32 message pump ("Not Responding").
      let mtime = -1;
      try { mtime = fs.statSync(config.path).mtimeMs; } catch { /* file may not exist */ }
      if (_cachedConfig && mtime === _cachedMtime) {
        return _cachedConfig;
      }
      if (config._read()) _cachedMtime = mtime;
    } catch {
      // Unreadable: keep it aside before a later save replaces it.
      try { fs.copyFileSync(config.path, `${config.path}.damaged`); } catch { /* nothing to keep */ }
      return config;
    }
    // Generate stable shared secrets on first launch
    let needSave = false;
    if (!config.mobileToken) {
      config.mobileToken = crypto.randomBytes(32).toString("hex");
      needSave = true;
    }
    if (!config.relayHmacSecret) {
      config.relayHmacSecret = crypto.randomBytes(32).toString("hex");
      needSave = true;
    }
    if (!config.autoSettleFrom) {
      config.autoSettleFrom = new Date().toISOString();
      needSave = true;
    }
    if (needSave) config.save();
    _cachedConfig = config;
    return config;
  }

  // Fills this copy from the file. False when there is none; throws when it
  // can't be parsed.
  _read() {
    const config = this;
    if (!fs.existsSync(config.path)) return false;
    const raw = JSON.parse(fs.readFileSync(config.path, "utf8"));
    config.repoRoot = normalizeRepoRootPath(raw.repo_root || raw.repoRoot || "");
    config.activeChatId = String(raw.active_chat_id || raw.activeChatId || "");
    config.chatsTakenOver = String(raw.chats_taken_over || "");
    config.model = resolveModelId(raw.model);
    const explicit = raw.model_explicit ?? raw.modelExplicit;
    config.modelExplicit = typeof explicit === "boolean" ? explicit : null;
    config.apiKey = String(raw.api_key || raw.apiKey || "");
    config.geminiApiKey = String(raw.gemini_api_key || raw.geminiApiKey || "");
    config.openaiApiKey = String(raw.openai_api_key || raw.openaiApiKey || "");
    config.promptPreset = String(raw.prompt_preset || raw.promptPreset || "code") || "code";
    config.toolSafetyMode = String(raw.tool_safety_mode || raw.toolSafetyMode || "write") || "write";
    config.permissionMode = String(raw.permission_mode || raw.permissionMode || "");
    config.assistantMemory = String(raw.assistant_memory || raw.assistantMemory || "");
    config.projectNotes = raw.project_notes && typeof raw.project_notes === "object" ? { ...raw.project_notes } : {};
    config.contextCarryMessages = normalizeContextCarryMessages(
      raw.context_carry_messages ?? raw.contextCarryMessages,
      5,
    );
    config.notifyWhenAway = raw.notify_when_away !== false;
    config.keepInTray = raw.keep_in_tray === true;
    config.defaultEffort = String(raw.default_effort || "");
    config.autoSettleFrom = String(raw.auto_settle_from || "");
    config.remoteAccessEnabled = Boolean(raw.remote_access_enabled ?? raw.remoteAccessEnabled);
    config.recentRepoRoots = normalizeRecentRepoRoots(raw.recent_repo_roots ?? raw.recentRepoRoots);
    config.geminiSessionId = String(raw.gemini_session_id || raw.geminiSessionId || "");
    config.codexSessionId = String(raw.codex_session_id || raw.codexSessionId || "");
    config.activeRuns = Array.isArray(raw.active_runs || raw.activeRuns) ? raw.active_runs || raw.activeRuns : [];
    config.interruptedRuns = Array.isArray(raw.interrupted_runs || raw.interruptedRuns)
      ? raw.interrupted_runs || raw.interruptedRuns
      : [];
    config.cortexToken           = String(raw.cortex_token           || raw.cortexToken           || "");
    config.cortexDeviceId        = String(raw.cortex_device_id       || raw.cortexDeviceId        || "");
    config.cortexReconnectSecret = String(raw.cortex_reconnect_secret || raw.cortexReconnectSecret || "");
    config.mobileToken           = String(raw.mobile_token           || raw.mobileToken           || "");
    config.approvedDeviceIds     = Array.isArray(raw.approved_device_ids || raw.approvedDeviceIds)
      ? (raw.approved_device_ids || raw.approvedDeviceIds).map(String).filter(Boolean)
      : [];
    config.relayHmacSecret       = String(raw.relay_hmac_secret || raw.relayHmacSecret || "");
    config.relaySessionExpiresAt = String(raw.relay_session_expires || raw.relaySessionExpiresAt || raw.relaySessionExpires || "");
    config.smtpHost = String(raw.smtp_host || raw.smtpHost || "");
    config.smtpPort = Number(raw.smtp_port || raw.smtpPort || 587);
    config.smtpUser = String(raw.smtp_user || raw.smtpUser || "");
    config.smtpPass = String(raw.smtp_pass || raw.smtpPass || "");
    config.smtpFrom = String(raw.smtp_from || raw.smtpFrom || "");
    config._base = settingsOf(config);
    return true;
  }

  // The main process, the session service and the pairing routes each hold
  // their own copy. A setting this copy didn't change keeps the value another
  // one saved meanwhile; writing back an old value would undo a new phone
  // link, or bring back a phone the user removed.
  _takeOthersChanges() {
    const base = this._base || settingsOf(new AppConfigStore());
    const saved = new AppConfigStore();
    saved.path = this.path;
    try {
      if (!saved._read()) return;
    } catch {
      return;
    }
    for (const [key, text] of Object.entries(settingsOf(this))) {
      if (text === base[key]) this[key] = saved[key];
    }
  }

  save() {
    this._takeOthersChanges();
    _cachedConfig = null;
    _cachedMtime  = -1;
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    writeWhole(
      this.path,
      JSON.stringify(
        {
          repo_root: this.repoRoot,
          active_chat_id: this.activeChatId,
          chats_taken_over: this.chatsTakenOver,
          model: this.model,
          model_explicit: this.modelExplicit,
          api_key: this.apiKey,
          gemini_api_key: this.geminiApiKey,
          openai_api_key: this.openaiApiKey,
          prompt_preset: this.promptPreset,
          tool_safety_mode: this.toolSafetyMode,
          permission_mode: this.permissionMode,
          assistant_memory: this.assistantMemory,
          project_notes: this.projectNotes,
          context_carry_messages: this.contextCarryMessages,
          notify_when_away: this.notifyWhenAway,
          keep_in_tray: this.keepInTray,
          default_effort: this.defaultEffort,
          auto_settle_from: this.autoSettleFrom,
          remote_access_enabled: this.remoteAccessEnabled,
          recent_repo_roots: normalizeRecentRepoRoots(this.recentRepoRoots),
          gemini_session_id: this.geminiSessionId,
          codex_session_id: this.codexSessionId,
          active_runs: this.activeRuns,
          interrupted_runs: this.interruptedRuns,
          cortex_token: this.cortexToken,
          cortex_device_id: this.cortexDeviceId,
          cortex_reconnect_secret: this.cortexReconnectSecret,
          mobile_token: this.mobileToken,
          approved_device_ids: this.approvedDeviceIds,
          relay_hmac_secret: this.relayHmacSecret,
          relay_session_expires: this.relaySessionExpiresAt,
          smtp_host: this.smtpHost,
          smtp_port: this.smtpPort,
          smtp_user: this.smtpUser,
          smtp_pass: this.smtpPass,
          smtp_from: this.smtpFrom,
        },
        null,
        2,
      ),
    );
    this._base = settingsOf(this);
  }

  reset() {
    this.repoRoot = "";
    this.activeChatId = "";
    this.model = "";
    this.modelExplicit = false;
    this.apiKey = "";
    this.geminiApiKey = "";
    this.openaiApiKey = "";
    this.promptPreset = "code";
    this.toolSafetyMode = "write";
    this.permissionMode = "";
    this.assistantMemory = "";
    this.projectNotes = {}; // project folder -> notes, see projectContext.js
    this.contextCarryMessages = 5;
    this.keepAgentsReady = false;
    this.notifyWhenAway = true;
    this.keepInTray = false;
    this.defaultEffort = "";
    this.remoteAccessEnabled = false;
    this.recentRepoRoots = [];
    this.geminiSessionId = "";
    this.codexSessionId = "";
    this.activeRuns = [];
    this.interruptedRuns = [];
    // The phone link goes too; phones get a new token the next time it is set up.
    this.cortexToken = "";
    this.cortexDeviceId = "";
    this.cortexReconnectSecret = "";
    this.mobileToken = "";
    this.approvedDeviceIds = [];
    this.relayHmacSecret = "";
    this.relaySessionExpiresAt = "";
  }

  deleteFile() {
    try {
      if (fs.existsSync(this.path)) {
        fs.unlinkSync(this.path);
      }
    } catch {
      // Ignore cleanup failures; reset state is still applied in memory.
    }
    this._base = settingsOf(this);
  }
}

module.exports = {
  AppConfigStore,
  writeWhole,
  normalizeContextCarryMessages,
  normalizeRecentRepoRoots,
};
