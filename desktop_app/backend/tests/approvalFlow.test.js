const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const { DesktopSessionService } = require("../sessionService");
const { startBackendServer } = require("../server");
const { CodexProvider, ClaudeCliProvider } = require("../providers");
const { claudeToolSummary } = require("../approvalBridge");
const { callApprove } = require("../approvalMcpServer");

const MODEL = "codex:gpt-5.4";

class MemoryConfig {
  constructor(repoRoot) {
    Object.assign(this, {
      repoRoot,
      path: "",
      activeChatId: "",
      model: MODEL,
      modelExplicit: true,
      apiKey: "x",
      geminiApiKey: "",
      openaiApiKey: "",
      promptPreset: "code",
      toolSafetyMode: "write",
      permissionMode: "",
      assistantMemory: "",
      contextCarryMessages: 5,
      geminiSessionId: "",
      codexSessionId: "",
      activeRuns: [],
      interruptedRuns: [],
      recentRepoRoots: [repoRoot],
    });
  }

  save() {}
  reset() {}
  deleteFile() {}
}

// An agent that asks Cortex before its one step, does it if approved, and
// says what happened. Like Codex, it marks edits the mode already allows.
class AskingCli {
  constructor(step) {
    Object.assign(this, { available: true, connected: true, sessionId: "", sessionMode: "fresh", step });
    this.repoRoot = "";
  }

  setRepoRoot() {}
  setApiKey() {}

  async chatCompletionStreamRaw(_messages, _model, { askApproval, permissionMode, signal, onEvent }) {
    const { path: file, content, command } = this.step;
    const summary = command
      ? { kind: "command", toolName: "shell", command, cwd: this.repoRoot }
      : { kind: "file_change", toolName: "apply_patch", path: file, diff: `+${content}`, autoApprove: permissionMode === "auto-accept-edits" };
    const answer = await askApproval(summary);
    if (signal?.aborted) throw Object.assign(new Error("Request interrupted."), { code: "INTERRUPTED" });
    if (answer.decision !== "approve") return answer.message;
    if (command) {
      onEvent("tool_call", { id: "1", name: "shell", kind: "command", label: command, command });
      onEvent("tool_result", { id: "1", ok: true, exitCode: 0 });
      return `ran: ${command}`;
    }
    fs.writeFileSync(path.join(this.repoRoot, file), content, "utf8");
    return "wrote it";
  }
}

class IdleCli {
  constructor() {
    this.available = true;
    this.connected = true;
    this.sessionId = "";
    this.sessionMode = "fresh";
  }

  setRepoRoot() {}
  setApiKey() {}
}

function makeTempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-approvals-"));
  fs.writeFileSync(path.join(root, "seed.txt"), "seed\n", "utf8");
  return root;
}

function createService(repoRoot, provider, overrides = {}) {
  return new DesktopSessionService({
    config: new MemoryConfig(repoRoot),
    repoRoot,
    codexProvider: provider || new IdleCli(),
    agyProvider: new IdleCli(),
    claudeProvider: new IdleCli(),
    hermesProvider: new IdleCli(),
    ...overrides,
  });
}

function auditActions(service) {
  return service.listAuditEntries(service.repoRoot, { limit: 100 }).entries.reverse();
}

async function collect(service, text, options, onEvent) {
  const events = [];
  for await (const event of service.sendMessageEvents(text, options)) {
    events.push(event);
    await onEvent?.(event);
  }
  return events;
}

test("a supervised turn waits for approval, then writes the file and audits it", async () => {
  const repoRoot = makeTempRepo();
  const provider = new AskingCli({ path: "hello.txt", content: "hi\n" });
  const service = createService(repoRoot, provider);

  const events = await collect(service, "create hello.txt", { model: MODEL, repoRoot, permissionMode: "supervised" }, (event) => {
    if (event.type === "approval_request") {
      assert.equal(fs.existsSync(path.join(repoRoot, "hello.txt")), false, "nothing written before approval");
      assert.equal(event.approval.kind, "file_change");
      assert.equal(event.approval.path, "hello.txt");
      assert.match(event.approval.diff, /\+hi/);
      assert.deepEqual(service.snapshot({ lite: true }).waitingChatIds, [event.chatId]);
      service.respondToApproval({ approvalId: event.approval.id, decision: "approve", by: "desktop" });
    }
  });

  assert.equal(events.at(-1).type, "completed");
  assert.ok(events.some((event) => event.type === "approval_resolved" && event.decision === "approve"));
  assert.equal(fs.readFileSync(path.join(repoRoot, "hello.txt"), "utf8"), "hi\n");

  const actions = auditActions(service).map((entry) => entry.action);
  assert.ok(actions.indexOf("approval_requested") < actions.indexOf("approved"));
  assert.ok(actions.includes("create"), "the write itself is audited too");
  const approved = auditActions(service).find((entry) => entry.action === "approved");
  assert.equal(approved.source, "user");
  assert.match(approved.detail, /by desktop/);
  assert.equal(service.listAuditEntries(repoRoot).chain.ok, true);
  assert.equal(service.listChats(repoRoot)[0].permissionMode, "supervised");
});

test("a declined edit never touches disk and the agent is told", async () => {
  const repoRoot = makeTempRepo();
  const provider = new AskingCli({ path: "nope.txt", content: "x" });
  const service = createService(repoRoot, provider);

  const events = await collect(service, "create nope.txt", { model: MODEL, repoRoot, permissionMode: "supervised" }, (event) => {
    if (event.type === "approval_request") {
      service.respondToApproval({ approvalId: event.approval.id, decision: "decline" });
    }
  });
  assert.equal(fs.existsSync(path.join(repoRoot, "nope.txt")), false);
  assert.match(events.at(-1).assistantMessage, /declined/);
  assert.ok(auditActions(service).some((entry) => entry.action === "declined"));
});

test("auto-accept edits writes without asking but asks before commands", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, new AskingCli({ path: "a.txt", content: "a" }));
  const events = await collect(service, "create a.txt", { model: MODEL, repoRoot, permissionMode: "auto-accept-edits" });
  assert.ok(!events.some((event) => event.type === "approval_request"));
  assert.ok(fs.existsSync(path.join(repoRoot, "a.txt")));

  const commandService = createService(repoRoot, new AskingCli({ command: "echo hi" }));
  const commandEvents = await collect(commandService, "run echo", { model: MODEL, repoRoot, permissionMode: "auto-accept-edits" }, (event) => {
    if (event.type === "approval_request") {
      assert.equal(event.approval.kind, "command");
      assert.equal(event.approval.command, "echo hi");
      assert.equal(event.approval.canAlwaysAllow, true);
      commandService.respondToApproval({ approvalId: event.approval.id, decision: "decline" });
    }
  });
  assert.ok(commandEvents.some((event) => event.type === "approval_request"));
});

test("interrupt declines the pending approval and ends the turn", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, new AskingCli({ path: "late.txt", content: "x" }));
  const events = await collect(service, "create late.txt", { model: MODEL, repoRoot, permissionMode: "supervised" }, (event) => {
    if (event.type === "approval_request") {
      service.interruptChat(event.chatId);
    }
  });
  assert.equal(fs.existsSync(path.join(repoRoot, "late.txt")), false);
  assert.ok(events.some((event) => event.type === "interrupted"));
  assert.equal(service.approvalRegistry.pending().length, 0);
  const declined = auditActions(service).find((entry) => entry.action === "declined");
  assert.match(declined.detail, /interrupted/);
  assert.equal(declined.source, "cortex");
});

test("approval routes: list, respond (desktop and relay), bridge needs a token", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, new AskingCli({ command: "echo routed" }));
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  const base = backend.url;
  try {
    assert.match(service.approvalBridgeUrl, /\/api\/approvals\/bridge$/);
    const bridge = await fetch(`${base}/api/approvals/bridge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "made-up", toolName: "Bash", input: { command: "ls" } }),
    });
    assert.equal(bridge.status, 403);

    const response = await fetch(`${base}/api/chat/send-stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "run the command", model: MODEL, repoRoot, permissionMode: "supervised" }),
    });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const events = [];
    let done = false;
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line);
        events.push(event);
        if (event.type === "approval_request") {
          const listed = await (await fetch(`${base}/api/approvals?chatId=${event.chatId}`)).json();
          assert.equal(listed.approvals[0].id, event.approval.id);
          // The phone answers through the relay, which adds this header.
          const answer = await fetch(`${base}/api/approvals/respond`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-PocketAI-Relay-Device": "phone-1" },
            body: JSON.stringify({ approvalId: event.approval.id, decision: "approve", chatId: event.chatId }),
          });
          assert.equal(answer.status, 200);
          const again = await fetch(`${base}/api/approvals/respond`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ approvalId: event.approval.id, decision: "approve" }),
          });
          assert.equal(again.status, 400);
        }
        if (event.type === "completed" || event.type === "error") done = true;
      }
    }
    assert.equal(events.at(-1).type, "completed");
    assert.match(events.at(-1).assistantMessage, /routed/);
    const approved = auditActions(service).find((entry) => entry.action === "approved");
    assert.match(approved.detail, /by relay:phone-1/);
    assert.ok(auditActions(service).some((entry) => entry.action === "run_command" && entry.command === "echo routed"));
  } finally {
    await backend.close();
  }
});

test("a stricter mode holds at once for what Codex asks, and the window says what waits", async () => {
  const repoRoot = makeTempRepo();
  const answers = [];
  let modes = [];
  const cli = new AskingCli({});
  let service;
  cli.chatCompletionStreamRaw = async (_messages, _model, { askApproval, modeNow }) => {
    const chatId = service.requestRegistry.ids()[0];
    const waiting = askApproval({ kind: "command", toolName: "shell", command: "npm publish", cwd: repoRoot });
    const { config } = service.updateChatPreferences({ chatId, repoRoot, permissionMode: "read-only" });
    answers.push(config.permissionModeInfo.turnNote, (await waiting).decision, (await askApproval({ kind: "command", toolName: "shell", command: "npm test", cwd: repoRoot })).decision);
    modes = [modeNow()];
    return "done";
  };
  service = createService(repoRoot, cli);
  await Array.fromAsync(service.sendMessageEvents("go", { repoRoot, model: "codex:gpt-5.4", permissionMode: "full-access" }));
  assert.match(answers[0], /^Read-only applies from the next message/);
  assert.deepEqual([...answers.slice(1), ...modes], ["decline", "decline", "read-only"]);
});

test("chat preferences switch modes, migrate legacy values and audit the change", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, new AskingCli({}));
  const chatId = service.chatStore.createChat([], { model: MODEL, toolSafetyMode: "read" });
  assert.equal(service.listChats(repoRoot)[0].permissionMode, "read-only");

  service.updateChatPreferences({ chatId, permissionMode: "supervised", repoRoot });
  assert.equal(service.chatStore.loadChat(chatId).permission_mode, "supervised");
  assert.equal(service.chatStore.loadChat(chatId).tool_safety_mode, "write");
  // An old client sending "write" keeps the chat supervised.
  service.updateChatPreferences({ chatId, toolSafetyMode: "write", repoRoot });
  assert.equal(service.chatStore.loadChat(chatId).permission_mode, "supervised");
  const changed = auditActions(service).filter((entry) => entry.action === "permission_mode_changed");
  assert.equal(changed.length, 1);
  assert.match(changed[0].detail, /read-only -> supervised/);
});

test("codex approval requests are answered from the user's decision", async () => {
  const provider = new CodexProvider(os.tmpdir());
  const stdin = new PassThrough();
  const written = [];
  stdin.on("data", (chunk) => written.push(...String(chunk).split("\n").filter(Boolean).map((line) => JSON.parse(line))));
  const child = { stdin };
  const items = new Map([["item-2", { id: "item-2", type: "fileChange", changes: [{ path: "a.txt", diff: "+a", kind: { type: "add" } }] }]]);
  const asked = [];
  const askApproval = async (summary) => {
    asked.push(summary);
    return { decision: summary.kind === "command" ? "approve" : "decline" };
  };

  await provider.answerServerRequest(child, { id: 7, method: "item/commandExecution/requestApproval", params: { itemId: "item-1", command: "npm test", cwd: "/r" } }, { askApproval, items });
  await provider.answerServerRequest(child, { id: 8, method: "item/fileChange/requestApproval", params: { itemId: "item-2" } }, { askApproval, items });
  await provider.answerServerRequest(child, { id: 9, method: "execCommandApproval", params: { command: ["git", "status"] } }, { askApproval, items });
  await provider.answerServerRequest(child, { id: 10, method: "item/tool/requestUserInput", params: {} }, { askApproval, items });
  // No handler: never a silent approve.
  await provider.answerServerRequest(child, { id: 11, method: "item/commandExecution/requestApproval", params: { command: "rm x" } }, { askApproval: null, items });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(asked.map((s) => [s.kind, s.command || s.path]), [["command", "npm test"], ["file_change", "a.txt"], ["command", "git status"]]);
  assert.match(asked[1].diff, /\+a/);
  const byId = new Map(written.map((message) => [message.id, message]));
  assert.equal(byId.get(7).result.decision, "accept");
  assert.equal(byId.get(8).result.decision, "decline");
  assert.equal(byId.get(9).result.decision, "approved");
  assert.equal(byId.get(10).error.code, -32601);
  assert.equal(byId.get(11).result.decision, "decline");
});

test("codex auto-accept edits answers in-repo patches itself, audited, and asks for outside ones", async () => {
  const repoRoot = makeTempRepo();
  const service = createService(repoRoot, new AskingCli({}));
  const provider = new CodexProvider(repoRoot);
  const stdin = new PassThrough();
  const written = [];
  stdin.on("data", (chunk) => written.push(...String(chunk).split("\n").filter(Boolean).map((line) => JSON.parse(line))));
  const events = [];
  service.approvalRegistry.subscribe("chat-c", (event) => events.push(event));
  const askApproval = (summary) => service.approvalRegistry.request("chat-c", { ...summary, repoRoot }).promise;
  const items = new Map([
    ["inside", { id: "inside", type: "fileChange", changes: [{ path: path.join(repoRoot, "a.txt"), diff: "+a", kind: { type: "add" } }] }],
    ["outside", { id: "outside", type: "fileChange", changes: [{ path: path.join(os.tmpdir(), "elsewhere.txt"), diff: "+b", kind: { type: "add" } }] }],
  ]);
  await provider.answerServerRequest({ stdin }, { id: 1, method: "item/fileChange/requestApproval", params: { itemId: "inside" } }, { askApproval, items, permissionMode: "auto-accept-edits" });
  assert.equal(events.length, 0, "no card for an in-repo edit");
  const outside = provider.answerServerRequest({ stdin }, { id: 2, method: "item/fileChange/requestApproval", params: { itemId: "outside" } }, { askApproval, items, permissionMode: "auto-accept-edits" });
  assert.equal(events[0]?.type, "approval_request");
  service.respondToApproval({ approvalId: events[0].approval.id, decision: "decline" });
  await outside;
  await new Promise((resolve) => setImmediate(resolve));
  const byId = new Map(written.map((message) => [message.id, message]));
  assert.equal(byId.get(1).result.decision, "accept");
  assert.equal(byId.get(2).result.decision, "decline");
  const autoApproved = auditActions(service).find((entry) => entry.action === "approved");
  assert.equal(autoApproved.source, "cortex");
  assert.match(autoApproved.detail, /auto-accept edits mode/);
});

test("claude: approval arguments and tool summaries", () => {
  const provider = new ClaudeCliProvider(os.tmpdir());
  const args = provider.buildArgs("claude:haiku", { permissionMode: "supervised", asks: true });
  assert.equal(args[args.indexOf("--permission-prompt-tool") + 1], "stdio");
  assert.ok(!args.includes("--dangerously-skip-permissions"));
  assert.ok(provider.buildArgs("claude:haiku", { permissionMode: "full-access" }).includes("--dangerously-skip-permissions"));

  assert.deepEqual(claudeToolSummary("Bash", { command: "ls", description: "list" }), { kind: "command", toolName: "Bash", command: "ls", reason: "list" });
  const edit = claudeToolSummary("Edit", { file_path: "a.js", old_string: "x", new_string: "y" });
  assert.equal(edit.kind, "file_change");
  assert.match(edit.diff, /-x/);
  assert.match(edit.diff, /\+y/);
});

test("claude: the approval server of an older Claude refuses what it can't ask about", async () => {
  const previous = { url: process.env.CORTEX_APPROVAL_URL, token: process.env.CORTEX_APPROVAL_TOKEN };
  const service = createService(makeTempRepo(), new AskingCli({}));
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  const ask = async (args) => JSON.parse((await callApprove(args)).content[0].text);
  try {
    const asked = [];
    service.approvalBridges.set("tok", { chatId: "chat-x", handle: async (...call) => { asked.push(call); return { decision: "approve", by: "desktop" }; } });
    Object.assign(process.env, { CORTEX_APPROVAL_URL: service.approvalBridgeUrl, CORTEX_APPROVAL_TOKEN: "tok" });
    assert.deepEqual(await ask({ tool_name: "Bash", input: { command: "ls" }, tool_use_id: "t1" }), { behavior: "allow", updatedInput: { command: "ls" } });
    assert.deepEqual(asked, [["Bash", { command: "ls" }, "t1"]]);
    for (const input of [undefined, null, "rm -rf /", ["ls"]]) assert.equal((await ask({ tool_name: "Bash", input })).behavior, "deny");
    process.env.CORTEX_APPROVAL_TOKEN = "wrong";
    assert.equal((await ask({ tool_name: "Bash", input: { command: "ls" } })).behavior, "deny");
    assert.equal(asked.length, 1);
  } finally {
    process.env.CORTEX_APPROVAL_URL = previous.url || "";
    process.env.CORTEX_APPROVAL_TOKEN = previous.token || "";
    await backend.close();
  }
});

test("a write to a codex process that just exited does not crash the backend", async () => {
  const { Writable } = require("node:stream");
  const provider = new CodexProvider(os.tmpdir());
  // Still "writable" when checked, but the pipe is gone: the failure arrives
  // later as an "error" event, which is fatal when nothing listens for it.
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    },
  });
  provider.writeAppServerMessage({ stdin }, { id: 1, result: { decision: "accept" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stdin.destroyed, true);
});
