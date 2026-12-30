const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DEFAULT_MODEL, CODEX_MODELS, CLAUDE_DEFAULT_MODEL } = require("../constants");
const { firstInstalledModel, isExplicitModelChoice } = require("../defaultModel");
const { DesktopSessionService } = require("../sessionService");

function cli(available) {
  return {
    available,
    connected: available,
    sessionId: "",
    sessionMode: "fresh",
    setRepoRoot() {},
    setApiKey() {},
  };
}

function providers({ claude = false, codex = false, agy = false, hermes = false } = {}) {
  return {
    claudeProvider: cli(claude),
    codexProvider: cli(codex),
    agyProvider: cli(agy),
    hermesProvider: cli(hermes),
  };
}

class MemoryConfig {
  constructor(repoRoot, { model = "", modelExplicit = null } = {}) {
    this.repoRoot = repoRoot;
    this.path = "";
    this.activeChatId = "";
    this.model = model;
    this.modelExplicit = modelExplicit;
    this.apiKey = "";
    this.geminiApiKey = "";
    this.openaiApiKey = "";
    this.promptPreset = "code";
    this.toolSafetyMode = "write";
    this.assistantMemory = "";
    this.contextCarryMessages = 5;
    this.activeRuns = [];
    this.interruptedRuns = [];
    this.saves = 0;
  }

  save() { this.saves += 1; }
  reset() { this.model = ""; this.modelExplicit = false; }
  deleteFile() {}
}

function makeService(config, installed) {
  return new DesktopSessionService({
    config,
    repoRoot: config.repoRoot,
    ...providers(installed),
  });
}

function tempRepo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cortex-default-model-"));
}

test("first installed provider follows Claude, Codex, Antigravity, Hermes, API keys", () => {
  const codexDefault = CODEX_MODELS[0][0];
  assert.equal(firstInstalledModel(providers({ claude: true, codex: true, agy: true })), CLAUDE_DEFAULT_MODEL);
  assert.equal(firstInstalledModel(providers({ codex: true, agy: true })), codexDefault);
  assert.equal(firstInstalledModel(providers({ agy: true, hermes: true })), "agy:default");
  assert.equal(firstInstalledModel(providers({ hermes: true })), "hermes:default");
  assert.equal(firstInstalledModel(providers()), DEFAULT_MODEL);
});

test("codex default comes from the service's live model list when it has one", () => {
  const service = { ...providers({ codex: true }), defaultCodexModelId: () => "codex:gpt-5.5:medium" };
  assert.equal(firstInstalledModel(service), "codex:gpt-5.5:medium");
});

test("explicit-choice detection keeps picked models and drops the old unpicked default", () => {
  const noAgy = providers({ claude: true });
  const withAgy = providers({ agy: true });
  assert.equal(isExplicitModelChoice({ model: "" }, noAgy), false);
  assert.equal(isExplicitModelChoice({ model: "claude:opus", modelExplicit: true }, noAgy), true);
  assert.equal(isExplicitModelChoice({ model: "claude:opus", modelExplicit: false }, noAgy), false);
  // Configs saved before the flag existed.
  assert.equal(isExplicitModelChoice({ model: "codex:gpt-5.4:high", modelExplicit: null }, noAgy), true);
  assert.equal(isExplicitModelChoice({ model: DEFAULT_MODEL, modelExplicit: null }, noAgy), false);
  assert.equal(isExplicitModelChoice({ model: DEFAULT_MODEL, modelExplicit: null }, withAgy), true);
  // The default saved before Gemini CLI was replaced by Antigravity.
  assert.equal(isExplicitModelChoice({ model: "gemini-cli:auto", modelExplicit: null }, noAgy), false);
  assert.equal(isExplicitModelChoice({ model: "gemini-cli:auto", modelExplicit: null }, withAgy), true);
});

test("fresh config with only Claude and Codex installed defaults to Claude, not Antigravity", () => {
  const repo = tempRepo();
  const config = new MemoryConfig(repo);
  const service = makeService(config, { claude: true, codex: true });
  assert.equal(service.snapshot({ lite: true }).config.model, CLAUDE_DEFAULT_MODEL);
  // New chats pick it up too.
  service.newChat(null, { lite: true });
  assert.equal(service.chatStore.loadChat(service.activeChatId).model, CLAUDE_DEFAULT_MODEL);
  // Saved as an automatic pick, not a user choice.
  assert.equal(config.modelExplicit, false);
});

test("a config holding the old Gemini CLI default is moved when Antigravity is missing", () => {
  const repo = tempRepo();
  const service = makeService(new MemoryConfig(repo, { model: "gemini-cli:auto" }), { codex: true });
  assert.equal(service.model, CODEX_MODELS[0][0]);
});

test("a config holding the old Gemini CLI default moves to Antigravity when agy is installed", () => {
  const repo = tempRepo();
  const service = makeService(new MemoryConfig(repo, { model: "gemini-cli:auto" }), { codex: true, agy: true });
  assert.equal(service.model, "agy:default");
});

test("a picked Gemini CLI model loads as its Antigravity replacement", () => {
  const repo = tempRepo();
  const service = makeService(new MemoryConfig(repo, { model: "gemini-cli:gemini-3.1-pro-preview", modelExplicit: true }), { agy: true });
  assert.equal(service.model, "agy:default");
});

test("a model the user picked is kept even when a preferred provider is installed", () => {
  const repo = tempRepo();
  const config = new MemoryConfig(repo);
  const first = makeService(config, { claude: true, codex: true });
  first.updateConfig({ model: "codex:gpt-5.4:high" }, { lite: true });
  assert.equal(config.model, "codex:gpt-5.4:high");
  assert.equal(config.modelExplicit, true);

  // Next launch: Claude is still preferred, but the pick stays.
  const second = makeService(config, { claude: true, codex: true });
  assert.equal(second.model, "codex:gpt-5.4:high");

  // Picking Antigravity explicitly sticks too, installed or not.
  second.updateConfig({ model: "agy:gemini-3.8-flash-low" }, { lite: true });
  const third = makeService(config, { claude: true });
  assert.equal(third.model, "agy:gemini-3.8-flash-low");
});

test("an automatic default follows an agent installed later", () => {
  const repo = tempRepo();
  const service = makeService(new MemoryConfig(repo), {});
  assert.equal(service.model, DEFAULT_MODEL);
  service.hermesProvider.available = true;
  service.updateConfig({}, { lite: true });
  assert.equal(service.model, "hermes:default");
});

test("clearing settings returns to the first installed provider", () => {
  const repo = tempRepo();
  const config = new MemoryConfig(repo, { model: "claude:opus", modelExplicit: true });
  const service = makeService(config, { codex: true });
  assert.equal(service.model, "claude:claude-opus-5-6:medium");
  service.deleteSettingsFile();
  assert.equal(service.model, CODEX_MODELS[0][0]);
  assert.equal(service.modelExplicit, false);
});

test("a new chat starts at the default effort, on models that have it", () => {
  const service = makeService(new MemoryConfig(tempRepo(), { model: "claude:claude-haiku-5-5:max", modelExplicit: true }), { claude: true, agy: true });
  const startWith = (model) => {
    if (model) service.updateConfig({ model });
    service.newChat(null, { lite: true });
    return service.chatStore.loadChat(service.activeChatId).model;
  };
  assert.equal(startWith(), "claude:claude-haiku-5-5:max", "unset: as last time");
  assert.equal(service.updateConfig({ defaultEffort: "low" }).config.defaultEffort, "low");
  assert.equal(service.model, "claude:claude-haiku-5-5:max", "the open chat keeps its own");
  assert.equal(startWith(), "claude:claude-haiku-5-5:low");
  assert.equal(startWith("agy:default"), "agy:default");
  service.agyModels = ["high", "xhigh"].map((effort) => ({ model: `gemini-9-${effort}`, displayName: "Gemini 9", effort, base: "gemini-9" }));
  assert.equal(startWith("agy:gemini-9-xhigh"), "agy:gemini-9-xhigh");
  service.updateConfig({ defaultEffort: "high" });
  assert.equal(startWith("agy:gemini-9-xhigh"), "agy:gemini-9-high");
  assert.throws(() => service.updateConfig({ defaultEffort: "sky-high" }), /effort/);
});

// Two chats with a reply each: one by Claude, one by Codex.
function twoChats(installed = { claude: true, codex: true }) {
  const config = new MemoryConfig(tempRepo(), { model: "claude:claude-haiku-5-5:low", modelExplicit: true });
  const service = makeService(config, installed);
  const said = [{ role: "user", content: "go" }, { role: "assistant", content: "ok" }];
  const claude = service.chatStore.createChat(said, { model: "claude:claude-opus-5-6:high" });
  const codex = service.chatStore.createChat(said, { model: "codex:gpt-5.4:high" });
  return { config, service, claude, codex };
}

test("a chat goes on with its own model, and new chats with the one picked last", () => {
  const { config, service, claude, codex } = twoChats();
  assert.equal(service.activateChat(codex).config.model, "codex:gpt-5.4:high");
  assert.equal(service.activateChat(claude).config.model, "claude:claude-opus-5-6:high");
  assert.equal(config.model, "claude:claude-haiku-5-5:low", "opening a chat picks nothing");
  assert.equal(service.newChat().config.model, "claude:claude-haiku-5-5:low");

  // Picking one in a chat stays there, also over a restart.
  service.activateChat(claude);
  service.updateConfig({ model: "claude:claude-sonnet-5-5:medium" });
  assert.equal(service.activateChat(codex).config.model, "codex:gpt-5.4:high");
  assert.equal(service.activateChat(claude).config.model, "claude:claude-sonnet-5-5:medium");
  const again = makeService(config, { claude: true, codex: true });
  assert.equal(again.model, "claude:claude-sonnet-5-5:medium");
  assert.equal(again.chatStore.loadChat(claude).model, "claude:claude-opus-5-6:high", "its last reply was by this one");
  assert.equal(again.activateChat(codex).config.model, "codex:gpt-5.4:high");
  assert.equal(again.newChat().config.model, "claude:claude-sonnet-5-5:medium");
  assert.equal(again.deleteChat(again.activeChatId).config.model, "claude:claude-sonnet-5-5:medium");
});

test("a chat whose model can't be used says which one it goes on with", () => {
  const { service, claude, codex } = twoChats({ claude: true });
  const { model, modelNote } = service.activateChat(codex).config;
  assert.equal(model, "claude:claude-haiku-5-5:low");
  assert.match(modelNote, /^This chat used Codex gpt-5\.4 high, but Codex is not installed here\. Your next message goes to Claude Haiku 5\.5 · Low\.$/);
  assert.equal(service.activateChat(claude).config.modelNote, "");
  service.activateChat(codex);
  assert.equal(service.updateConfig({ model: "claude:claude-opus-5-6:high" }).config.modelNote, "", "picked by hand");
});

test("a retired Codex model is replaced in the chat that has it, and says so", async () => {
  const { service, claude, codex } = twoChats();
  service.activateChat(codex);
  service.codexProvider.listModels = async () => [{ model: "gpt-6", displayName: "GPT-6", efforts: ["low"], defaultEffort: "low", isDefault: true }];
  await service.refreshCodexModels();
  assert.equal(service.model, "codex:gpt-6:low");
  assert.match(service.modelNote, /no longer offered\. Your next message goes to Codex GPT-6 · Low\.$/);
  assert.equal(service.activateChat(claude).config.model, "claude:claude-opus-5-6:high");
  assert.equal(service.newChatModel, "claude:claude-haiku-5-5:low");
});

test("with nothing installed a chat keeps its model, without a note", () => {
  const { service, codex } = twoChats({});
  const { model, modelNote } = service.activateChat(codex).config;
  assert.deepEqual([model, modelNote], ["codex:gpt-5.4:high", ""]);
});
