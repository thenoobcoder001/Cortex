const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  DEFAULT_MODEL,
  GEMINI_MODELS,
  AGY_MODELS,
  GROQ_MODELS,
  CLAUDE_MODELS,
  CLAUDE_DEFAULT_MODEL,
  GEMINI_DEFAULT_MODEL,
  LEGACY_MODEL_IDS,
  resolveModelId,
} = require("../constants");
const { ProjectChatStore } = require("../chatStore");
const { AgyCliProvider, ClaudeCliProvider } = require("../providers");

const currentIds = new Set(
  [...GEMINI_MODELS, ...AGY_MODELS, ...GROQ_MODELS, ...CLAUDE_MODELS].map(([id]) => id),
);

test("default model is one of the offered models", () => {
  assert.ok(currentIds.has(DEFAULT_MODEL), DEFAULT_MODEL);
});

test("every retired model id maps to a model that is still offered", () => {
  for (const [oldId, newId] of Object.entries(LEGACY_MODEL_IDS)) {
    assert.ok(currentIds.has(newId), `${oldId} -> ${newId} is not offered`);
    assert.equal(resolveModelId(oldId), newId);
  }
});

test("resolveModelId maps retired ids and passes others through", () => {
  assert.equal(resolveModelId("gemini-cli:auto-gemini-2.5"), "agy:default");
  assert.equal(resolveModelId("mixtral-8x7b-32768"), "openai/gpt-oss-120b");
  assert.equal(resolveModelId("gemini-1.5-pro"), "gemini-3.1-pro-preview");
  assert.equal(resolveModelId("gemini-cli:gemini-2.5-pro"), "agy:gemini-3.8-flash-high");
  assert.equal(resolveModelId("agy:gemini-3.8-flash-low"), "agy:gemini-3.8-flash-low");
  assert.equal(resolveModelId("  claude:sonnet  "), "claude:claude-sonnet-5-5");
  assert.equal(resolveModelId("claude:claude-fable-5-2"), "claude:claude-fable-5-2");
  assert.equal(resolveModelId("codex:gpt-5.5:high"), "codex:gpt-5.5:high");
  assert.equal(resolveModelId(""), "");
  assert.equal(resolveModelId(null), "");
});

const LISTS = { GEMINI_MODELS, AGY_MODELS, GROQ_MODELS, CLAUDE_MODELS };

test("every offered model id resolves to itself and appears once", () => {
  const seen = new Set();
  for (const [name, list] of Object.entries(LISTS)) {
    for (const [id] of list) {
      assert.equal(resolveModelId(id), id, `${name}: ${id}`);
      assert.ok(!seen.has(id), `${name}: duplicate ${id}`);
      seen.add(id);
    }
  }
});

test("model labels are a plain name, with ' · Effort' only on effort variants", () => {
  for (const [name, list] of Object.entries({ GEMINI_MODELS, AGY_MODELS, CLAUDE_MODELS })) {
    for (const [id, label] of list) {
      assert.ok(label && label === label.trim(), `${name}: ${id}`);
      if (id !== DEFAULT_MODEL) assert.ok(!/[[\]]/.test(label), `${name}: ${id} label has a [tag]: ${label}`);
      const parts = label.split("·");
      const effort = id.match(/-(minimal|low|medium|high|xhigh|max)$/);
      if (name === "AGY_MODELS" && effort) {
        assert.equal(parts.length, 2, `${id}: ${label}`);
        assert.equal(parts[1].trim().toLowerCase(), effort[1], `${id}: ${label}`);
      } else {
        assert.equal(parts.length, 1, `${id}: ${label}`);
      }
    }
  }
});

test("Claude models pass their full name to `claude --model`; old aliases resolve to them", () => {
  const provider = new ClaudeCliProvider(os.tmpdir());
  for (const [id] of CLAUDE_MODELS) {
    const args = provider.buildArgs(id);
    assert.equal(args[args.indexOf("--model") + 1], id.slice("claude:".length));
  }
  assert.deepEqual(CLAUDE_MODELS.map(([id]) => id), [
    "claude:claude-fable-5-2", "claude:claude-opus-5-5", "claude:claude-sonnet-5-5", "claude:claude-haiku-5-5",
  ]);
  assert.equal(resolveModelId("claude:opus"), "claude:claude-opus-5-5");
  assert.equal(resolveModelId("claude:haiku"), "claude:claude-haiku-5-5");
  assert.ok(currentIds.has(CLAUDE_DEFAULT_MODEL));
  assert.ok(currentIds.has(GEMINI_DEFAULT_MODEL));
});

test("retired Gemini API ids map to the current list", () => {
  assert.equal(resolveModelId("gemini-2.5-pro"), "gemini-3.8-flash");
  assert.equal(resolveModelId("gemini-2.5-flash"), "gemini-3.5-flash-lite");
  assert.equal(resolveModelId("gemini-3.1-flash-lite-preview"), "gemini-3.5-flash-lite");
  assert.equal(GEMINI_MODELS[0][0], "gemini-4-carbon");
});

test("a saved chat on a retired model loads with its replacement", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-models-"));
  try {
    const store = new ProjectChatStore(repo);
    const chatId = store.createChat([{ role: "user", content: "hi" }], { model: "llama-3.3-70b-versatile" });
    assert.equal(store.loadChat(chatId).model, "openai/gpt-oss-120b");
    assert.equal(store.listChats()[0].model, "openai/gpt-oss-120b");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("every Gemini CLI id, listed or not, maps to an Antigravity model", () => {
  for (const id of ["gemini-cli:auto", "gemini-cli:manual", "gemini-cli:gemini-3-flash-preview", "gemini-cli:some-future-model"]) {
    assert.ok(resolveModelId(id).startsWith("agy:"), id);
    assert.ok(currentIds.has(resolveModelId(id)), id);
  }
  assert.equal(resolveModelId("gemini-cli:gemini-3-flash-preview"), "agy:gemini-3.8-flash-medium");
  assert.equal(resolveModelId("gemini-cli:some-future-model"), DEFAULT_MODEL);
});

test("a saved Gemini CLI chat loads on Antigravity", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-models-"));
  try {
    const store = new ProjectChatStore(repo);
    const chatId = store.createChat([{ role: "user", content: "hi" }], { model: "gemini-cli:auto" });
    assert.equal(store.loadChat(chatId).model, "agy:default");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("Antigravity passes --model only for a model agy still lists", () => {
  const provider = new AgyCliProvider(os.tmpdir());
  assert.equal(provider.cliModelName("agy:default"), "");
  assert.equal(provider.cliModelName("agy:gemini-3.8-flash-low"), "gemini-3.8-flash-low");
  provider.models = [{ model: "gemini-3.8-flash-high", displayName: "Gemini 3.8 Flash", base: "gemini-3.8-flash", effort: "high" }];
  assert.equal(provider.cliModelName("agy:gemini-3.8-flash-high"), "gemini-3.8-flash-high");
  // Retired since the chat was saved: let agy use its default.
  assert.equal(provider.cliModelName("agy:gemini-3.8-flash-low"), "");
});
