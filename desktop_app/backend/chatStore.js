const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { resolveModelId } = require("./constants");
const { UNKNOWN_CHAT_MODE, chatPermissionMode, legacyToolSafetyMode, normalizePermissionMode, savedPermissionMode } = require("./permissionModes");
const { knownChats, openingMode, rememberChat } = require("./knownChats");
const { projectDataDir } = require("./projectData");
const { chatTitle } = require("./sessionShared");
const { SAFE_ID, deleteTurnRecords } = require("./turnChanges");
const { writeWhole } = require("./wholeFile");

// Files in the chats folder that are not chats.
const NOT_CHATS = new Set(["index", "workspace"]);

// What only the list knows about a chat; the rest can be read from the chat.
const ONLY_IN_INDEX = ["created_at", "settled", "settled_at", "touched_at", "pinned_at"];

// Index file -> the list as last read or rebuilt by this process: shown while
// another program holds the file, or keeps a rebuilt one from being saved.
const lastIndex = new Map();

// Chat file -> { payload, save, copied } of a chat whose last save failed,
// because another program held its file. It is shown from here until a save works.
const unsaved = new Map();

// The same beside the chat's file, for when Cortex closes or crashes first. Its
// name keeps older versions from taking it for a chat.
const copyOf = (file) => `${file}.unsaved`;

// Whether `messages` begin with all of `earlier`.
const goesOnFrom = (messages, earlier) => earlier.every((message, at) => message?.role === messages[at]?.role && message?.content === messages[at]?.content);

function nowIso() {
  return new Date().toISOString().slice(0, 19);
}

const AUTO_SETTLE_MS = 14 * 24 * 60 * 60 * 1000;

// When a chat was settled, or "" while it is in the main list. A chat nobody
// touched for two weeks counts as settled, unless it is pinned or an agent
// works or waits in it. Worked out when listing, so nothing has to run for it.
// The two weeks start at `from` at the earliest: the first start of a version
// with this rule, or old chats would be gone from the list on day one.
function settledSince(item, isBusy, from) {
  if (item.settled === true) return String(item.settled_at || nowIso());
  if (item.pinned_at || isBusy(item.chat_id)) return "";
  const touched = [item.updated_at, item.touched_at].map((time) => Date.parse(`${time}Z`) || 0); // nowIso() leaves out the Z
  if (!Math.max(...touched)) return "";
  const due = Math.max(...touched, Date.parse(from) || 0) + AUTO_SETTLE_MS;
  return due < Date.now() ? new Date(due).toISOString().slice(0, 19) : "";
}

function cleanUserText(text) {
  return String(text || "").replace(/^\[Mode:[^\]]+\][^\n]*\n\n/, "").trim();
}

function normalizeCustomTitle(title) {
  const cleaned = (typeof title === "string" ? title : "").replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return "";
  }
  return cleaned.length > 80 ? cleaned.slice(0, 80).trimEnd() : cleaned;
}

// The entries of a list, or null when the text is not a list of chats.
function parseIndex(text) {
  try {
    const raw = JSON.parse(text);
    return Array.isArray(raw) ? raw.filter((item) => item && item.chat_id) : null;
  } catch {
    return null;
  }
}

// The entries that can still be read in a damaged list. saveIndex gives each
// its own lines, and a title can't hold a line break.
function salvageEntries(text) {
  return (text.match(/^ {2}\{\n[\s\S]*?\n {2}\}/gm) || []).flatMap((entry) => parseIndex(`[${entry}]`) || []);
}

function titleFromMessages(messages) {
  for (const message of messages || []) {
    if (String(message.role || "") !== "user") {
      continue;
    }
    const cleaned = cleanUserText(message.content);
    if (!cleaned) {
      continue;
    }
    const first = cleaned.split(/\r?\n/, 1)[0].trim();
    return first.length > 64 ? `${first.slice(0, 64).trimEnd()}...` : first;
  }
  return "New chat";
}

// What is saved for a chat; `existing` is what its file holds now.
// permissionMode wins; a bare legacy toolSafetyMode ("read"/"write") maps to
// read-only / full-access; with neither, the chat keeps its current mode.
function chatPayload(chatId, messages, { model, providerState = null, changes = [], toolSafetyMode = undefined, permissionMode = undefined, plan = undefined, customTitle = undefined, pickedModel = undefined }, existing) {
  const nextCustomTitle = normalizeCustomTitle(customTitle === undefined ? existing?.custom_title : customTitle);
  const nextPlan = plan === undefined ? existing?.plan : plan;
  const picked = pickedModel === undefined ? existing?.picked_model : pickedModel;
  const mode = permissionMode
    ? normalizePermissionMode(permissionMode)
    : toolSafetyMode
      ? normalizePermissionMode(toolSafetyMode)
      : chatPermissionMode(existing, UNKNOWN_CHAT_MODE);
  return {
    chat_id: chatId,
    title: nextCustomTitle || titleFromMessages(messages),
    updated_at: nowIso(),
    model,
    messages,
    changes,
    permission_mode: mode,
    tool_safety_mode: legacyToolSafetyMode(mode),
    ...(nextCustomTitle ? { custom_title: nextCustomTitle } : {}),
    ...(picked ? { picked_model: picked } : {}),
    ...(nextPlan && typeof nextPlan === "object" ? { plan: nextPlan } : {}),
    ...(providerState && Object.keys(providerState).length > 0 ? { provider_state: providerState } : {}),
  };
}

// A chat's place in the list, from the chat itself. The list says what the file
// says, so that a rebuilt one can still be taken over (knownChats.js); which
// mode a chat gets is decided when it is listed or opened.
function indexEntry(chatId, payload) {
  const mode = payload.modeInFile || chatPermissionMode(payload);
  const updatedAt = String(payload.updated_at || nowIso());
  return {
    chat_id: chatId,
    title: chatTitle(payload.title),
    created_at: String(payload.created_at || updatedAt),
    updated_at: updatedAt,
    model: String(payload.model || ""),
    change_count: Array.isArray(payload.changes) ? payload.changes.length : 0,
    permission_mode: mode,
    tool_safety_mode: legacyToolSafetyMode(mode),
    has_plan: Boolean(payload.plan?.path),
  };
}

class ProjectChatStore {
  constructor(repoRoot) {
    this.setRepoRoot(repoRoot);
  }

  setRepoRoot(repoRoot) {
    this.repoRoot = path.resolve(repoRoot);
  }

  get storeDir() {
    return projectDataDir(this.repoRoot, "chats");
  }

  get indexFile() {
    return path.join(this.storeDir, "index.json");
  }

  get workspaceFile() {
    return path.join(this.storeDir, "workspace.json");
  }

  // Deleted chats wait here for a moment, so a delete can be undone.
  get trashDir() {
    return path.join(this.storeDir, "trash");
  }

  get plansDir() {
    return projectDataDir(this.repoRoot, "plans");
  }

  // The id comes from the window, a phone or a saved index and becomes a file
  // name, so it may never lead out of the chats folder.
  chatFile(chatId) {
    const id = String(chatId || "");
    if (!SAFE_ID.test(id) || NOT_CHATS.has(id.toLowerCase())) {
      throw new Error("Invalid chat id.");
    }
    return path.join(this.storeDir, `${id}.json`);
  }

  ensureDir() {
    fs.mkdirSync(this.storeDir, { recursive: true });
  }

  ensurePlansDir() {
    fs.mkdirSync(this.plansDir, { recursive: true });
  }

  // The copy a damaged or lost list is rebuilt with; see saveIndex. Its name
  // keeps older versions from taking it for a chat.
  get indexCopy() {
    return `${this.indexFile}.last`;
  }

  // The list of chats. A damaged or missing one is rebuilt from the chats.
  // Throws while another program keeps it from being read: a change saved on
  // top of a guess would lose chats.
  loadIndex() {
    let text = null;
    try {
      text = fs.readFileSync(this.indexFile, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const items = text === null ? null : parseIndex(text);
    if (!items) return this._rebuildIndex(text);
    lastIndex.set(this.indexFile, { items });
    return items;
  }

  // Chats that were deleted have no file any more, so they stay away; settled
  // and pinned ones are known from what is left of the list and its copy.
  _rebuildIndex(damaged) {
    const last = lastIndex.get(this.indexFile);
    if (last?.rebuiltFrom !== undefined && last.rebuiltFrom === damaged) return last.items;
    let names;
    try {
      names = fs.readdirSync(this.storeDir).filter((name) => name.endsWith(".json"));
    } catch {
      return []; // no chats here yet
    }
    let copy = [];
    try {
      copy = parseIndex(fs.readFileSync(this.indexCopy, "utf8")) || [];
    } catch {
      // Lists of older versions have no copy.
    }
    const known = new Map([...copy, ...salvageEntries(damaged || "")].map((item) => [String(item.chat_id), item]));
    const items = [];
    for (const name of names) {
      const chatId = name.slice(0, -".json".length);
      if (!SAFE_ID.test(chatId) || NOT_CHATS.has(chatId.toLowerCase())) continue;
      const entry = known.get(chatId);
      const payload = this.loadChat(chatId);
      if (Array.isArray(payload?.messages)) {
        const kept = ONLY_IN_INDEX.filter((field) => entry?.[field]).map((field) => [field, entry[field]]);
        items.push({ ...indexEntry(chatId, payload), ...Object.fromEntries(kept) });
      } else if (entry || !payload) {
        // Unreadable, or held by another program: still a chat of this project.
        items.push(entry || { ...indexEntry(chatId, {}), title: "Unreadable chat" });
      }
    }
    if (!items.length && damaged === null) return items;
    lastIndex.set(this.indexFile, { items, rebuiltFrom: damaged });
    try {
      if (damaged !== null) writeWhole(`${this.indexFile}.damaged-${Date.now()}`, damaged);
      this.saveIndex(items);
    } catch {
      // Can't be written now: the next change of the list saves it.
    }
    return items;
  }

  saveIndex(items) {
    this.ensureDir();
    const text = JSON.stringify(items, null, 2);
    writeWhole(this.indexFile, text);
    lastIndex.set(this.indexFile, { items });
    try {
      writeWhole(this.indexCopy, text);
    } catch {
      // Only needed if the list itself is lost.
    }
  }

  loadWorkspaceState() {
    try {
      if (!fs.existsSync(this.workspaceFile)) {
        return {};
      }
      const raw = JSON.parse(fs.readFileSync(this.workspaceFile, "utf8"));
      return raw && typeof raw === "object" ? raw : {};
    } catch {
      return {};
    }
  }

  saveWorkspaceState(state) {
    this.ensureDir();
    fs.writeFileSync(this.workspaceFile, JSON.stringify(state || {}, null, 2), "utf8");
  }

  loadAcceptedRepoState() {
    const state = this.loadWorkspaceState();
    return state?.accepted_repo_state && typeof state.accepted_repo_state === "object"
      ? state.accepted_repo_state
      : null;
  }

  // Whether a baseline is saved, without reading it: the file holds the text of
  // the whole project. Looks at its first and last bytes, once per version of
  // the file; a file that was cut short counts as missing.
  hasAcceptedRepoState() {
    let fd = null;
    try {
      const { size, mtimeMs } = fs.statSync(this.workspaceFile);
      const key = `${this.workspaceFile}|${size}|${mtimeMs}`;
      if (this._baselineKey === key) return true;
      fd = fs.openSync(this.workspaceFile, "r");
      const head = Buffer.alloc(Math.min(size, 200));
      const tail = Buffer.alloc(Math.min(size, 20));
      fs.readSync(fd, head, 0, head.length, 0);
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      const found = /^\s*\{\s*"accepted_repo_state":\s*\{/.test(head.toString("utf8")) && tail.toString("utf8").trimEnd().endsWith("}");
      if (found) this._baselineKey = key;
      return found || Boolean(this.loadAcceptedRepoState());
    } catch {
      return false;
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }

  saveAcceptedRepoState(repoState) {
    const state = this.loadWorkspaceState();
    state.accepted_repo_state = repoState || {};
    state.updated_at = nowIso();
    this.saveWorkspaceState(state);
  }

  // The same file written in pieces, so a big project doesn't hold up the
  // backend. It appears under its real name only when complete, and only if
  // `wanted()` still says so.
  async saveAcceptedRepoStateAsync(repoState, wanted = () => true) {
    const rest = this.loadWorkspaceState();
    delete rest.accepted_repo_state;
    this.ensureDir();
    const target = this.workspaceFile;
    const temp = `${target}.${process.pid}.tmp`;
    const file = await fs.promises.open(temp, "w");
    try {
      let part = '{"accepted_repo_state":{';
      let first = true;
      for (const [name, entry] of Object.entries(repoState || {})) {
        part += `${first ? "" : ","}\n${JSON.stringify(name)}:${JSON.stringify(entry)}`;
        first = false;
        if (part.length > 1024 * 1024) {
          await file.write(part);
          part = "";
        }
      }
      await file.write(`${part}\n},${JSON.stringify({ ...rest, updated_at: nowIso() }).slice(1)}`);
    } finally {
      await file.close();
    }
    if (wanted()) fs.renameSync(temp, target);
    else fs.rmSync(temp, { force: true });
  }

  // `isBusy(chatId)` says whether an agent works or waits in a chat; for
  // `settleFrom` see settledSince.
  listChats({ isBusy = () => false, settleFrom = "" } = {}) {
    let list;
    try {
      list = this.loadIndex();
    } catch {
      list = [...(lastIndex.get(this.indexFile)?.items || [])];
    }
    const items = list.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
    const known = knownChats(this.repoRoot);
    return items.map((item) => ({ item, settledAt: settledSince(item, isBusy, settleFrom), mode: openingMode(known, String(item.chat_id), item).mode })).map(({ item, settledAt, mode }) => ({
      chatId: String(item.chat_id || ""),
      title: chatTitle(item.title),
      updatedAt: String(item.updated_at || ""),
      createdAt: String(item.created_at || ""),
      model: resolveModelId(item.model),
      changeCount: Number(item.change_count || 0),
      permissionMode: mode,
      toolSafetyMode: legacyToolSafetyMode(mode),
      settled: Boolean(settledAt),
      settledAt,
      autoSettled: Boolean(settledAt) && item.settled !== true,
      // A settled chat is out of the way; its pin counts again once it is back.
      pinned: Boolean(item.pinned_at) && !settledAt,
      pinnedAt: String(item.pinned_at || ""),
    }));
  }

  // The chat with the mode it may have here, which need not be the one in the
  // file (knownChats.js); `modeLowered` says so and is never saved.
  loadChat(chatId) {
    if (!chatId) {
      return null;
    }
    try {
      this._takeUpCopy(chatId);
      const waiting = unsaved.get(this.chatFile(chatId));
      return waiting ? structuredClone(waiting.payload) : this._readChat(chatId);
    } catch {
      return null;
    }
  }

  // The chat as its file has it: null when there is none, or it is damaged.
  // Throws while another program keeps it from being read.
  _readChat(chatId) {
    let text;
    try {
      text = fs.readFileSync(this.chatFile(chatId), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    try {
      const raw = JSON.parse(text);
      if (!raw || typeof raw !== "object") return null;
      // Chats saved with a since-retired model open on its replacement.
      if (raw.model) raw.model = resolveModelId(raw.model);
      const modeInFile = savedPermissionMode(raw);
      const { mode, lowered } = openingMode(knownChats(this.repoRoot), String(chatId), raw);
      raw.permission_mode = mode;
      raw.tool_safety_mode = legacyToolSafetyMode(mode);
      Object.defineProperty(raw, "modeLowered", { value: lowered });
      Object.defineProperty(raw, "modeInFile", { value: modeInFile });
      return raw;
    } catch {
      return null;
    }
  }

  // Why loadChat found nothing, for the person.
  whyNoChat(chatId) {
    try {
      if (this._readChat(chatId)) return "This chat is not in the project's list.";
    } catch (error) {
      if (!error.code) return error.message;
      return "This chat can't be opened right now: another program has its file open. Try again in a moment.";
    }
    const file = this.chatFile(chatId);
    if (!fs.existsSync(file)) return "Chat not found: its file is no longer in the project.";
    return `This chat's file is damaged and can't be opened. It is still in the project, unchanged (${file}), and your other chats are not affected.`;
  }

  _writeChat(chatId, payload) {
    const file = this.chatFile(chatId);
    writeWhole(file, JSON.stringify(payload, null, 2));
    this._forgetUnsaved(file);
  }

  _forgetUnsaved(file) {
    unsaved.delete(file);
    try {
      fs.rmSync(copyOf(file), { force: true });
    } catch {
      // Held as well: _takeUpCopy sees that the chat has all of it.
    }
  }

  _keepUnsaved(chatId, payload, options) {
    const file = this.chatFile(chatId);
    const store = new ProjectChatStore(this.repoRoot);
    const kept = { payload, copied: true, save: () => store.saveChat(chatId, payload.messages, options) };
    unsaved.set(file, kept);
    return kept;
  }

  // A reply that an earlier run of Cortex could only save beside its chat goes
  // into it now, or waits as it did then.
  _takeUpCopy(chatId) {
    const file = this.chatFile(chatId);
    if (unsaved.has(file) || !fs.existsSync(copyOf(file))) return;
    let payload = null;
    let chat = null;
    try {
      payload = JSON.parse(fs.readFileSync(copyOf(file), "utf8"));
      chat = this._readChat(chatId);
    } catch {
      return; // held; the next time
    }
    if (!Array.isArray(payload?.messages)) return;
    const inChat = Array.isArray(chat?.messages) ? chat.messages : [];
    // The chat was deleted, or has all of it.
    if (!fs.existsSync(file) || (inChat.length && goesOnFrom(inChat, payload.messages))) return this._forgetUnsaved(file);
    const { model, provider_state: providerState, changes, plan, custom_title: customTitle, picked_model: pickedModel } = payload;
    // As any file in the project, the copy can't choose its mode by itself.
    const permissionMode = openingMode(knownChats(this.repoRoot), chatId, payload).mode;
    const options = { model, providerState, changes, permissionMode, plan, customTitle, pickedModel };
    if (!goesOnFrom(payload.messages, inChat)) {
      // An older version went on in the chat without it: neither may be lost.
      this.createChat(payload.messages, { ...options, customTitle: `${payload.title} (reply saved later)` });
      return this._forgetUnsaved(file);
    }
    const { save } = this._keepUnsaved(chatId, { ...payload, permission_mode: permissionMode, tool_safety_mode: legacyToolSafetyMode(permissionMode) }, options);
    try {
      save();
    } catch {
      // Still held: the window says so.
    }
  }

  // saveChat for what may not get lost: when it can't be written now, it is
  // kept in memory, where loadChat finds it. Returns whether it was written.
  saveOrKeep(chatId, messages, options = {}) {
    try {
      this.saveChat(chatId, messages, options);
      return true;
    } catch {
      let existing = null;
      try {
        existing = this._readChat(chatId);
      } catch {
        // Held for reading too.
      }
      const kept = this._keepUnsaved(chatId, chatPayload(chatId, messages, options, existing), options);
      try {
        writeWhole(copyOf(this.chatFile(chatId)), JSON.stringify(kept.payload));
      } catch {
        kept.copied = false; // a full disk: the window says that closing loses it
      }
      return false;
    }
  }

  // Tries again to write what saveOrKeep kept. Throws when it still can't.
  saveUnsaved(chatId) {
    unsaved.get(this.chatFile(chatId))?.save();
  }

  unsavedChats() {
    return [...unsaved.keys()].filter((file) => path.dirname(file) === this.storeDir).map((file) => path.basename(file, ".json"));
  }

  // Those that are nowhere else, so that closing Cortex would lose them.
  unsavedAtRisk() {
    return this.unsavedChats().filter((chatId) => !unsaved.get(this.chatFile(chatId)).copied);
  }

  // With their project's chats deleted, these must not come back.
  forgetUnsaved() {
    for (const chatId of this.unsavedChats()) this._forgetUnsaved(this.chatFile(chatId));
  }

  // A last try for every project, when Cortex closes.
  static saveAllUnsaved() {
    for (const { save } of [...unsaved.values()]) {
      try {
        save();
      } catch {
        // Still held: the copy beside it is taken up later.
      }
    }
  }

  // The model and CLI session of a chat. Every status asks for them, so the
  // chat (which can be megabytes) is only read again when its file changed.
  chatSession(chatId) {
    if (!chatId) return null;
    const file = this.chatFile(chatId);
    const waiting = unsaved.get(file);
    if (waiting) return { model: String(waiting.payload.model || ""), providerState: waiting.payload.provider_state || {} };
    let key;
    try {
      const { size, mtimeMs } = fs.statSync(file);
      key = `${file}|${size}|${mtimeMs}`;
    } catch {
      return null;
    }
    if (this._session?.key !== key) {
      const payload = this.loadChat(chatId);
      if (!payload) return null;
      const state = payload.provider_state;
      this._session = { key, model: String(payload.model || ""), providerState: state && typeof state === "object" ? state : {} };
    }
    return this._session;
  }

  createChat(messages, { model, providerState = null, changes = [], toolSafetyMode = undefined, permissionMode = undefined, ...rest } = {}) {
    const chatId = `${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15)}-${crypto.randomBytes(3).toString("hex")}`;
    try {
      this.saveChat(chatId, messages, { model, providerState, changes, toolSafetyMode, permissionMode, ...rest });
    } catch (error) {
      // Not in the list, so not a chat: the message goes back to the person.
      fs.rmSync(this.chatFile(chatId), { force: true });
      throw error;
    }
    return chatId;
  }

  savePlan(chatId, title, prompt, content) {
    this.ensurePlansDir();
    const slug = String(title || "plan")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "plan";
    const fileName = `${chatId}-${Date.now()}-${slug}.md`;
    const fullPath = path.join(this.plansDir, fileName);
    const markdown = [
      `# ${title || "Implementation Plan"}`,
      "",
      "## Request",
      "",
      String(prompt || "").trim(),
      "",
      "## Plan",
      "",
      String(content || "").trim(),
      "",
    ].join("\n");
    fs.writeFileSync(fullPath, markdown, "utf8");
    return {
      path: fullPath,
      content: markdown,
      createdAt: nowIso(),
      title: title || "Implementation Plan",
    };
  }

  // `options`: see chatPayload. A settled chat stays settled unless the caller
  // passes `unsettle: true` (done when the user sends a new message in it).
  saveChat(chatId, messages, options = {}) {
    if (!chatId) {
      return;
    }
    const before = options.unsettle ? this.loadChat(chatId) : null;
    const payload = chatPayload(chatId, messages, options, this._readChat(chatId));
    const { title, updated_at: timestamp, model, changes, permission_mode: mode, plan: nextPlan } = payload;
    this.ensureDir();
    this._writeChat(chatId, payload);
    rememberChat(this.repoRoot, chatId, mode);

    const items = this.loadIndex();
    const existing = items.find((item) => String(item.chat_id || "") === chatId);
    if (existing) {
      existing.title = title;
      existing.updated_at = timestamp;
      existing.model = model;
      existing.change_count = Array.isArray(changes) ? changes.length : 0;
      existing.permission_mode = mode;
      existing.tool_safety_mode = legacyToolSafetyMode(mode);
      existing.has_plan = Boolean(nextPlan?.path);
      if (!existing.created_at) {
        existing.created_at = timestamp;
      }
      if (options.unsettle) {
        delete existing.settled;
        delete existing.settled_at;
      }
    } else {
      items.push({
        chat_id: chatId,
        title,
        created_at: timestamp,
        updated_at: timestamp,
        model,
        change_count: Array.isArray(changes) ? changes.length : 0,
        permission_mode: mode,
        tool_safety_mode: legacyToolSafetyMode(mode),
        has_plan: Boolean(nextPlan?.path),
      });
    }
    try {
      this.saveIndex(items);
    } catch (error) {
      // The new message is refused, so it may not stay in the chat's file.
      if (before) this._writeChat(chatId, before);
      throw error;
    }
  }

  renameChat(chatId, title) {
    if (!chatId) {
      return null;
    }
    const normalizedTitle = normalizeCustomTitle(title);
    if (!normalizedTitle) {
      throw new Error("Chat title is required.");
    }
    const payload = this.loadChat(chatId);
    if (!payload) {
      return null;
    }
    payload.title = normalizedTitle;
    payload.custom_title = normalizedTitle;
    this._writeChat(chatId, payload);

    const items = this.loadIndex();
    const existing = items.find((item) => String(item.chat_id || "") === chatId);
    if (existing) {
      existing.title = normalizedTitle;
    } else {
      items.push(indexEntry(chatId, payload));
    }
    this.saveIndex(items);
    return normalizedTitle;
  }

  // The model picked for a chat's next message. `model` stays the one that
  // wrote the last reply: the agent's session belongs to it.
  pickModel(chatId, model) {
    const payload = this.loadChat(chatId);
    if (!payload || (payload.picked_model || payload.model) === model) return;
    this._writeChat(chatId, { ...payload, picked_model: model });
  }

  // Marks a chat settled (moved out of the main list) or back. Only the
  // index changes; updated_at is left alone so the list order stays put.
  // Returns false when the chat does not exist.
  setChatSettled(chatId, settled) {
    if (!chatId) {
      return false;
    }
    const items = this.loadIndex();
    let existing = items.find((item) => String(item.chat_id || "") === chatId);
    if (!existing) {
      const payload = this.loadChat(chatId);
      if (!payload) {
        return false;
      }
      existing = indexEntry(chatId, payload);
      items.push(existing);
    }
    if (settled) {
      if (existing.settled !== true) {
        existing.settled = true;
        existing.settled_at = nowIso();
      }
    } else {
      delete existing.settled;
      delete existing.settled_at;
      existing.touched_at = nowIso(); // two more weeks
    }
    this.saveIndex(items);
    return true;
  }

  // Pinned chats are listed above the projects, in the order they were pinned.
  // Only the index changes. Pinning a settled chat brings it back.
  setChatPinned(chatId, pinned) {
    const items = this.loadIndex();
    const existing = items.find((item) => String(item.chat_id || "") === chatId);
    if (!existing) return false;
    if (pinned) {
      existing.pinned_at = new Date().toISOString();
      delete existing.settled;
      delete existing.settled_at;
    } else {
      delete existing.pinned_at;
      existing.touched_at = nowIso(); // stays in the list it goes back to
    }
    this.saveIndex(items);
    return true;
  }

  // Updates the `turnChanges` summary on the assistant message of one turn
  // without bumping the chat's updated_at. Returns the new messages, or null.
  updateMessageTurn(chatId, turnId, summary) {
    const payload = this.loadChat(chatId);
    if (!payload || !Array.isArray(payload.messages)) {
      return null;
    }
    let found = false;
    payload.messages = payload.messages.map((message) => {
      if (message?.turnChanges?.id !== turnId) return message;
      found = true;
      return { ...message, turnChanges: { ...summary } };
    });
    if (!found) {
      return null;
    }
    this._writeChat(chatId, payload);
    return payload.messages;
  }

  // With `keep`, the chat, its turn records and its place in the list go to
  // the trash folder, where restoreChat finds them until emptyTrash runs.
  deleteChat(chatId, { keep = false } = {}) {
    if (!chatId || !SAFE_ID.test(chatId)) {
      return false;
    }
    const items = this.loadIndex();
    try {
      const fullPath = this.chatFile(chatId);
      if (keep) this.saveUnsaved(chatId); // Undo brings back all of it
      if (fs.existsSync(fullPath)) {
        if (keep) {
          const trash = path.join(this.trashDir, chatId);
          fs.rmSync(trash, { recursive: true, force: true });
          fs.mkdirSync(trash, { recursive: true });
          const at = items.findIndex((item) => String(item.chat_id || "") === chatId);
          fs.writeFileSync(path.join(trash, "entry.json"), JSON.stringify({ at, entry: items[at] }), "utf8");
          const turns = path.join(this.storeDir, "turns", chatId);
          if (fs.existsSync(turns)) fs.cpSync(turns, path.join(trash, "turns"), { recursive: true });
          fs.renameSync(fullPath, path.join(trash, "chat.json"));
        } else {
          fs.unlinkSync(fullPath);
        }
      }
      this._forgetUnsaved(fullPath);
    } catch {
      return false;
    }
    deleteTurnRecords(this.repoRoot, chatId);
    const nextItems = items.filter((item) => String(item.chat_id || "") !== chatId);
    this.saveIndex(nextItems);
    return true;
  }

  // Undoes a delete. False once the trash has been emptied.
  restoreChat(chatId) {
    if (!SAFE_ID.test(String(chatId || ""))) return false;
    const trash = path.join(this.trashDir, chatId);
    const kept = path.join(trash, "chat.json");
    if (!fs.existsSync(kept)) return false;
    const { at, entry } = JSON.parse(fs.readFileSync(path.join(trash, "entry.json"), "utf8"));
    // A turn that was being stopped may have saved the chat again since: that
    // version holds everything this one does.
    if (!fs.existsSync(this.chatFile(chatId))) fs.renameSync(kept, this.chatFile(chatId));
    const turns = path.join(trash, "turns");
    if (fs.existsSync(turns)) fs.cpSync(turns, path.join(this.storeDir, "turns", chatId), { recursive: true, force: false });
    if (entry) {
      const items = this.loadIndex().filter((item) => String(item.chat_id || "") !== chatId);
      items.splice(at, 0, entry);
      this.saveIndex(items);
    }
    fs.rmSync(trash, { recursive: true, force: true });
    return true;
  }

  // Deletes for good: one chat, or everything left from an earlier run.
  emptyTrash(chatId = "") {
    if (chatId && !SAFE_ID.test(chatId)) return;
    try {
      fs.rmSync(path.join(this.trashDir, chatId), { recursive: true, force: true });
    } catch {
      // In use by another program: the next start tries again.
    }
  }
}

module.exports = {
  ProjectChatStore,
};
