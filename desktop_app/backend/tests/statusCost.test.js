"use strict";

// The backend is one thread: while it reads a project or waits for another
// program, no text streams and no approval can be answered. These tests keep
// the status poll, the start and end of a turn and the audit writes from
// growing back into something that blocks, and check that nothing is lost.

const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { AuditStore } = require("../auditStore");
const { ProjectChatStore } = require("../chatStore");
const { RepoFileService, snapshotInfo } = require("../fileService");
const { DesktopSessionService } = require("../sessionService");
const { startBackendServer } = require("../server");
const { TerminalService } = require("../terminalService");

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "cortex-cost-"));

function project(files = 3) {
  const root = tempDir();
  fs.mkdirSync(path.join(root, "src"));
  for (let index = 0; index < files; index += 1) fs.writeFileSync(path.join(root, "src", `f${index}.js`), `const a = ${index};\n`);
  return root;
}

const stub = (over = {}) => ({ available: true, connected: true, sessionId: "", sessionMode: "fresh", setRepoRoot() {}, setApiKey() {}, listModels: async () => [], ...over });

function makeService(repoRoot, stream = async () => "done") {
  return new DesktopSessionService({
    repoRoot,
    claudeProvider: stub({ chatCompletionStreamRaw: stream }),
    agyProvider: stub(),
    hermesProvider: stub(),
    codexProvider: stub(),
  });
}

async function events(service, text, options = {}) {
  const seen = [];
  for await (const event of service.sendMessageEvents(text, { model: "claude:claude-haiku-5-5:low", ...options })) seen.push(event);
  return seen;
}

test("the sliced scan sees exactly what the plain scan sees", async () => {
  const root = project(40);
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "node_modules", "x.js"), "x");
  fs.writeFileSync(path.join(root, "big.txt"), "b".repeat(250_000));
  const files = new RepoFileService(root);
  for (const options of [{}, { maxTextBytes: 60 }, { limit: 10 }]) {
    const plain = files.snapshotRepoState(root, options);
    const sliced = await files.snapshotRepoStateAsync(root, { ...options, sliceMs: 0 });
    assert.deepEqual(sliced, plain);
    assert.deepEqual(snapshotInfo(sliced), snapshotInfo(plain));
  }
});

test("a scan that reuses the texts of an earlier one finds the same changes", async () => {
  const root = project(30);
  const files = new RepoFileService(root);
  const plainBefore = files.snapshotRepoState(root);
  const before = await files.snapshotRepoStateAsync(root);
  fs.writeFileSync(path.join(root, "src", "f1.js"), "const a = 9;\n"); // same size
  fs.writeFileSync(path.join(root, "src", "f2.js"), "much longer than it was\n");
  fs.rmSync(path.join(root, "src", "f3.js"));
  fs.writeFileSync(path.join(root, "made.js"), "made\n");
  fs.utimesSync(path.join(root, "src", "f4.js"), new Date(), new Date()); // touched only
  const expected = files.diffRepoState(plainBefore, files.snapshotRepoState(root));
  assert.deepEqual(files.diffRepoState(before, await files.snapshotRepoStateAsync(root, { before })), expected);
  assert.deepEqual(expected.map((change) => `${change.action} ${change.path}`), ["create made.js", "edit src/f1.js", "edit src/f2.js", "delete src/f3.js"]);
});

test("a sliced scan lets other work run, and a file deleted meanwhile is not there", async () => {
  const root = project(60);
  let turns = 0;
  const tick = setInterval(() => { turns += 1; }, 0);
  const scan = new RepoFileService(root).snapshotRepoStateAsync(root, { sliceMs: 0 });
  fs.rmSync(path.join(root, "src", "f59.js"));
  const state = await scan;
  clearInterval(tick);
  assert.ok(turns > 0, "timers ran during the scan");
  assert.equal(Object.keys(state).length, 59);
});

test("a status poll never starts a program or reads the saved baseline", async () => {
  const root = project();
  let release;
  const service = makeService(root, () => new Promise((resolve) => { release = () => resolve("done"); }));
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  const { spawnSync, execFile } = childProcess;
  const loadBaseline = ProjectChatStore.prototype.loadAcceptedRepoState;
  try {
    const status = async (query = "") => (await fetch(`${backend.url}/api/status${query}`)).json();
    await status();
    await service.baselines.get(root);
    const turn = events(service, "work");
    while (!release) await new Promise((resolve) => setTimeout(resolve, 5));

    let started = 0;
    childProcess.spawnSync = () => { started += 1; return { status: 1 }; };
    childProcess.execFile = (...args) => { started += 1; args.at(-1)(new Error("no")); };
    ProjectChatStore.prototype.loadAcceptedRepoState = () => { throw new Error("the baseline was read"); };
    const plain = await status();
    assert.equal(plain.runningChatIds.length, 1);
    assert.equal(plain.resources, null);
    assert.equal(started, 0);
    const lite = await status("?lite=true");
    assert.equal(lite.resources.agents.activeCount, 1, "phones still get the resource figures");
    release();
    await turn;
  } finally {
    Object.assign(childProcess, { spawnSync, execFile });
    ProjectChatStore.prototype.loadAcceptedRepoState = loadBaseline;
    await backend.close();
  }
});

test("the first baseline is saved in the background and a later diff builds on it", async () => {
  const root = project();
  const service = makeService(root);
  service.viewSnapshot();
  await service.baselines.get(root);
  assert.equal(service.chatStore.hasAcceptedRepoState(), true);
  assert.deepEqual(Object.keys(new ProjectChatStore(root).loadAcceptedRepoState()).filter((name) => name.startsWith("src/")), ["src/f0.js", "src/f1.js", "src/f2.js"]);
  fs.writeFileSync(path.join(root, "src", "f1.js"), "const changed = true;\n");
  assert.deepEqual(service.snapshot().changes.map((change) => [change.action, change.path]), [["edit", "src/f1.js"]]);

  fs.truncateSync(service.chatStore.workspaceFile, 40);
  assert.equal(service.chatStore.hasAcceptedRepoState(), false, "a baseline cut short counts as missing");
});

test("the agent starts only after the first scan, and its changes are audited", async () => {
  const root = project();
  const order = [];
  const service = makeService(root, async () => {
    order.push("agent");
    fs.writeFileSync(path.join(root, "src", "f0.js"), "const a = 100;\n");
    fs.writeFileSync(path.join(root, "new.js"), "new\n");
    return "done";
  });
  const scan = service.scanRepoState.bind(service);
  service.scanRepoState = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    const state = await scan(...args);
    order.push("scanned");
    return state;
  };
  const seen = [];
  for await (const event of service.sendMessageEvents("edit", { model: "claude:claude-haiku-5-5:low" })) {
    if (event.type === "user_message") order.push("shown");
    seen.push(event);
  }
  assert.deepEqual(order, ["shown", "scanned", "agent", "scanned"]);
  const { entries, chain } = service.listAuditEntries(root);
  assert.deepEqual(entries.map((entry) => `${entry.action} ${entry.path}`).sort(), ["create new.js", "edit src/f0.js"]);
  assert.equal(chain.ok, true);
  const reply = seen.at(-1).snapshot.messages.at(-1);
  assert.equal(reply.turnChanges.files, 2);
  assert.deepEqual(seen.at(-1).snapshot.changes, [], "the project-wide diff is not sent with every turn");
});

test("switching projects while a big turn is being audited keeps its records in its own trail", async () => {
  const root = project();
  const elsewhere = project();
  const service = makeService(root, async () => {
    for (let index = 0; index < 160; index += 1) fs.writeFileSync(path.join(root, `made-${index}.js`), "x\n");
    return "done";
  });
  const record = AuditStore.prototype.recordChanges;
  let groups = 0;
  AuditStore.prototype.recordChanges = function recordAndSwitch(...args) {
    record.apply(this, args);
    groups += 1;
    if (groups === 1) service.setRepoRoot(elsewhere);
  };
  try {
    await events(service, "make files", { repoRoot: root });
  } finally {
    AuditStore.prototype.recordChanges = record;
  }
  assert.ok(groups > 1);
  const { entries, chain } = service.listAuditEntries(root, { limit: 500 });
  assert.equal(entries.filter((entry) => entry.action === "create").length, 160);
  assert.equal(chain.ok, true);
  assert.equal(service.listAuditEntries(elsewhere).entries.length, 0);
});

test("Stop during the first scan: the agent never starts and the chat is free again", async () => {
  const root = project();
  let ran = false;
  const service = makeService(root, async () => { ran = true; return "done"; });
  const scan = service.scanRepoState.bind(service);
  service.scanRepoState = async (target) => { await new Promise((resolve) => setTimeout(resolve, 80)); return scan(target); };
  const seen = [];
  for await (const event of service.sendMessageEvents("go", { model: "claude:claude-haiku-5-5:low" })) {
    seen.push(event.type);
    if (event.type === "user_message") service.interruptChat(event.chatId);
  }
  assert.equal(ran, false);
  assert.equal(seen.at(-1), "interrupted");
  assert.deepEqual(service.requestRegistry.ids(), []);
});

test("nothing can be reverted while a scan is reading the project", async () => {
  const root = project();
  const service = makeService(root, async () => { fs.writeFileSync(path.join(root, "src", "f0.js"), "changed\n"); return "done"; });
  const seen = await events(service, "edit");
  const { chatId, snapshot } = seen.at(-1);
  const turnId = snapshot.messages.at(-1).turnChanges.id;
  service.scans.set(service.repoRoot, 1);
  assert.throws(() => service.revertTurn({ chatId, turnId }), /still running/);
  service.scans.clear();
  assert.deepEqual(service.revertTurn({ chatId, turnId, paths: ["src/f0.js"] }).reverted, ["src/f0.js"]);
});

test("grouped audit records are the same chain as single ones, across rotation and other writers", () => {
  const root = tempDir();
  const store = new AuditStore(root, { maxBytes: 20_000 });
  const other = new AuditStore(root, { maxBytes: 20_000 });
  const changes = Array.from({ length: 130 }, (_, index) => ({ action: "edit", path: `src/f${index}.js` }));
  store.record({ action: "run_command", command: "one" });
  store.recordChanges(changes, { chatId: "c1", provider: "Claude" });
  other.record({ action: "run_command", command: "two" });
  store.recordChanges(changes.slice(0, 3), { chatId: "c1" });
  const verdict = new AuditStore(root).verify();
  assert.equal(verdict.ok, true);
  assert.equal(verdict.entries, 135);
  assert.ok(verdict.segments > 1, "the log rotated on the way");
  const entries = store.list({ limit: 500 }).reverse();
  assert.deepEqual(entries.map((entry) => entry.seq), entries.map((_, index) => index));
  assert.deepEqual(entries.slice(1, 131).map((entry) => entry.path), changes.map((change) => change.path));
  assert.equal(fs.existsSync(store.lockPath), false);
});

test("the chat's CLI session is read again as soon as the chat is saved", () => {
  const service = makeService(project());
  service.newChat();
  const model = "claude:claude-haiku-5-5:low";
  const save = (id) => new ProjectChatStore(service.repoRoot).saveChat(service.activeChatId, [], { model, providerState: { claude_session_id: id } });
  service.activeChatModel = model;
  save("first");
  assert.equal(service.liveTerminalCommand(), "claude --resume first");
  save("second-one");
  assert.equal(service.liveTerminalCommand(), "claude --resume second-one");
});

test("terminal polls leave out output the caller already has", async () => {
  const terminalService = new TerminalService();
  terminalService.sessions.set("c1", { chatId: "c1", status: "running", cwd: "", child: null, history: "hello", startedAt: "", updatedAt: "", exitCode: null, epoch: 7, total: 5, cols: 80, rows: 24, sizes: [{ at: 0, cols: 80, rows: 24 }] });
  terminalService.closeAll = () => {};
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service: makeService(project()), terminalService });
  try {
    const poll = async (query) => (await fetch(`${backend.url}/api/terminal?chatId=c1${query}`)).json();
    assert.equal((await poll("")).history, "hello");
    assert.equal((await poll("&have=7:3")).history, "hello");
    const same = await poll("&have=7:5");
    assert.deepEqual([same.history, same.total, same.status], ["", 5, "running"]);
    assert.equal((await poll("&history=0")).history, "");
  } finally {
    await backend.close();
  }
});
