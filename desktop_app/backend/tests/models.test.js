const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  DEFAULT_MODEL,
  AGY_MODELS,
  CLAUDE_EFFORTS,
  CLAUDE_MODELS,
  CLAUDE_DEFAULT_MODEL,
  LEGACY_MODEL_IDS,
  resolveModelId,
} = require("../constants");
const { ProjectChatStore } = require("../chatStore");
const { AgyCliProvider, ClaudeCliProvider } = require("../providers");

// Claude models are offered once per effort level.
const claudeIds = CLAUDE_MODELS.flatMap(([id]) => CLAUDE_EFFORTS.map((effort) => `${id}:${effort}`));
const currentIds = new Set([...AGY_MODELS.map(([id]) => id), ...claudeIds]);

test("default model is one of the offered models", () => {
  assert.ok(currentIds.has(DEFAULT_MODEL), DEFAULT_MODEL);
});

test("every retired model id maps to a model that is still offered", () => {
  for (const [oldId, newId] of Object.entries(LEGACY_MODEL_IDS)) {
    assert.ok(currentIds.has(resolveModelId(newId)), `${oldId} -> ${newId} is not offered`);
    assert.equal(resolveModelId(oldId), resolveModelId(newId));
  }
});

test("resolveModelId maps retired ids and passes current ones through", () => {
  assert.equal(resolveModelId("gemini-cli:auto-gemini-2.5"), "agy:default");
  assert.equal(resolveModelId("agy:gemini-3.8-flash-low"), "agy:gemini-3.8-flash-low");
  assert.equal(resolveModelId("  claude:sonnet  "), "claude:claude-sonnet-5-6:medium");
  assert.equal(resolveModelId("claude:claude-opus-5-5"), "claude:claude-opus-5-5:medium", "a chosen older model is kept");
  assert.equal(resolveModelId("claude:claude-fable-5-2:max"), "claude:claude-fable-5-2:max");
  assert.equal(resolveModelId("codex:gpt-5.5:high"), "codex:gpt-5.5:high");
  assert.equal(resolveModelId(""), "");
  assert.equal(resolveModelId(null), "");
});

const LISTS = { AGY_MODELS, CLAUDE_MODELS: claudeIds.map((id) => [id]) };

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
  for (const [name, list] of Object.entries({ AGY_MODELS, CLAUDE_MODELS })) {
    for (const [id, label] of list) {
      assert.ok(label && label === label.trim(), `${name}: ${id}`);
      if (id !== DEFAULT_MODEL) assert.ok(!/[[\]]/.test(label), `${name}: ${id} label has a [tag]: ${label}`);
      const parts = label.split("·");
      const effort = id.match(/-(minimal|low|medium|high|xhigh|max)$/);
      if (name === "AGY_MODELS" && effort) {
        assert.equal(parts.length, 2, `${id}: ${label}`);
        assert.equal(parts[1].trim().toLowerCase().replace("extra high", "xhigh"), effort[1], `${id}: ${label}`);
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
    "claude:claude-fable-5-2", "claude:claude-opus-5-6", "claude:claude-sonnet-5-6", "claude:claude-haiku-5-5",
    "claude:claude-opus-5-5", "claude:claude-sonnet-5-5",
  ]);
  assert.equal(resolveModelId("claude:opus"), "claude:claude-opus-5-6:medium");
  assert.equal(resolveModelId("claude:haiku"), "claude:claude-haiku-5-5:medium");
  assert.ok(currentIds.has(CLAUDE_DEFAULT_MODEL));
});

test("every Claude model has its effort levels, passed on as `claude --effort`", () => {
  const { models } = require("../sessionSnapshot");
  const opus = models({}).filter((model) => model.subGroup === "claude:claude-opus-5-6");
  assert.deepEqual(opus.map((model) => model.label.split(" · ")[1]), ["Low", "Medium", "High", "Extra High", "Max"]);
  assert.equal(models({}).filter((model) => model.group === "Claude" && model.standard).map((model) => model.id).join(), CLAUDE_DEFAULT_MODEL);
  const provider = new ClaudeCliProvider(os.tmpdir());
  for (const { id } of opus) {
    const args = provider.buildArgs(id);
    assert.equal(args[args.indexOf("--model") + 1], "claude-opus-5-6");
    assert.equal(args[args.indexOf("--effort") + 1], id.split(":")[2]);
  }
  assert.ok(!provider.buildArgs("claude:claude-opus-5-6:silly").includes("--effort"));
});

test("models of the removed API providers resolve to nothing, and their chats still load", () => {
  const removed = ["openai/gpt-oss-120b", "llama-3.3-70b-versatile", "gemini-4-neon", "gemini-2.5-pro"];
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-models-"));
  try {
    const store = new ProjectChatStore(repo);
    for (const model of removed) {
      assert.equal(resolveModelId(model), "", model);
      const chatId = store.createChat([{ role: "user", content: "hi" }], { model });
      assert.equal(store.loadChat(chatId).messages.length, 1);
    }
    assert.equal(store.listChats().length, removed.length);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("every Gemini CLI id, listed or not, maps to an Antigravity model", () => {
  for (const id of ["gemini-cli:auto", "gemini-cli:manual", "gemini-cli:gemini-3-flash-preview", "gemini-cli:some-future-model"]) {
    assert.ok(resolveModelId(id).startsWith("agy:"), id);
    assert.ok(currentIds.has(resolveModelId(id)), id);
  }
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
