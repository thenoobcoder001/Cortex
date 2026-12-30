// Labels and status rules for audit trail entries. Plain JS (no JSX) so the
// backend test runner can import it.

// Every action the backend passes to AuditStore.record(), in filter order.
// `label` reads as something that happened; `attempt` is used when the entry
// was blocked or failed, so a refused edit doesn't read as "Edited".
// `icon` is a lucide-react component name, resolved in AuditPage.jsx.
export const AUDIT_ACTIONS = [
  { id: "create", label: "Created file", attempt: "Create file", filter: "Created files", icon: "FilePlus" },
  { id: "write", label: "Wrote file", attempt: "Write file", filter: "File writes", icon: "FileUp" },
  { id: "edit", label: "Edited file", attempt: "Edit file", filter: "Edited files", icon: "FilePen" },
  { id: "delete", label: "Deleted", attempt: "Delete", filter: "Deletions", icon: "FileX" },
  { id: "rename", label: "Renamed", attempt: "Rename", filter: "Renames", icon: "Replace" },
  { id: "create_directory", label: "Created folder", attempt: "Create folder", filter: "Created folders", icon: "FolderPlus" },
  { id: "run_command", label: "Ran command", attempt: "Run command", filter: "Commands", icon: "SquareTerminal" },
  { id: "command_requested", label: "Agent called a command", attempt: "Call a command", filter: "Commands called", icon: "SquareTerminal" },
  { id: "run_cut_off", label: "Run cut off", attempt: "Run cut off", filter: "Runs cut off", icon: "TriangleAlert" },
  { id: "read", label: "Read file", attempt: "Read file", filter: "File reads (outside project)", icon: "FileSearch" },
  { id: "mcp_tool", label: "Used an MCP tool", attempt: "Use an MCP tool", filter: "MCP tools", icon: "Plug" },
  { id: "web", label: "Went online", attempt: "Go online", filter: "Web pages and searches", icon: "Globe" },
  { id: "audit_incomplete", label: "Audit incomplete", attempt: "Audit incomplete", filter: "Incomplete audits", icon: "TriangleAlert" },
  { id: "audit_line_cut", label: "Audit line cut off", attempt: "Audit line cut off", filter: "Cut-off audit lines", icon: "TriangleAlert" },
  { id: "audit_entries_missing", label: "Audit entries missing", attempt: "Audit entries missing", filter: "Missing audit entries", icon: "ShieldX" },
  { id: "audit_gap_acknowledged", label: "Missing entries acknowledged", attempt: "Acknowledge missing entries", filter: "Acknowledged gaps", icon: "TriangleAlert" },
  { id: "approval_requested", label: "Asked for approval", attempt: "Ask for approval", filter: "Approval requests", icon: "ShieldQuestion" },
  { id: "approved", label: "Approved", attempt: "Approve", filter: "Approvals", icon: "ShieldCheck" },
  { id: "declined", label: "Declined", attempt: "Decline", filter: "Declines", icon: "ShieldOff" },
  { id: "voice_message", label: "Spoken request", attempt: "Spoken request", filter: "Spoken requests", icon: "Mic" },
  { id: "permission_mode_changed", label: "Changed permission mode", attempt: "Change permission mode", filter: "Permission mode changes", icon: "SlidersHorizontal" },
  { id: "project_added", label: "Added this project from a phone", attempt: "Add this project from a phone", filter: "Projects added from a phone", icon: "FolderPlus" },
  { id: "agent_stopped", label: "Stopped an agent between requests", attempt: "Stop an agent between requests", filter: "Agents stopped between requests", icon: "Square" },
  { id: "history_cleared", label: "Chats deleted", attempt: "Delete chats", filter: "Deleted chat history", icon: "FileX" },
  { id: "chat_deleted", label: "Deleted chat", attempt: "Delete chat", filter: "Deleted chats", icon: "FileX" },
  { id: "chat_restored", label: "Brought back chat", attempt: "Bring back chat", filter: "Chats brought back", icon: "Undo2" },
  { id: "crash_cleanup_off", label: "No clean-up after a crash", attempt: "No clean-up after a crash", filter: "No clean-up after a crash", icon: "TriangleAlert" },
  { id: "revert", label: "Reverted turn changes", attempt: "Revert turn changes", filter: "Reverts", icon: "Undo2" },
  { id: "revert_refused", label: "Revert refused", attempt: "Revert refused", filter: "Refused reverts", icon: "Ban" },
  { id: "revert_undone", label: "Undid a revert", attempt: "Undo a revert", filter: "Undone reverts", icon: "Undo2" },
  { id: "undo_revert_refused", label: "Undoing a revert refused", attempt: "Undoing a revert refused", filter: "Refused undos of reverts", icon: "Ban" },
  { id: "hmac_replay", label: "Replayed request rejected", attempt: "Replayed request rejected", filter: "Replayed requests", icon: "ShieldX" },
];

const BY_ID = new Map(AUDIT_ACTIONS.map((action) => [action.id, action]));

export function auditActionInfo(actionId) {
  return BY_ID.get(actionId) || null;
}

// "ok" | "blocked" | "failed" | "incomplete"
export function auditEntryStatus(entry) {
  if (!entry || entry.success !== false) return "ok";
  if (["audit_incomplete", "audit_line_cut", "audit_entries_missing"].includes(entry.action)) return "incomplete";
  const detail = String(entry.detail || "").trim().toLowerCase();
  if (detail.startsWith("blocked") || detail.startsWith("rejected") || entry.action === "hmac_replay") return "blocked";
  return "failed";
}

export const AUDIT_STATUS_BADGES = {
  blocked: "Blocked",
  failed: "Failed",
  incomplete: "Incomplete",
};

// Changes Cortex found after a turn that the agent's own edits don't account
// for. Older versions wrote those down like the agent's edits.
const FOUND = { create: "New file while the agent worked", edit: "File changed while the agent worked", delete: "File gone while the agent worked" };

export function auditEntryLabel(entry) {
  if (entry?.source === "cortex" && Object.hasOwn(FOUND, entry.action)) return FOUND[entry.action];
  const info = auditActionInfo(entry?.action);
  if (!info) {
    const raw = String(entry?.action || "").replaceAll("_", " ").trim();
    return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "Agent action";
  }
  return auditEntryStatus(entry) === "ok" ? info.label : info.attempt;
}

// Shortens a long path by cutting the middle, keeping more of the end (the
// file name) than the start. Returns the text unchanged when it fits.
export function middleTruncate(text, max = 72) {
  const value = String(text ?? "");
  if (max < 5 || value.length <= max) return value;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.4);
  const tail = keep - head;
  return `${value.slice(0, head)}…${value.slice(value.length - tail)}`;
}

// Agents wrap commands in a shell: Codex on Windows records
//   "C:\...\powershell.exe" -Command 'npm test'
// and elsewhere  /bin/bash -lc 'ls'. The page shows the command the agent
// meant (`text`) and names the shell; the recorded line stays available.
// Like unwrapShell() in backend/activity.js, but stricter: the program must be
// named exactly like the shell (so "not-powershell.exe" is shown as recorded)
// and only the plain "run this" flags are stripped.
function shellWrapper(names, flags) {
  const program = `(?:${names})(?:\\.exe)?`;
  // "C:\Program Files\PowerShell\7\pwsh.exe" (quoted, spaces allowed) or /bin/bash (bare).
  const executable = `(?:"(?:[^"]*[\\\\/])?${program}"|(?:[^"\\s]*[\\\\/])?${program})`;
  return new RegExp(`^${executable}\\s+${flags}\\s+([\\s\\S]+)$`, "i");
}

const SHELL_WRAPPERS = [
  { shell: "PowerShell", pattern: shellWrapper("powershell|pwsh", "(?:-NoProfile\\s+)?-Command") },
  { shell: "bash", pattern: shellWrapper("bash|sh|zsh", "-l?c") },
  { shell: "cmd", pattern: shellWrapper("cmd", "\\/c") },
];

export function displayCommand(command) {
  const raw = String(command ?? "").trim();
  for (const { shell, pattern } of SHELL_WRAPPERS) {
    const match = raw.match(pattern);
    if (!match) continue;
    const inner = match[1].trim();
    const quote = inner[0];
    if (quote === "'" && inner.endsWith("'") && inner.length >= 2) return { text: inner.slice(1, -1), shell, raw };
    if (quote === '"' && inner.endsWith('"') && inner.length >= 2) {
      return { text: inner.slice(1, -1).replace(/\\(["\\])/g, "$1"), shell, raw };
    }
    return { text: inner, shell, raw };
  }
  return { text: raw, shell: "", raw };
}

// True when every word of the query appears somewhere in the entry.
export function matchesAuditSearch(entry, query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = [
    auditEntryLabel(entry), entry?.command, entry?.path, entry?.old_path, entry?.new_path,
    entry?.detail, entry?.provider, entry?.model, entry?.source, entry?.seq != null ? `#${entry.seq}` : "",
  ].filter(Boolean).join("\n").toLowerCase();
  return words.every((word) => haystack.includes(word));
}

function dayKey(date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

// "Today", "Yesterday", or "13 Nov 2026" in the reader's local time.
export function auditDayLabel(ts, now = new Date()) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  if (dayKey(date) === dayKey(now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(date) === dayKey(yesterday)) return "Yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

// Keeps the order it is given and splits it into runs of the same local day:
// [{ label, entries }].
export function groupAuditByDay(entries, now = new Date()) {
  const groups = [];
  for (const entry of entries || []) {
    const label = auditDayLabel(entry.ts, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.entries.push(entry);
    else groups.push({ label, entries: [entry] });
  }
  return groups;
}
