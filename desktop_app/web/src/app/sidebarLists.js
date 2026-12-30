// Which chats the sidebar lists. Plain JS (no JSX) so the backend test runner
// can import it.
import { normalizeProject, projectLabel } from "./utils.js";

export const PREVIEW_CHATS = 6;

// The first few chats of a project, plus the open one and any that is busy,
// so a long project does not push the others out of view.
export function previewChats(chats, { keepIds = [], limit = PREVIEW_CHATS } = {}) {
  const keep = new Set(keepIds);
  const shown = chats.filter((chat, index) => index < limit || keep.has(chat.chatId));
  // "Show 1 more" would take the room of the chat it hides.
  return chats.length - shown.length <= 1 ? { shown: chats, hidden: 0 } : { shown, hidden: chats.length - shown.length };
}

// Chats in which an agent waits for the person's approval, the longest wait
// first. The open chat is left out: its approval card is already on screen.
export function needsYouChats(approvals = [], chatsByRepo = {}, activeChatId = "") {
  const found = new Map();
  for (const { chatId, repoRoot } of [...approvals].sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)))) {
    if (chatId === activeChatId || found.has(chatId)) continue;
    const title = (chatsByRepo[normalizeProject(repoRoot)] || []).find((chat) => chat.chatId === chatId)?.title || "A chat";
    found.set(chatId, { chatId, repoRoot, title, project: projectLabel(repoRoot) });
  }
  return [...found.values()];
}

// Pinned chats of every listed project, in the order they were pinned.
export function pinnedChats(projects = [], chatsByRepo = {}) {
  return projects
    .flatMap((project) => (chatsByRepo[normalizeProject(project.path)] || [])
      .filter((chat) => chat.pinned)
      .map((chat) => ({ chat, project })))
    .sort((a, b) => a.chat.pinnedAt.localeCompare(b.chat.pinnedAt));
}
