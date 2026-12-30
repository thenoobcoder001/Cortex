"use strict";

// What a paired phone may see and name, checked for every route in one place
// (server.js). Which routes it may use at all is decided in each route.

const { resolveModelId } = require("./constants");

const NOT_SAVED = "Add this folder on the desktop first.";

// service -> phone -> the model and instructions picked there. They are for
// what is started from that phone and never become the desktop's own.
const picks = new WeakMap();

function phonePick(service, phone) {
  return picks.get(service)?.get(phone) || {};
}

function rememberPhonePick(service, phone, { model, promptPreset }) {
  if (!picks.has(service)) picks.set(service, new Map());
  const pick = { ...phonePick(service, phone) };
  if (model != null) Object.assign(pick, { model: resolveModelId(model), next: true });
  if (promptPreset != null) pick.promptPreset = String(promptPreset);
  picks.get(service).set(phone, pick);
}

// A model picked there is for its new chats and for the next message in the chat
// it was picked in; that chat then goes on with it as its own.
function phoneModel(pick, chatId) {
  return (!chatId || pick.next) && pick.model || "";
}

function phoneModelTaken(service, phone) {
  const pick = phonePick(service, phone);
  if (pick.next) picks.get(service).set(phone, { ...pick, next: false });
}

// Every project folder a request names, wherever it does.
function foldersNamed({ url, body }) {
  return [
    ...url.searchParams.getAll("repoRoot"),
    body?.repoRoot,
    ...(Array.isArray(body?.repoRoots) ? body.repoRoots : []),
  ].filter(Boolean);
}

// An answer or stream event as a phone may get it: no keys, and its own picks.
function forPhone(answer, pick = {}) {
  if (!answer || typeof answer !== "object") return answer;
  const out = { ...answer };
  if (out.snapshot) out.snapshot = forPhone(out.snapshot, pick);
  if (out.config) {
    out.config = { ...out.config, openaiApiKey: "" };
    const model = phoneModel(pick, out.config.activeChatId);
    if (model) Object.assign(out.config, { model, modelNote: "" });
    if (pick.promptPreset) out.config.promptPreset = pick.promptPreset;
  }
  return out;
}

module.exports = { NOT_SAVED, foldersNamed, forPhone, phoneModel, phoneModelTaken, phonePick, rememberPhonePick };
