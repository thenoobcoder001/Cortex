"use strict";

// What earlier conversation a provider sees when it starts without its own
// session (a switch to another provider, or a CLI session that was reset).
//
// - carryContext: the most recent messages within a character budget, never
//   fewer than the "Cross-model context carry" setting, plus the chat's first
//   request when it fell outside the budget (it usually says what the whole
//   chat is about).
// - What a reply did (files edited, commands and how they ended) goes with it,
//   as the text alone often doesn't say. A request that never got a reply is
//   marked, and what was left out can be looked up in the saved chat.
// - labelReplies: earlier assistant replies written by a different model are
//   marked "[Earlier reply from <model>]" so the new model doesn't take them
//   for its own.

const DEFAULT_CARRY_CHARS = 24000;
const FIRST_MESSAGE_MAX_CHARS = 4000;

const WORK_MAX_CHARS = 700;
const STEP_MAX_CHARS = 110;

function contentLength(message) {
  return String(message?.content || "").length;
}

// "[Work done for this reply: edited a.js; ran npm test (failed)]"
function workDone(message) {
  const steps = (Array.isArray(message?.activity?.steps) ? message.activity.steps : [])
    .filter((step) => ["edit", "command"].includes(step?.kind) && step.label);
  const lines = [];
  let room = WORK_MAX_CHARS;
  // The last steps say how it ended.
  for (const step of [...steps].reverse()) {
    const label = String(step.label).replace(/\s+/g, " ").trim();
    const short = label.length > STEP_MAX_CHARS ? `${label.slice(0, STEP_MAX_CHARS)}...` : label;
    const line = `${step.kind === "edit" ? "edited" : "ran"} ${short}${step.status === "failed" || step.status === "error" ? " (failed)" : ""}`;
    if (lines.includes(line)) continue;
    if (line.length > room) break;
    room -= line.length;
    lines.unshift(line);
  }
  return lines.length ? `[Work done for this reply: ${lines.join("; ")}]` : "";
}

const NO_REPLY = "[This request got no saved reply, because Cortex closed or the reply failed. Part of the work may already be in the project's files, so check them first.]";

function withWork(turns) {
  return turns.map((message, index) => {
    const note = message.role === "assistant" ? workDone(message) : index === turns.length - 1 ? NO_REPLY : "";
    return note ? { ...message, content: `${String(message.content || "")}\n${note}` } : message;
  });
}

function conversation(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => ["user", "assistant"].includes(String(message?.role || "")));
}

// minMessages: the setting (0 carries nothing). charBudget: total characters
// to fill beyond that minimum. savedAt: the chat's file, for what is left out.
function carryContext(messages, { minMessages = 5, charBudget = DEFAULT_CARRY_CHARS, savedAt = "" } = {}) {
  const turns = withWork(conversation(messages));
  const minimum = Math.max(0, Math.trunc(Number(minMessages) || 0));
  if (!minimum || !turns.length) return [];
  let start = turns.length;
  let used = 0;
  while (start > 0) {
    const next = turns[start - 1];
    const size = contentLength(next);
    const withinMinimum = turns.length - start < minimum;
    if (!withinMinimum && used + size > charBudget) break;
    used += size;
    start -= 1;
  }
  const kept = turns.slice(start);
  const firstUserIndex = turns.findIndex((message) => message.role === "user");
  if (firstUserIndex >= 0 && firstUserIndex < start) {
    const first = turns[firstUserIndex];
    const text = String(first.content || "");
    const clipped = text.length > FIRST_MESSAGE_MAX_CHARS ? `${text.slice(0, FIRST_MESSAGE_MAX_CHARS)}\n... (truncated)` : text;
    const skipped = start - firstUserIndex - 1;
    const where = savedAt ? `; the whole chat is saved in ${savedAt}, read it only if you need something from there` : "";
    const note = skipped > 0 ? `[First message in this chat; ${skipped} later message${skipped === 1 ? "" : "s"} left out${where}]` : "[First message in this chat]";
    return [{ ...first, content: `${note}\n${clipped}` }, ...kept];
  }
  return kept;
}

const withoutEffort = (model) => String(model || "").replace(/[:-](?:minimal|low|medium|high|xhigh|max|ultra)$/, "");

// currentModel: the model about to answer. fallbackModel: who wrote replies
// that predate per-message models ("" leaves those unlabelled).
function labelReplies(messages, { currentModel = "", fallbackModel = "" } = {}) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    if (String(message?.role || "") !== "assistant") return message;
    const author = String(message.model || fallbackModel || "");
    if (!author || withoutEffort(author) === withoutEffort(currentModel)) return message;
    return { ...message, content: `[Earlier reply from ${author}]\n${String(message.content || "")}` };
  });
}

module.exports = {
  DEFAULT_CARRY_CHARS,
  FIRST_MESSAGE_MAX_CHARS,
  carryContext,
  labelReplies,
};
