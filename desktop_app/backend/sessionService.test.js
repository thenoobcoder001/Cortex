const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { projectDataDir } = require("./projectData");
const { DesktopSessionService } = require("./sessionService");
const { AppConfigStore } = require("./configStore");
const { startBackendServer } = require("./server");
const { InterruptError } = require("./providers");
const platform = require("./platform");

class MemoryConfig {
  constructor(repoRoot) {
    this.repoRoot = repoRoot;
    this.path = "";
    this.activeChatId = "";
    this.model = "codex:gpt-5.4";
    this.apiKey = "";
    this.geminiApiKey = "";
    this.openaiApiKey = "";
    this.promptPreset = "code";
    this.toolSafetyMode = "write";
    this.assistantMemory = "";
    this.contextCarryMessages = 5;
    this.geminiSessionId = "";
    this.codexSessionId = "";
    this.activeRuns = [];
    this.interruptedRuns = [];
  }

  save() {
    if (!this.path) {
      return;
    }
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    fs.writeFileSync(this.path, JSON.stringify({ api_key: this.apiKey }), "utf8");
  }

  reset() {
    this.repoRoot = "";
    this.activeChatId = "";
    this.model = "codex:gpt-5.4";
    this.apiKey = "";
    this.geminiApiKey = "";
    this.openaiApiKey = "";
    this.promptPreset = "code";
    this.toolSafetyMode = "write";
    this.assistantMemory = "";
    this.contextCarryMessages = 5;
    this.geminiSessionId = "";
    this.codexSessionId = "";
    this.activeRuns = [];
    this.interruptedRuns = [];
  }

  deleteFile() {
    if (this.path && fs.existsSync(this.path)) {
      fs.unlinkSync(this.path);
    }
  }
}

class FakeCliProvider {
  constructor({ chunks = ["A", "B", "C"], delayMs = 10 } = {}) {
    this.available = true;
    this.connected = true;
    this.sessionId = "";
    this.sessionMode = "fresh";
    this.toolReadOnly = false;
    this.chunks = chunks;
    this.delayMs = delayMs;
  }

  setRepoRoot() {}
  setApiKey() {}

  async chatCompletionStreamRaw(_messages, _model, { onOutput = null, signal = null } = {}) {
    let text = "";
    for (const chunk of this.chunks) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      if (signal?.aborted) {
        throw new InterruptError("Request interrupted.", text);
      }
      text += chunk;
      onOutput?.(chunk);
    }
    this.sessionId = "cli-session";
    this.sessionMode = "resume_id";
    return text;
  }

  async chatCompletion(messages, model, options = {}) {
    return this.chatCompletionStreamRaw(messages, model, options);
  }

  async chatWithTools(messages, model, _tools, options = {}) {
    return [await this.chatCompletion(messages, model, options), null, null];
  }
}

class ErrorCliProvider extends FakeCliProvider {
  constructor(message) {
    super({ chunks: [], delayMs: 0 });
    this.message = message;
  }

  async chatCompletionStreamRaw() {
    throw new Error(this.message);
  }
}

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-node-"));
  fs.writeFileSync(path.join(root, "seed.txt"), "seed\n", "utf8");
  return root;
}

function createService(repoRoot, overrides = {}) {
  return new DesktopSessionService({
    config: overrides.config || new MemoryConfig(repoRoot),
    repoRoot,
    codexProvider: overrides.codexProvider || new FakeCliProvider(),
    agyProvider: overrides.agyProvider || new FakeCliProvider(),
    claudeProvider: overrides.claudeProvider || new FakeCliProvider(),
  });
}

test("codex streaming send completes and clears request state", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    codexProvider: new FakeCliProvider({ chunks: ["he", "llo"], delayMs: 5 }),
  });

  const events = [];
  for await (const event of service.sendMessageEvents("say hello", {
    model: "codex:gpt-5.4",
    repoRoot,
    toolSafetyMode: "read",
  })) {
    events.push(event);
  }

  assert.equal(events.filter((event) => event.type === "cli_output").length, 2);
  assert.equal(events.at(-1)?.type, "completed");
  assert.equal(events.at(-1)?.assistantMessage, "hello");
  assert.deepEqual(service.requestRegistry.ids(), []);

  const chats = service.listChats(repoRoot);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].toolSafetyMode, "read");
});

test("CLI provider limit errors are normalized for codex, antigravity (incl. old gemini-cli ids), and claude", async () => {
  const repoRoot = makeTempRepo();
  const limitMessage = "usage limit reached, please try again later";
  const service = createService(repoRoot, {
    codexProvider: new ErrorCliProvider(limitMessage),
    agyProvider: new ErrorCliProvider(limitMessage),
    claudeProvider: new ErrorCliProvider(limitMessage),
  });

  const cases = [
    ["codex:gpt-5.4", "API limits reached for Codex."],
    ["agy:default", "API limits reached for Antigravity."],
    ["gemini-cli:auto-gemini-2.5", "API limits reached for Antigravity."],
    ["claude:sonnet", "API limits reached for Claude."],
  ];

  for (const [model, expected] of cases) {
    const events = [];
    for await (const event of service.sendMessageEvents("trigger limit", {
      model,
      repoRoot,
      toolSafetyMode: "read",
    })) {
      events.push(event);
    }
    assert.equal(events.at(-1)?.type, "error");
    assert.equal(events.at(-1)?.message, expected);
  }
});

test("non-stream send surfaces normalized CLI limit errors", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    claudeProvider: new ErrorCliProvider("429 too many requests"),
  });

  await assert.rejects(
    service.sendMessage("trigger limit", {
      model: "claude:sonnet",
      repoRoot,
      toolSafetyMode: "read",
    }),
    /API limits reached for Claude\./,
  );
});

test("android emulator requests add deterministic emulator guidance to system context", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);

  const messages = service.messagesWithContext([
    { role: "user", content: "start the tablet emulator and install the latest build" },
  ], "code");

  assert.equal(messages[0].role, "system");
  assert.match(messages[0].content, /Use absolute SDK tool paths when available/i);
  assert.match(messages[0].content, /If adb reports an emulator as offline, wait/i);
  assert.match(messages[0].content, /Wait for adb shell getprop sys\.boot_completed to return 1/i);
});

test("snapshot exposes live terminal resume command for active codex chat", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat(
    [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ],
    {
      model: "codex:gpt-5.4",
      providerState: { codex_session_id: "019dc87b-8f5e-7b71-84ae-ffb1ed0bcf2b" },
      toolSafetyMode: "write",
    },
  );

  service.activateChat(chatId, repoRoot);

  const snapshot = service.snapshot();
  assert.equal(snapshot.liveTerminalCommand, "codex resume 019dc87b-8f5e-7b71-84ae-ffb1ed0bcf2b");
});

test("interrupt endpoint aborts a running codex chat and emits interrupted event", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    codexProvider: new FakeCliProvider({ chunks: ["one ", "two ", "three"], delayMs: 25 }),
  });
  const backend = await startBackendServer({ host: "127.0.0.1", port: 8892, service });

  try {
    const response = await fetch("http://127.0.0.1:8892/api/chat/send-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "stream then stop",
        model: "codex:gpt-5.4",
        repoRoot,
        toolSafetyMode: "write",
      }),
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const events = [];
    let targetChatId = "";
    let interrupted = false;

    while (!interrupted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        events.push(event);
        if (event.type === "user_message") {
          targetChatId = event.chatId;
        }
        if (event.type === "cli_output" && targetChatId) {
          const interruptResponse = await fetch("http://127.0.0.1:8892/api/chats/interrupt", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chatId: targetChatId }),
          });
          assert.equal(interruptResponse.status, 200);
        }
        if (event.type === "interrupted") {
          interrupted = true;
          break;
        }
      }
    }

    assert.ok(targetChatId);
    assert.ok(events.some((event) => event.type === "cli_output"));
    assert.ok(events.some((event) => event.type === "interrupted"));
    assert.ok(!events.some((event) => event.type === "completed"));
    assert.deepEqual(service.requestRegistry.ids(), []);
  } finally {
    await backend.close();
  }
});

test("interrupt releases the chat lock immediately so a new chat can start", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    agyProvider: new FakeCliProvider({ chunks: ["one ", "two ", "three"], delayMs: 25 }),
  });

  const events = [];
  const streamDone = (async () => {
    for await (const event of service.sendMessageEvents("stream then stop", {
      model: "gemini-cli:auto-gemini-2.5",
      repoRoot,
      toolSafetyMode: "write",
    })) {
      events.push(event);
      if (event.type === "cli_output" && event.chatId) {
        service.interruptChat(event.chatId);
        assert.equal(service.requestRegistry.has(event.chatId), false);
        const nextSnapshot = service.newChat(repoRoot);
        assert.ok(nextSnapshot.config.activeChatId);
        assert.notEqual(nextSnapshot.config.activeChatId, event.chatId);
        return;
      }
    }
  })();

  await streamDone;
  assert.ok(events.some((event) => event.type === "cli_output"));
});

test("new chat creates and activates a persisted empty chat", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);

  const snapshot = service.newChat(repoRoot);

  assert.ok(snapshot.config.activeChatId);
  assert.equal(snapshot.messages.length, 0);
  assert.equal(snapshot.config.activeChatId, service.activeChatId);
  assert.equal(snapshot.chats.length, 1);
  assert.equal(snapshot.chats[0].chatId, snapshot.config.activeChatId);

  const payload = service.chatStore.loadChat(snapshot.config.activeChatId);
  assert.ok(payload);
  assert.deepEqual(payload.messages, []);
});

test("workspace diff persists across chats until accepted", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);

  const initialSnapshot = service.snapshot();
  assert.equal(initialSnapshot.changes.length, 0);

  fs.writeFileSync(path.join(repoRoot, "seed.txt"), "seed changed\n", "utf8");

  const changedSnapshot = service.snapshot();
  assert.equal(changedSnapshot.changes.length, 1);
  assert.equal(changedSnapshot.changes[0].action, "edit");

  service.newChat(repoRoot);
  const newChatSnapshot = service.snapshot();
  assert.equal(newChatSnapshot.changes.length, 1);

  const acceptedSnapshot = service.acceptWorkspaceChanges(repoRoot);
  assert.equal(acceptedSnapshot.changes.length, 0);
});

test("revert workspace changes restores accepted baseline", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);

  service.acceptWorkspaceChanges(repoRoot);
  fs.writeFileSync(path.join(repoRoot, "seed.txt"), "changed\n", "utf8");
  fs.writeFileSync(path.join(repoRoot, "new-file.txt"), "new\n", "utf8");

  const changedSnapshot = service.snapshot();
  assert.equal(changedSnapshot.changes.length, 2);

  const revertedSnapshot = service.revertWorkspaceChanges(repoRoot);
  assert.equal(revertedSnapshot.changes.length, 0);
  assert.equal(fs.readFileSync(path.join(repoRoot, "seed.txt"), "utf8"), "seed\n");
  assert.ok(!fs.existsSync(path.join(repoRoot, "new-file.txt")));
});

test("/api/status leaves out the workspace diff unless ?include=changes", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service });

  try {
    // First poll without the diff must still record the baseline, so edits
    // made afterwards show up when a client does ask for the diff.
    const first = await (await fetch(`${backend.url}/api/status`)).json();
    assert.deepEqual(first.changes, []);
    await service.baselines.get(service.repoRoot); // saved in the background
    fs.writeFileSync(path.join(repoRoot, "seed.txt"), "seed changed\n", "utf8");
    service.invalidateSnapshotCaches(repoRoot);

    const plain = await (await fetch(`${backend.url}/api/status`)).json();
    assert.deepEqual(plain.changes, []);
    assert.deepEqual(plain.activeChatChanges, []);
    assert.ok(plain.config && plain.models, "rest of the snapshot is unchanged");

    const withChanges = await (await fetch(`${backend.url}/api/status?include=changes`)).json();
    assert.equal(withChanges.changes.length, 1);
    assert.equal(withChanges.changes[0].action, "edit");

    const lite = await (await fetch(`${backend.url}/api/status?lite=true&include=changes`)).json();
    assert.deepEqual(lite.changes, [], "lite still wins");
  } finally {
    await backend.close();
  }
});

test("clear local data removes project metadata and resets service state", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);

  service.newChat(repoRoot);
  service.updateConfig({
    openaiApiKey: "sk_test",
    assistantMemory: "remember this",
    contextCarryMessages: 9,
  });
  service.acceptWorkspaceChanges(repoRoot);

  const metadataDir = path.dirname(projectDataDir(repoRoot, "chats"));
  assert.ok(fs.existsSync(metadataDir));

  const snapshot = service.clearLocalData([repoRoot]);
  assert.equal(snapshot.config.activeChatId, "");
  assert.equal(snapshot.config.openaiApiKey, "");
  assert.equal(snapshot.config.assistantMemory, "");
  assert.equal(snapshot.chats.length, 0);
  assert.deepEqual(fs.readdirSync(metadataDir), ["audit"], "only the audit trail is kept");
});

test("delete settings file clears saved keys without deleting project metadata", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const configPath = path.join(repoRoot, "fake-config.json");
  service.config.path = configPath;

  service.updateConfig({
    openaiApiKey: "sk_test",
    assistantMemory: "remember this",
    contextCarryMessages: 9,
  });
  service.newChat(repoRoot);

  assert.ok(fs.existsSync(configPath));

  const snapshot = service.deleteSettingsFile();
  assert.equal(snapshot.config.openaiApiKey, "");
  assert.equal(snapshot.config.assistantMemory, "");
  assert.equal(snapshot.config.activeChatId, "");
  assert.equal(snapshot.config.configPath, configPath);
  assert.ok(!fs.existsSync(configPath));
  assert.ok(fs.existsSync(projectDataDir(repoRoot, "chats")));
});

test("provider connection test uses current draft keys and reports success", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);

  let used = null;
  service.codexProvider.setApiKey = (key) => { service.codexProvider.apiKey = key; };
  service.codexProvider.apiKey = "saved";
  service.codexProvider.chatCompletion = async (_messages, _model, options = {}) => {
    used = { key: service.codexProvider.apiKey, signal: Boolean(options.signal) };
    return "OK";
  };

  const result = await service.testProviderConnection({ providerId: "codex", openaiApiKey: "sk_draft" });

  assert.deepEqual(result, { ok: true, providerId: "codex", message: "OK" });
  assert.deepEqual(used, { key: "sk_draft", signal: true });
  assert.equal(service.codexProvider.apiKey, "saved");
  await assert.rejects(service.testProviderConnection({ providerId: "groq" }), /Unsupported provider/);
});

test("context carry can be set to zero and survives snapshot/config reload", () => {
  const repoRoot = makeTempRepo();
  const localAppDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-config-"));
  
  const originalEnv = process.env.LOCALAPPDATA;
  const originalHome = process.env.HOME;
  const originalIsWin = platform.isWin;

  // For testing, we simulate a non-Windows environment if we are in WSL or similar
  if (process.platform !== "win32" || repoRoot.startsWith("/mnt/")) {
    platform.isWin = false;
  }

  process.env.LOCALAPPDATA = localAppDataDir;
  process.env.HOME = localAppDataDir;

  const configPath = path.join(platform.getAppDataDir(), "config.json");
  const config = new AppConfigStore();
  config.path = configPath;
  const service = createService(repoRoot, { config });

  const snapshot = service.updateConfig({ contextCarryMessages: 0 });
  assert.equal(snapshot.config.contextCarryMessages, 0);

  const savedRaw = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.equal(savedRaw.context_carry_messages, 0);
  
  try {
    const reloaded = AppConfigStore.load();
    assert.equal(reloaded.contextCarryMessages, 0);
  } finally {
    process.env.LOCALAPPDATA = originalEnv;
    process.env.HOME = originalHome;
    platform.isWin = originalIsWin;
  }
});

test("chat messages page returns most recent history with pagination", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat([
    { role: "user", content: "one" },
    { role: "assistant", content: "two" },
    { role: "user", content: "three" },
    { role: "assistant", content: "four" },
    { role: "user", content: "five" },
  ], { model: "codex:gpt-5.4" });

  const latestPage = service.getChatMessages(chatId, repoRoot, { limit: 2 });
  assert.equal(latestPage.chatId, chatId);
  assert.equal(latestPage.total, 5);
  assert.equal(latestPage.hasMore, true);
  assert.equal(latestPage.nextBefore, 3);
  assert.deepEqual(latestPage.messages.map((message) => message.content), ["four", "five"]);

  const olderPage = service.getChatMessages(chatId, repoRoot, { before: latestPage.nextBefore, limit: 3 });
  assert.equal(olderPage.hasMore, false);
  assert.equal(olderPage.nextBefore, null);
  assert.deepEqual(olderPage.messages.map((message) => message.content), ["one", "two", "three"]);
});

test("chat rename updates title and survives later saves", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat([
    { role: "user", content: "original title source" },
  ], { model: "codex:gpt-5.4" });

  service.renameChat(chatId, "Manual title", repoRoot);
  assert.equal(service.listChats(repoRoot).find((chat) => chat.chatId === chatId)?.title, "Manual title");

  const payload = service.chatStore.loadChat(chatId);
  service.chatStore.saveChat(chatId, [
    ...payload.messages,
    { role: "assistant", content: "reply" },
  ], { model: "codex:gpt-5.4" });

  assert.equal(service.listChats(repoRoot).find((chat) => chat.chatId === chatId)?.title, "Manual title");
  assert.equal(service.chatStore.loadChat(chatId).custom_title, "Manual title");
});

test("chat messages endpoint returns paginated chat history", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat([
    { role: "user", content: "hello" },
    { role: "assistant", content: "world" },
    { role: "user", content: "again" },
  ], { model: "codex:gpt-5.4" });
  const backend = await startBackendServer({ host: "127.0.0.1", port: 8893, service });

  try {
    const response = await fetch(`http://127.0.0.1:8893/api/chats/messages?chatId=${encodeURIComponent(chatId)}&repoRoot=${encodeURIComponent(repoRoot)}&limit=2`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.chatId, chatId);
    assert.equal(payload.total, 3);
    assert.equal(payload.hasMore, true);
    assert.equal(payload.nextBefore, 1);
    assert.deepEqual(payload.messages.map((message) => message.content), ["world", "again"]);
  } finally {
    await backend.close();
  }
});

test("chat list endpoint returns only the most recent chats when given a limit", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const ids = ["first", "second", "third"].map((text) => service.chatStore.createChat([{ role: "user", content: text }], { model: "codex:gpt-5.4" }));
  // Listing is newest first; make the order certain regardless of clock resolution.
  const index = service.chatStore.loadIndex();
  ids.forEach((id, position) => { index.find((item) => item.chat_id === id).updated_at = `2026-11-19T10:00:0${position}`; });
  service.chatStore.saveIndex(index);
  const backend = await startBackendServer({ host: "127.0.0.1", port: 8894, service });

  try {
    const base = `http://127.0.0.1:8894/api/chats?repoRoot=${encodeURIComponent(repoRoot)}`;
    const limited = await (await fetch(`${base}&limit=2`)).json();
    assert.deepEqual(limited.chats.map((chat) => chat.chatId), [ids[2], ids[1]]);
    assert.equal(limited.total, 3);
    // No limit (or a bad one) still returns everything.
    assert.equal((await (await fetch(base)).json()).chats.length, 3);
    assert.equal((await (await fetch(`${base}&limit=abc`)).json()).chats.length, 3);
  } finally {
    await backend.close();
  }
});

test("claude provider connection test reports success", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    claudeProvider: new FakeCliProvider({ chunks: ["OK"], delayMs: 1 }),
  });

  const result = await service.testProviderConnection({
    providerId: "claude",
  });

  assert.equal(result.ok, true);
  assert.equal(result.providerId, "claude");
  assert.equal(result.message, "OK");
});

test("antigravity connection test lists models without starting a chat", async () => {
  const repoRoot = makeTempRepo();
  const agyProvider = new FakeCliProvider({ chunks: ["unexpected"], delayMs: 1 });
  agyProvider.chatCompletion = async () => {
    throw new Error("Antigravity readiness test should not start a chat.");
  };
  agyProvider.listModels = async () => [
    { model: "gemini-3.8-flash-high", displayName: "Gemini 3.8 Flash", base: "gemini-3.8-flash", effort: "high" },
    { model: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6 (Thinking)", base: "claude-sonnet-4-6", effort: null },
  ];
  const service = createService(repoRoot, {
    agyProvider,
  });

  const result = await service.testProviderConnection({
    providerId: "antigravity",
  });

  assert.equal(result.ok, true);
  assert.equal(result.providerId, "antigravity");
  assert.equal(result.message, "Antigravity is signed in; 2 models available.");
  // The picker now shows the live list, effort variants grouped by base model.
  const agy = service.snapshot({ lite: true }).models.filter((model) => model.group === "Antigravity");
  assert.deepEqual(agy.map((model) => [model.id, model.subGroup]), [
    ["agy:default", "default"],
    ["agy:gemini-3.8-flash-high", "gemini-3.8-flash"],
    ["agy:claude-sonnet-4-6", "claude-sonnet-4-6"],
  ]);
  assert.equal(agy[1].label, "Gemini 3.8 Flash · High");
});


test("plan mode saves a markdown plan file and exposes it on the active snapshot", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    claudeProvider: new FakeCliProvider({ chunks: ["## Goal\n\nShip the feature.\n"], delayMs: 1 }),
  });

  let finalSnapshot = null;
  for await (const event of service.sendMessageEvents("Plan the implementation", {
    repoRoot,
    model: "claude:claude-haiku-5-5",
    promptPreset: "plan",
  })) {
    if (event.type === "completed") {
      finalSnapshot = event.snapshot;
    }
  }

  assert.ok(finalSnapshot);
  assert.ok(finalSnapshot.activePlan);
  // Cross-platform path check
  const normalizedPath = finalSnapshot.activePlan.path.replace(/\\/g, "/");
  assert.match(normalizedPath, /\/projects\/.+\/plans\/.+\.md$/i);
  assert.ok(fs.existsSync(finalSnapshot.activePlan.path));
  assert.match(fs.readFileSync(finalSnapshot.activePlan.path, "utf8"), /## Plan/i);
});

test("a CLI agent's file edit is written to the hash-chained audit trail", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    claudeProvider: new FakeCliProvider({ chunks: ["done"], delayMs: 1 }),
  });
  // Simulate the CLI agent editing a file mid-turn, the way Claude/Codex/
  // Gemini CLI do internally — Cortex only ever sees the on-disk result.
  const originalChatCompletionStreamRaw = service.claudeProvider.chatCompletionStreamRaw.bind(service.claudeProvider);
  service.claudeProvider.chatCompletionStreamRaw = async (...args) => {
    fs.writeFileSync(path.join(repoRoot, "seed.txt"), "edited by agent\n", "utf8");
    return originalChatCompletionStreamRaw(...args);
  };

  await Array.fromAsync(service.sendMessageEvents("edit the seed file", {
    model: "claude:sonnet",
    repoRoot,
  }));

  const { entries, chain } = service.listAuditEntries(repoRoot);
  assert.equal(chain.ok, true);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, "edit");
  assert.equal(entries[0].path, "seed.txt");
  assert.equal(entries[0].provider, "Claude");
});

test("a turn that creates more than 2,000 files audits every one of them", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const before = service.captureRepoState(repoRoot);
  for (let dir = 0; dir < 5; dir += 1) {
    fs.mkdirSync(path.join(repoRoot, `locale-${dir}`));
    for (let index = 0; index < 600; index += 1) {
      fs.writeFileSync(path.join(repoRoot, `locale-${dir}`, `Übersicht ${index}.md`), `Straße ${index}\n`, "utf8");
    }
  }

  const changes = await service.finalRepoChanges(repoRoot, before, { provider: "Claude", chatId: "c1" });
  assert.equal(changes.length, 3000);
  const { entries, chain } = service.listAuditEntries(repoRoot, { limit: 5000 });
  assert.equal(entries.length, 3000);
  assert.ok(entries.every((e) => e.action === "create"));
  assert.equal(chain.ok, true);
});

test("a repo scan that hits the file limit records that the audit is incomplete", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  service.repoSnapshotOptions = { limit: 20 };
  const before = service.captureRepoState(repoRoot);
  for (let index = 0; index < 30; index += 1) {
    fs.writeFileSync(path.join(repoRoot, `gen-${index}.js`), `// ${index}\n`, "utf8");
  }

  await service.finalRepoChanges(repoRoot, before, { provider: "Codex", chatId: "c2" });
  const { entries, chain } = service.listAuditEntries(repoRoot, { limit: 100 });
  const marker = entries.find((e) => e.action === "audit_incomplete");
  assert.ok(marker, "expected an audit_incomplete entry");
  assert.equal(marker.success, false);
  assert.equal(marker.chat_id, "c2");
  assert.match(marker.detail, /stopped at 20 files \(after the turn\)/);
  assert.equal(chain.ok, true);
});

test("edits to files too large to keep text for are still audited", async () => {
  const repoRoot = makeTempRepo();
  const big = path.join(repoRoot, "big.txt");
  fs.writeFileSync(big, "a".repeat(300_000), "utf8");
  const service = createService(repoRoot);
  const before = service.captureRepoState(repoRoot);
  fs.writeFileSync(big, "b".repeat(300_001), "utf8");

  const changes = await service.finalRepoChanges(repoRoot, before, {});
  assert.deepEqual(changes.map((c) => [c.action, c.path]), [["edit", "big.txt"]]);
  assert.equal(service.listAuditEntries(repoRoot).entries[0].path, "big.txt");
});

// -- Settling a chat: moved out of the main list, never deleted. --

function setUpdatedAt(service, chatId, value) {
  const index = service.chatStore.loadIndex();
  index.find((item) => item.chat_id === chatId).updated_at = value;
  service.chatStore.saveIndex(index);
}

test("settle and unsettle a chat through the HTTP route", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat([{ role: "user", content: "finished work" }], { model: "codex:gpt-5.4" });
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  const post = (payload) => fetch(`${backend.url}/api/chats/settle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  try {
    const fresh = service.listChats(repoRoot).find((chat) => chat.chatId === chatId);
    assert.equal(fresh.settled, false);
    assert.equal(fresh.settledAt, "");

    const settledResponse = await post({ chatId, repoRoot, settled: true });
    assert.equal(settledResponse.status, 200);
    const settledSnapshot = await settledResponse.json();
    const inSnapshot = settledSnapshot.chats.find((chat) => chat.chatId === chatId);
    assert.equal(inSnapshot.settled, true);
    assert.match(inSnapshot.settledAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);

    const listed = await (await fetch(`${backend.url}/api/chats?repoRoot=${encodeURIComponent(repoRoot)}`)).json();
    assert.equal(listed.chats.find((chat) => chat.chatId === chatId).settled, true);
    // Nothing is deleted.
    assert.ok(service.chatStore.loadChat(chatId));

    const backResponse = await post({ chatId, repoRoot, settled: false });
    assert.equal(backResponse.status, 200);
    const back = service.listChats(repoRoot).find((chat) => chat.chatId === chatId);
    assert.equal(back.settled, false);
    assert.equal(back.settledAt, "");

    const unknown = await post({ chatId: "no-such-chat", repoRoot, settled: true });
    assert.equal(unknown.status, 400);
    assert.match((await unknown.json()).detail, /Chat not found/);

    const badFlag = await post({ chatId, repoRoot, settled: "yes" });
    assert.equal(badFlag.status, 400);
  } finally {
    await backend.close();
  }
});

test("settling a chat does not change its updated_at", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat([{ role: "user", content: "old work" }], { model: "codex:gpt-5.4" });
  setUpdatedAt(service, chatId, "2026-01-02T03:04:05");

  service.settleChat(chatId, true, repoRoot);
  assert.equal(service.listChats(repoRoot)[0].updatedAt, "2026-01-02T03:04:05");
  service.settleChat(chatId, false, repoRoot);
  assert.equal(service.listChats(repoRoot)[0].updatedAt, "2026-01-02T03:04:05");
});

test("a settled chat stays settled through a rename and other saves", () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot);
  const chatId = service.chatStore.createChat([{ role: "user", content: "keep me settled" }], { model: "codex:gpt-5.4" });
  service.settleChat(chatId, true, repoRoot);
  const settledAt = service.listChats(repoRoot)[0].settledAt;

  service.renameChat(chatId, "Renamed while settled", repoRoot);
  let chat = service.listChats(repoRoot)[0];
  assert.equal(chat.title, "Renamed while settled");
  assert.equal(chat.settled, true);
  assert.equal(chat.settledAt, settledAt);

  // A save for another reason (here: a permission change) keeps the flag.
  service.updateChatPreferences({ chatId, repoRoot, permissionMode: "read-only" });
  chat = service.listChats(repoRoot)[0];
  assert.equal(chat.settled, true);
  assert.equal(chat.settledAt, settledAt);
});

test("sending a new message in a settled chat brings it back to the list", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    codexProvider: new FakeCliProvider({ chunks: ["ok"], delayMs: 1 }),
  });
  const chatId = service.chatStore.createChat([{ role: "user", content: "done for now" }], { model: "codex:gpt-5.4" });
  service.settleChat(chatId, true, repoRoot);
  assert.equal(service.listChats(repoRoot)[0].settled, true);

  for await (const event of service.sendMessageEvents("one more thing", {
    chatId,
    model: "codex:gpt-5.4",
    repoRoot,
    toolSafetyMode: "write",
  })) {
    void event;
  }

  const chat = service.listChats(repoRoot).find((item) => item.chatId === chatId);
  assert.equal(chat.settled, false);
  assert.equal(chat.settledAt, "");
});

test("a running chat cannot be settled", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, {
    codexProvider: new FakeCliProvider({ chunks: ["one ", "two ", "three"], delayMs: 25 }),
  });

  let refused = null;
  let runningChatId = "";
  for await (const event of service.sendMessageEvents("long job", {
    model: "codex:gpt-5.4",
    repoRoot,
    toolSafetyMode: "write",
  })) {
    if (event.type === "cli_output" && event.chatId && !refused) {
      runningChatId = event.chatId;
      refused = assert.throws(() => service.settleChat(event.chatId, true, repoRoot), /still running/) ?? true;
    }
  }

  assert.ok(refused, "settle was attempted while the chat ran");
  assert.equal(service.listChats(repoRoot).find((chat) => chat.chatId === runningChatId).settled, false);
  // Once it has finished it can be settled.
  service.settleChat(runningChatId, true, repoRoot);
  assert.equal(service.listChats(repoRoot).find((chat) => chat.chatId === runningChatId).settled, true);
});

// Records where and with which session each turn ran.
class RecordingCliProvider extends FakeCliProvider {
  constructor(log) {
    super();
    this.log = log;
    this.repoRoot = "";
  }

  setRepoRoot(repoRoot) {
    this.repoRoot = repoRoot;
  }

  async chatCompletionStreamRaw(messages) {
    const text = messages.at(-1).content;
    this.log.push({ text, repoRoot: this.repoRoot, resumed: this.sessionId });
    const slow = text.startsWith("slow");
    await new Promise((resolve) => setTimeout(resolve, slow ? 20 : 1));
    this.sessionId = `session-of-${text.split(" ")[1]}`;
    await new Promise((resolve) => setTimeout(resolve, slow ? 60 : 1));
    return "ok";
  }
}

test("chats running at the same time keep their own agent session and folder", async () => {
  const first = makeTempRepo();
  const second = makeTempRepo();
  const log = [];
  const service = createService(first, { claudeProvider: new RecordingCliProvider(log) });
  service.claudeProvider.setRepoRoot(first);
  const run = async (text, options) => {
    let chatId = options.chatId;
    for await (const event of service.sendMessageEvents(text, { model: "claude:claude-haiku-5-5", ...options })) {
      chatId = event.chatId || chatId;
    }
    return chatId;
  };

  const [one, two] = await Promise.all([
    run("slow one", { repoRoot: first }),
    (async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return run("quick two", { repoRoot: second });
    })(),
  ]);
  await run("again one", { chatId: one, repoRoot: first });
  await run("again two", { chatId: two, repoRoot: second });

  const seen = Object.fromEntries(log.map((entry) => [entry.text, entry]));
  assert.equal(seen["again one"].resumed, "session-of-one");
  assert.equal(seen["again two"].resumed, "session-of-two");
  assert.equal(seen["slow one"].repoRoot, path.resolve(first));
  assert.equal(seen["quick two"].repoRoot, path.resolve(second), "the agent runs in the folder the request named");
});

test("only a bare greeting drops the coding preset", () => {
  const service = createService(makeTempRepo());
  assert.equal(service.effectivePromptPreset("Hey!", "code"), "chat");
  assert.equal(service.effectivePromptPreset("hello there", "code"), "chat");
  assert.equal(service.effectivePromptPreset("Hey, run the tests and fix the login file.", "code"), "code");
  assert.equal(service.effectivePromptPreset("Hi, plan the next feature", "plan"), "plan");
});

test("a supervised turn asks first without changing the chat's own mode", async () => {
  const repoRoot = makeTempRepo();
  const modes = [];
  class ModeProvider extends FakeCliProvider {
    async chatCompletionStreamRaw(_messages, _model, options) {
      modes.push(options.permissionMode);
      return "ok";
    }
  }
  const service = createService(repoRoot, { claudeProvider: new ModeProvider() });
  const run = async (options) => {
    let last = null;
    for await (const event of service.sendMessageEvents("do it", { model: "claude:claude-haiku-5-5", repoRoot, ...options })) last = event;
    return last.chatId;
  };
  const chatId = await run({ permissionMode: "full-access", superviseTurn: true });
  assert.equal(service.listChats(repoRoot).find((chat) => chat.chatId === chatId).permissionMode, "full-access");
  assert.equal(service.permissionMode, "full-access");
  await run({ chatId });
  await run({ chatId, permissionMode: "read-only", superviseTurn: true });
  assert.deepEqual(modes, ["supervised", "full-access", "read-only"], "never loosens a stricter mode");
});

test("a chat from a removed provider opens and continues on the selected model", async () => {
  const repoRoot = makeTempRepo();
  const seen = [];
  class NotingProvider extends FakeCliProvider {
    async chatCompletionStreamRaw(messages, model) {
      seen.push({ model, text: messages.map((message) => message.content).join("\n") });
      return "ok";
    }
  }
  const service = createService(repoRoot, { claudeProvider: new NotingProvider() });
  service.updateConfig({ model: "claude:claude-haiku-5-5" });
  for (const model of ["openai/gpt-oss-120b", "gemini-4-neon"]) {
    const chatId = service.chatStore.createChat([
      { role: "user", content: "What is Cortex?" },
      { role: "assistant", content: "An old reply.", model },
    ], { model });
    const snapshot = service.activateChat(chatId);
    assert.equal(snapshot.messages.length, 2);
    assert.equal(snapshot.messages[1].content, "An old reply.");
    assert.equal(service.liveTerminalCommand(), "claude");

    // No model, and then the old id from a client that still remembers it.
    for (const requested of [null, model]) {
      let last = null;
      for await (const event of service.sendMessageEvents("Go on", { chatId, repoRoot, model: requested })) last = event;
      assert.equal(last.type, "completed");
      assert.equal(seen.at(-1).model, "claude:claude-haiku-5-5:medium");
    }
    assert.match(seen.at(-2).text, /An old reply\./, "the earlier conversation is carried over");
  }
});
