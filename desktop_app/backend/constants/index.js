const fs = require("node:fs");
const path = require("node:path");

const APP_NAME = "Cortex";
const VERSION = require("../../package.json").version;

// Antigravity's own default model (no --model flag). Used when nothing is
// set up yet, so the UI still has something to show.
const DEFAULT_MODEL = "agy:default";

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

// Antigravity CLI (`agy`) --model values, as listed by `agy models`
// (agy 1.6.4, 2026-12-28). Only a fallback: the picker shows the live list once
// `agy models` answers. A "-low/-medium/-high" suffix is the effort variant of
// one model. "agy:default" passes no --model and lets agy pick.
const AGY_MODELS = [
  ["agy:default", "Default [Antigravity]"],
  ["agy:gemini-4-neon-low", "Gemini Neon · Low"],
  ["agy:gemini-4-neon-medium", "Gemini Neon · Medium"],
  ["agy:gemini-4-neon-high", "Gemini Neon · High"],
  ["agy:gemini-4-neon-xhigh", "Gemini Neon · Extra High"],
  ["agy:gemini-4-carbon-low", "Gemini Carbon · Low"],
  ["agy:gemini-4-carbon-medium", "Gemini Carbon · Medium"],
  ["agy:gemini-4-carbon-high", "Gemini Carbon · High"],
  ["agy:gemini-helium-low", "Gemini Helium · Low"],
  ["agy:gemini-helium-medium", "Gemini Helium · Medium"],
  ["agy:gemini-helium-high", "Gemini Helium · High"],
  ["agy:gemini-helium-xhigh", "Gemini Helium · Extra High"],
  ["agy:gemini-4-hydrogen-low", "Gemini Hydrogen · Low"],
  ["agy:gemini-4-hydrogen-medium", "Gemini Hydrogen · Medium"],
  ["agy:gemini-4-hydrogen-high", "Gemini Hydrogen · High"],
  ["agy:gemini-4-hydrogen-xhigh", "Gemini Hydrogen · Extra High"],
  ["agy:gemini-pro-orchestrator-neon", "Orchestrator (Neon)"],
  ["agy:gemini-pro-orchestrator", "Orchestrator (Carbon)"],
  ["agy:claude-opus-5-5-low", "Claude Opus 5.5 · Low"],
  ["agy:claude-opus-5-5-medium", "Claude Opus 5.5 · Medium"],
  ["agy:claude-opus-5-5-high", "Claude Opus 5.5 · High"],
  ["agy:claude-sonnet-5-5-low", "Claude Sonnet 5.5 · Low"],
  ["agy:claude-sonnet-5-5-medium", "Claude Sonnet 5.5 · Medium"],
  ["agy:claude-sonnet-5-5-high", "Claude Sonnet 5.5 · High"],
];

// Claude Code CLI models, passed as `claude --model <full name>` (the CLI
// takes an alias or a model's full name; each new one checked with Claude Code
// 2.1.346, 2026-12-28). Current models first, most capable at the top, then the
// previous versions. The old family aliases (claude:sonnet etc.) map to the
// current ones in LEGACY_MODEL_IDS.
const CLAUDE_MODELS = [
  ["claude:claude-fable-5-2", "Claude Fable 5.2"],
  ["claude:claude-opus-5-6", "Claude Opus 5.6"],
  ["claude:claude-sonnet-5-6", "Claude Sonnet 5.6"],
  ["claude:claude-haiku-5-5", "Claude Haiku 5.5"],
  ["claude:claude-opus-5-5", "Claude Opus 5.5"],
  ["claude:claude-sonnet-5-5", "Claude Sonnet 5.5"],
];

// `claude --effort` levels. Every model above takes all five, and medium is
// the default of each (code.claude.com/docs/en/model-config, 2026-12-28).
// Ids end in the level, as Codex's do: "claude:claude-opus-5-6:high".
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const CLAUDE_DEFAULT_EFFORT = "medium";

// Claude model for a new user with Claude Code installed, and for the
// connection check. Sonnet, as before, rather than the costlier Fable.
const CLAUDE_DEFAULT_MODEL = `claude:claude-sonnet-5-6:${CLAUDE_DEFAULT_EFFORT}`;

const HERMES_MODELS = [
  ["hermes:default", "Hermes Agent"],
];

// Only a fallback, like AGY_MODELS: the picker shows what `codex app-server`
// lists for the account (Codex 0.177.4, 2026-12-28). The first one is the default.
const CODEX_MODELS = [
  ["codex:gpt-6-luna:medium", "GPT-6-Luna · Medium"],
  ["codex:gpt-6-luna:low", "GPT-6-Luna · Low"],
  ["codex:gpt-6-luna:high", "GPT-6-Luna · High"],
  ["codex:gpt-6-luna:xhigh", "GPT-6-Luna · Extra High"],
  ["codex:gpt-6-luna:max", "GPT-6-Luna · Max"],
  ["codex:gpt-5.6-luna:medium", "GPT-5.6-Luna · Medium"],
  ["codex:gpt-5.6-luna:low", "GPT-5.6-Luna · Low"],
  ["codex:gpt-5.6-luna:high", "GPT-5.6-Luna · High"],
  ["codex:gpt-5.6-luna:xhigh", "GPT-5.6-Luna · Extra High"],
  ["codex:gpt-5.6-luna:max", "GPT-5.6-Luna · Max"],
];

// Model ids offered by earlier versions, mapped to the closest current one so
// saved settings and chats keep working after a model is retired.
const LEGACY_MODEL_IDS = {
  // The Claude family aliases used to follow the CLI's latest model; they now
  // name the current model of that family explicitly.
  "claude:sonnet": "claude:claude-sonnet-5-6",
  "claude:opus": "claude:claude-opus-5-6",
  "claude:haiku": "claude:claude-haiku-5-5",
};

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const CLI_MODEL_ID = /^(codex|claude|agy|hermes):(?!-)/; // "-" would be read as an option

// Returns the current id for `model`, mapping retired ids to their
// replacement. Ids of the removed API providers (Groq, Gemini API) become "",
// so old chats and settings that used them fall back to the selected model.
function resolveModelId(model) {
  const value = String(model || "").trim();
  if (!value) return "";
  if (hasOwn(LEGACY_MODEL_IDS, value)) return resolveModelId(LEGACY_MODEL_IDS[value]);
  // Saved before Claude models had an effort level.
  if (CLAUDE_MODELS.some(([id]) => id === value)) return `${value}:${CLAUDE_DEFAULT_EFFORT}`;
  // Antigravity replaced the Gemini CLI; it picks its own default model.
  if (value.startsWith("gemini-cli:")) return DEFAULT_MODEL;
  return CLI_MODEL_ID.test(value) ? value : "";
}

module.exports = {
  APP_NAME,
  VERSION,
  DEFAULT_MODEL,
  PRESET_PROMPTS,
  BASE_ASSISTANT_SYSTEM_PROMPT,
  ANDROID_EMULATOR_SYSTEM_PROMPT,
  AGY_MODELS,
  CLAUDE_EFFORTS,
  CLAUDE_MODELS,
  CLAUDE_DEFAULT_MODEL,
  HERMES_MODELS,
  CODEX_MODELS,
  LEGACY_MODEL_IDS,
  resolveModelId,
};
