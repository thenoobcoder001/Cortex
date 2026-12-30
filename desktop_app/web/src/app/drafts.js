import { normalizeProject } from "./utils.js";

// What is typed but not sent, per chat: { "<project>|<chat id>": text }. The
// key without a chat id is the box of a new chat. Kept in this window's own
// storage on this PC: it is never written into a project or sent anywhere.
const DRAFTS_KEY = "cortex.drafts";

export const draftKey = (repoRoot, chatId) => `${normalizeProject(repoRoot)}|${chatId || ""}`;

export function loadDrafts() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(DRAFTS_KEY) || "{}");
    return Object.fromEntries(Object.entries(saved || {}).filter(([, text]) => typeof text === "string" && text));
  } catch {
    return {};
  }
}

export function saveDrafts(drafts) {
  try {
    if (Object.keys(drafts).length) window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
    else window.localStorage.removeItem(DRAFTS_KEY);
  } catch {
    // Storage full or off: the text is still in the box.
  }
}

// `next` is the text, or a function of the text there now. Empty leaves nothing.
export function withDraft(drafts, key, next) {
  const before = drafts[key] || "";
  const text = typeof next === "function" ? next(before) : next;
  if (text === before) return drafts;
  return Object.fromEntries([...Object.entries(drafts).filter(([other]) => other !== key), ...(text ? [[key, text]] : [])]);
}

// A message that was not taken, above anything typed since.
export const givenBack = (message) => (current) => (current.trim() ? `${message}\n${current}` : message);
