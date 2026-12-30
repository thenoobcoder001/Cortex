function nowIso() {
  return new Date().toISOString().slice(0, 19);
}

// A chat file can be damaged, or come from a downloaded project: what isn't a
// message, or a step of one, is left out.
function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.filter((message) => message && message.role).map((message) => {
    const { activity } = message;
    if (!activity) return { ...message };
    const steps = Array.isArray(activity.steps) ? activity.steps.filter((step) => step && typeof step === "object") : [];
    return { ...message, activity: { ...activity, steps } };
  });
}

function normalizeChanges(changes) {
  return Array.isArray(changes)
    ? changes
        .filter((change) => change && change.action && change.path)
        .map((change) => ({
          action: String(change.action),
          path: String(change.path),
          oldPath: String(change.oldPath || ""),
          newPath: String(change.newPath || ""),
          diff: String(change.diff || ""),
        }))
    : [];
}

function normalizePlan(plan) {
  if (!plan || typeof plan !== "object") {
    return null;
  }
  const path = String(plan.path || "").trim();
  const content = String(plan.content || "").trim();
  if (!path || !content) {
    return null;
  }
  return {
    path,
    content,
    createdAt: String(plan.createdAt || plan.created_at || ""),
    title: String(plan.title || ""),
  };
}

// A title read from a chat file, which can hold anything.
function chatTitle(value) {
  const title = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return title.slice(0, 200) || "New chat";
}

// An agent's session id, as it may stand on a command line or be typed in the
// terminal, or "". It comes from a chat file, which can hold anything.
function safeSessionId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(id) ? id : "";
}

module.exports = {
  nowIso,
  chatTitle,
  safeSessionId,
  normalizeMessages,
  normalizeChanges,
  normalizePlan,
};
