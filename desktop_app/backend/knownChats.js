"use strict";

// The permission mode of a chat is saved in its project, so a chat that came
// with a downloaded project can say "full-access" though nobody here chose it.
// Cortex therefore keeps its own list of the chats made on this PC and the
// mode chosen for each (projectMemory.js):
//
//   not in the list   Supervised, or Read-only if the file says so
//   in the list       the stricter of the list and the file
//
// Versions before this list neither read nor write it. Chats that were in the
// saved projects when this version first ran are taken over with their mode,
// and so are the ones made while an older version was used in between.

const fs = require("node:fs");
const path = require("node:path");
const { writeWhole } = require("./wholeFile");
const { PERMISSION_MODES, UNKNOWN_CHAT_MODE, savedPermissionMode } = require("./permissionModes");
const { memoryDir, recall, remember } = require("./projectMemory");
const { SAFE_ID } = require("./turnChanges");

const FOREIGN_CHAT_NOTE = "This chat came with the project or was moved here, so it opens in Supervised. Pick another mode if you trust it.";

function stricter(a, b) {
  return PERMISSION_MODES[Math.min(PERMISSION_MODES.indexOf(a), PERMISSION_MODES.indexOf(b))];
}

// `chat` is a chat file or its line in the index. `lowered` says that the mode
// is not the one written there, because the chat is not from here.
function openingMode(known, chatId, chat) {
  const saved = savedPermissionMode(chat);
  if (Object.hasOwn(known, chatId)) {
    return { mode: known[chatId] ? stricter(saved || UNKNOWN_CHAT_MODE, known[chatId]) : saved || UNKNOWN_CHAT_MODE, lowered: false };
  }
  const mode = stricter(saved || UNKNOWN_CHAT_MODE, UNKNOWN_CHAT_MODE);
  return { mode, lowered: mode !== saved };
}

function knownChats(repoRoot) {
  return recall(repoRoot, "chats").data || {};
}

function rememberChat(repoRoot, chatId, mode) {
  const known = knownChats(repoRoot);
  if (known[chatId] !== mode) remember(repoRoot, "chats", { ...known, [chatId]: mode });
}

// ── Taking over chats of versions without the list ───────────────────────

const stateFile = () => path.join(memoryDir(), "state.json");

function readState() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return state && typeof state === "object" ? state : null;
  } catch {
    return null;
  }
}

function saveState(state) {
  try {
    fs.mkdirSync(memoryDir(), { recursive: true });
    writeWhole(stateFile(), JSON.stringify(state));
  } catch { /* tried again at the next start */ }
}

const MADE_IN_PLACE_MS = 10_000;

// Made on this PC after `since`: an id starts with the time the chat was made,
// and a file that was copied, unpacked or cloned here is younger than that.
function madeHere(file, chatId, since) {
  const at = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\./.exec(chatId);
  if (!at) return false;
  const [year, month, day, ...clock] = at.slice(1).map(Number);
  const made = Date.UTC(year, month - 1, day, ...clock);
  try {
    return made >= since - 1000 && Math.abs(fs.statSync(file).birthtimeMs - made) < MADE_IN_PLACE_MS;
  } catch {
    return false;
  }
}

function takeOver(repoRoot, since) {
  const { ProjectChatStore } = require("./chatStore"); // here: it needs this file
  const store = new ProjectChatStore(repoRoot);
  let items;
  try {
    items = store.loadIndex(); // a damaged list is rebuilt, or its chats would count as foreign
  } catch {
    return; // held by another program
  }
  if (!items.length) return;
  const known = { ...knownChats(repoRoot) };
  for (const item of items) {
    const chatId = String(item?.chat_id || "");
    if (!SAFE_ID.test(chatId)) continue;
    const mine = !since || (Object.hasOwn(known, chatId)
      ? Date.parse(`${item.updated_at}Z`) >= since - 1000
      : madeHere(store.chatFile(chatId), chatId, since));
    if (mine) known[chatId] = savedPermissionMode(item);
  }
  remember(repoRoot, "chats", known);
}

// At every start. An older version leaves `chatsTakenOver` out when it saves
// the settings, which is how its use in between shows.
function takeOverOlderChats(config) {
  const now = new Date().toISOString();
  const state = readState();
  const olderRan = !config.chatsTakenOver;
  const open = !state ? { since: 0 } : olderRan ? { since: Date.parse(state.lastStart) || 0 } : state.open || null;
  if (open && (!state || olderRan)) {
    for (const repoRoot of new Set([config.repoRoot, ...(config.recentRepoRoots || [])])) {
      if (repoRoot) takeOver(repoRoot, open.since);
    }
  }
  config.chatsTakenOver = config.chatsTakenOver || now;
  saveState({ lastStart: now, open });
}

// The window remembers more projects than the settings do. It hands its list
// over as it opens; that counts once per takeover.
function takeOverProjects(repoRoots) {
  const state = readState();
  if (!state?.open) return false;
  for (const repoRoot of repoRoots) takeOver(repoRoot, state.open.since);
  saveState({ ...state, open: null });
  return true;
}

module.exports = { FOREIGN_CHAT_NOTE, knownChats, openingMode, rememberChat, stricter, takeOverOlderChats, takeOverProjects };
