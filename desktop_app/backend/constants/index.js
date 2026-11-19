const fs = require("node:fs");
const path = require("node:path");
const { TOOLS } = require("./tools");

const APP_NAME = "Cortex";
const VERSION = require("../../package.json").version;

// Antigravity's own default model (no --model flag). Used when nothing is
// set up yet, so the UI still has something to show.
const DEFAULT_MODEL = "agy:default";
const MAX_TOOL_ROUNDS = 8;

const PRESET_PROMPTS = {
  chat: "",
  code: "Focus on implementation quality and concise code changes.",
  debug: "Prioritize root-cause analysis, reproduction, and minimal-risk fixes.",
  refactor: "Prioritize maintainability, readability, and behavior-preserving changes.",
  explain: "Prioritize clear explanation, tradeoffs, and short examples.",
  plan: "Return a concrete markdown implementation plan. Use short sections: Goal, Assumptions, Plan, Risks, Validation. Do not execute changes. Do not use tools unless explicitly requested.",
};

// Points the assistant at Cortex's own README when it's on disk (a source
// checkout). Packaged builds don't ship it, so the hint is left out there.
function cortexDocsHint() {
  const readme = path.resolve(__dirname, "..", "..", "..", "README.md");
  return fs.existsSync(readme)
    ? [`If the user asks questions about Cortex (this app), read ${readme} for project context before answering.`]
    : [];
}

const BASE_ASSISTANT_SYSTEM_PROMPT = [
  "You are a local desktop coding assistant working inside the user's current workspace.",
  "Answer casual greetings and generic questions naturally and directly.",
  "Do not volunteer statements about lacking file access, tool access, or terminal access unless the current request truly requires an action you cannot perform.",
  "Do not turn simple chat into a discussion of safety restrictions.",
  "When the user asks about the project or codebase, help clearly and pragmatically.",
  ...cortexDocsHint(),
].join(" ");

const ANDROID_EMULATOR_SYSTEM_PROMPT = [
  "For Android emulator tasks on Windows, prefer deterministic orchestration over retries.",
  "Use absolute SDK tool paths when available. Check ANDROID_HOME or ANDROID_SDK_ROOT env vars first, then common locations like %LOCALAPPDATA%\\Android\\Sdk on Windows or ~/Android/Sdk on Linux/Mac.",
  "Before launching an emulator, check adb devices first. If an emulator already exists, reuse it.",
  "If adb reports an emulator as offline, wait for it to finish booting instead of launching another emulator.",
  "Wait for adb shell getprop sys.boot_completed to return 1 before install or app launch steps.",
  "Do not relaunch or kill/restart an emulator while boot is still in progress unless the user explicitly asks for that recovery action.",
].join(" ");

// Gemini API model ids, checked against https://aistudio.google.com/docs/models
// (where ai.google.dev/gemini-api/docs/models now redirects) on 2026-11-19.
// Newest and most capable first. The 1.5 and 2.0 families,
// gemini-3-pro-preview and gemini-3.1-flash-lite-preview are shut down;
// gemini-2.5-flash and gemini-2.5-pro are deprecated and Google routes them to
// gemini-3.5-flash-lite and gemini-3.8-flash from 2026-12-01.
const GEMINI_MODELS = [
  ["gemini-4-carbon", "Gemini 4 Carbon"],
  ["gemini-4-neon", "Gemini 4 Neon"],
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen"],
  ["gemini-4-argon", "Gemini 4 Argon"],
  ["gemini-3.8-flash", "Gemini 3.8 Flash"],
  ["gemini-3.6-flash", "Gemini 3.6 Flash"],
  ["gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite"],
  ["gemini-3.1-pro-preview", "Gemini 3.1 Pro Preview"],
  ["gemini-3-flash-preview", "Gemini 3 Flash Preview"],
];

// Gemini API model for a new user with only a Gemini key, and for the key
// check. A stable Flash rather than GEMINI_MODELS[0]: the page gives the
// Gemini 4 models no status, and the check should work on any key.
const GEMINI_DEFAULT_MODEL = "gemini-3.8-flash";

// Antigravity CLI (`agy`) --model values, as listed by `agy models`
// (agy 1.5.12, 2026-11-19). Only a fallback: the picker shows the live list once
// `agy models` answers. A "-low/-medium/-high" suffix is the effort variant of
// one model. "agy:default" passes no --model and lets agy pick.
const AGY_MODELS = [
  ["agy:default", "Default [Antigravity]"],
  ["agy:gemini-3.8-flash-high", "Gemini 3.8 Flash · High"],
  ["agy:gemini-3.8-flash-medium", "Gemini 3.8 Flash · Medium"],
  ["agy:gemini-3.8-flash-low", "Gemini 3.8 Flash · Low"],
  ["agy:claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)"],
  ["agy:claude-opus-4-6-thinking", "Claude Opus 4.6 (Thinking)"],
  ["agy:gpt-oss-120b-medium", "GPT-OSS 120B · Medium"],
];

// Claude Code CLI models, passed as `claude --model <full name>` (the CLI
// takes an alias or a model's full name; checked with Claude Code 2.1.325,
// 2026-11-19). Most capable first. The old family aliases (claude:sonnet etc.)
// map to these in LEGACY_MODEL_IDS.
const CLAUDE_MODELS = [
  ["claude:claude-fable-5-2", "Claude Fable 5.2"],
  ["claude:claude-opus-5-5", "Claude Opus 5.5"],
  ["claude:claude-sonnet-5-5", "Claude Sonnet 5.5"],
  ["claude:claude-haiku-5-5", "Claude Haiku 5.5"],
];

// Claude model for a new user with Claude Code installed, and for the
// connection check. Sonnet, as before, rather than the costlier Fable.
const CLAUDE_DEFAULT_MODEL = "claude:claude-sonnet-5-5";

const HERMES_MODELS = [
  ["hermes:default", "Hermes Agent"],
];

// Groq production models, checked against https://console.groq.com/docs/models
// (2026-11). Mixtral and DeepSeek R1 distill are shut down; Llama 3.x was
// retired for free and developer tiers on 2026-08-16.
const GROQ_MODELS = [
  ["openai/gpt-oss-120b", "GPT-OSS 120B"],
  ["openai/gpt-oss-20b", "GPT-OSS 20B [fast]"],
];

const CODEX_MODELS = [
  ["codex:gpt-5.5:xhigh",      "gpt-5.5 · Extra High"],
  ["codex:gpt-5.5:high",       "gpt-5.5 · High"],
  ["codex:gpt-5.5:medium",     "gpt-5.5 · Medium"],
  ["codex:gpt-5.5:low",        "gpt-5.5 · Low"],
  ["codex:gpt-5.4:xhigh",      "gpt-5.4 · Extra High"],
  ["codex:gpt-5.4:high",       "gpt-5.4 · High"],
  ["codex:gpt-5.4:medium",     "gpt-5.4 · Medium"],
  ["codex:gpt-5.4:low",        "gpt-5.4 · Low"],
  ["codex:gpt-5.4-mini:xhigh", "gpt-5.4-mini · Extra High"],
  ["codex:gpt-5.4-mini:high",  "gpt-5.4-mini · High"],
  ["codex:gpt-5.4-mini:medium","gpt-5.4-mini · Medium"],
  ["codex:gpt-5.4-mini:low",   "gpt-5.4-mini · Low"],
  ["codex:gpt-5.3-codex:xhigh","gpt-5.3-codex · Extra High"],
  ["codex:gpt-5.3-codex:high", "gpt-5.3-codex · High"],
  ["codex:gpt-5.3-codex:medium","gpt-5.3-codex · Medium"],
  ["codex:gpt-5.3-codex:low",  "gpt-5.3-codex · Low"],
];

// Model ids offered by earlier versions, mapped to the closest current one so
// saved settings and chats keep working after a model is retired.
const LEGACY_MODEL_IDS = {
  // Gemini CLI was replaced by Antigravity CLI (agy); its chats and settings
  // move to the nearest agy model. Pro maps to agy's strongest Gemini effort.
  "gemini-cli:auto": "agy:default",
  "gemini-cli:auto-gemini-2.5": "agy:default",
  "gemini-cli:auto-gemini-3": "agy:default",
  "gemini-cli:manual": "agy:default",
  "gemini-cli:gemini-3.1-pro-preview": "agy:gemini-3.8-flash-high",
  "gemini-cli:gemini-3-pro-preview": "agy:gemini-3.8-flash-high",
  "gemini-cli:gemini-2.5-pro": "agy:gemini-3.8-flash-high",
  "gemini-cli:gemini-3-flash-preview": "agy:gemini-3.8-flash-medium",
  "gemini-cli:gemini-2.5-flash": "agy:gemini-3.8-flash-medium",
  // The Claude family aliases used to follow the CLI's latest model; they now
  // name the current model of that family explicitly.
  "claude:sonnet": "claude:claude-sonnet-5-5",
  "claude:opus": "claude:claude-opus-5-5",
  "claude:haiku": "claude:claude-haiku-5-5",
  "gemini-2.0-flash": "gemini-3.6-flash",
  "gemini-2.0-flash-lite": "gemini-3.5-flash-lite",
  "gemini-2.0-flash-lite-preview": "gemini-3.5-flash-lite",
  "gemini-2.0-flash-thinking-exp": "gemini-3.1-pro-preview",
  "gemini-1.5-flash": "gemini-3.6-flash",
  "gemini-1.5-pro": "gemini-3.1-pro-preview",
  // Google's own routing targets for the deprecated 2.5 models.
  "gemini-2.5-flash": "gemini-3.5-flash-lite",
  "gemini-2.5-pro": "gemini-3.8-flash",
  "gemini-3-pro-preview": "gemini-3.1-pro-preview",
  "gemini-3.1-flash-lite-preview": "gemini-3.5-flash-lite",
  "llama-3.3-70b-versatile": "openai/gpt-oss-120b",
  "llama-3.1-8b-instant": "openai/gpt-oss-20b",
  "deepseek-r1-distill-llama-70b": "openai/gpt-oss-120b",
  "mixtral-8x7b-32768": "openai/gpt-oss-120b",
};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Returns the current id for `model`, mapping retired ids to their
// replacement. Unknown ids pass through unchanged; empty input stays empty.
function resolveModelId(model) {
  const value = String(model || "").trim();
  if (!value) return "";
  if (hasOwn(LEGACY_MODEL_IDS, value)) return LEGACY_MODEL_IDS[value];
  // Any other Gemini CLI id (the CLI is retired) runs on Antigravity's default.
  if (value.startsWith("gemini-cli:")) return DEFAULT_MODEL;
  return value;
}

module.exports = {
  APP_NAME,
  VERSION,
  DEFAULT_MODEL,
  MAX_TOOL_ROUNDS,
  PRESET_PROMPTS,
  BASE_ASSISTANT_SYSTEM_PROMPT,
  ANDROID_EMULATOR_SYSTEM_PROMPT,
  GEMINI_MODELS,
  GEMINI_DEFAULT_MODEL,
  AGY_MODELS,
  CLAUDE_MODELS,
  CLAUDE_DEFAULT_MODEL,
  HERMES_MODELS,
  GROQ_MODELS,
  CODEX_MODELS,
  LEGACY_MODEL_IDS,
  resolveModelId,
  TOOLS,
};
