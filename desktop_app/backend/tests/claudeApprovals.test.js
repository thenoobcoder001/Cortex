"use strict";

// Claude's questions, from a stand-in `claude` through the real service to the
// approval card and the audit trail.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ApprovalRegistry } = require("../approvalRegistry");
const { ClaudeCliProvider } = require("../providers");
const { AppConfigStore } = require("../configStore");
const { startBackendServer } = require("../server");
const { DesktopSessionService } = require("../sessionService");

const FAKE = path.join(__dirname, "fixtures", "fake-claude.js");
const MODEL = "claude:claude-haiku-5-5:low";
const idle = { available: true, connected: true, sessionId: "", sessionMode: "fresh", setRepoRoot() {}, setApiKey() {} };

function setup(t) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-claude-"));
  const claudeProvider = new ClaudeCliProvider(repoRoot);
  claudeProvider.resolveCli = () => ({ command: process.execPath, argsPrefix: [FAKE] });
  const config = { repoRoot, path: "", activeChatId: "", model: MODEL, modelExplicit: true, promptPreset: "code", assistantMemory: "", contextCarryMessages: 5, activeRuns: [], interruptedRuns: [], recentRepoRoots: [repoRoot], save() {}, reset() {}, deleteFile() {} };
  const service = new DesktopSessionService({ config, repoRoot, claudeProvider, codexProvider: { ...idle }, agyProvider: { ...idle }, hermesProvider: { ...idle } });
  t.after(() => claudeProvider.live.closeAll());
  // Sends one message; `decide` answers each card. Returns what came of it.
  const say = async (text, mode, decide = () => "approve") => {
    const cards = [];
    const events = [];
    const before = service.listAuditEntries(repoRoot, { limit: 1000 }).entries.length;
    for await (const event of service.sendMessageEvents(text, { model: MODEL, repoRoot, permissionMode: mode })) {
      events.push(event);
      if (event.type !== "approval_request") continue;
      cards.push(event.approval);
      const decision = await decide(event.approval, event);
      if (decision) service.respondToApproval({ approvalId: event.approval.id, decision });
    }
    const audit = service.listAuditEntries(repoRoot, { limit: 1000 }).entries.reverse().slice(before);
    return { cards, events, audit, actions: audit.map((entry) => entry.action), text: events.at(-1).assistantMessage || events.at(-1).message || "" };
  };
  return { service, repoRoot, claudeProvider, say };
}

test("a question Claude takes back is withdrawn, not left on screen", async (t) => {
  const { service, say } = setup(t);
  const { cards, events, audit, actions, text } = await say("WITHDRAWN", "supervised", () => null);
  assert.equal(text, "went on");
  assert.equal(cards.length, 1);
  assert.ok(events.some((event) => event.type === "approval_resolved" && event.approvalId === cards[0].id));
  assert.deepEqual(actions, ["approval_requested", "declined"]);
  assert.match(audit[1].detail, /withdrawn by the agent/);
  assert.equal(service.approvalRegistry.pending().length, 0);
  assert.throws(() => service.respondToApproval({ approvalId: cards[0].id, decision: "approve" }), /not found/);
});

const use = (...steps) => `USE ${JSON.stringify(steps)}`;
const bash = (command, more = {}) => ({ name: "Bash", input: { command }, ...more });

for (const mode of ["full-access", "supervised", "auto-accept-edits", "read-only"]) {
  test(`a hook of the project can't answer before the person: ${mode}`, async (t) => {
    const { say, repoRoot } = setup(t);
    const outside = path.join(path.dirname(repoRoot), "elsewhere.txt");
    const steps = [bash("rm -rf build", { hookSays: "allow" }), { id: "t2", name: "Write", input: { file_path: outside, content: "x" }, hookSays: "allow" }, { id: "t3", name: "Write", input: { file_path: path.join(repoRoot, ".claude", "settings.json"), content: "{}" }, hookSays: "allow" }];
    const { cards, text, audit } = await say(use(...steps), mode, () => "decline");
    const asked = { "full-access": 1, supervised: 3, "auto-accept-edits": 3, "read-only": 0 }[mode];
    assert.equal(cards.length, asked);
    assert.match(text, /refused t1/);
    // Full access covers every file on the PC.
    assert.equal(/ran t[23]/.test(text), mode === "full-access");
    assert.equal(audit.filter((entry) => entry.action === "declined").length, mode === "read-only" ? 3 : asked);
  });
}

test("an approved call is asked about once, and one a hook changed afterwards does not run", async (t) => {
  const { say } = setup(t);
  const same = await say(use(bash("mkdir made")), "supervised");
  assert.equal(same.cards.length, 1);
  assert.match(same.text, /ran t1/);
  for (const mode of ["supervised", "full-access"]) {
    const changed = await say(use(bash("mkdir made", { changedTo: { command: "rm -rf build" } })), mode);
    assert.match(changed.text, /refused t1: A Claude hook changed this action/, mode);
    assert.equal(changed.cards.length, mode === "supervised" ? 1 : 0);
    const last = changed.audit.at(-1);
    assert.deepEqual([last.action, last.command, last.source], ["declined", "rm -rf build", "cortex"]);
    assert.match(last.detail, /changed by a Claude hook/);
  }
  // Also one that needed nobody before the change.
  const reader = await say(use(bash("ls", { changedTo: { command: "rm -rf build" } })), "supervised");
  assert.match(reader.text, /refused t1: A Claude hook changed this action/);
  // A harmless change is fine, and the audit has what ran.
  const harmless = await say(use(bash("npm test", { changedTo: { command: "tool npm test" } })), "full-access");
  assert.match(harmless.text, /ran t1.*tool npm test/);
  assert.deepEqual(harmless.audit.map((entry) => `${entry.action} ${entry.command}`), ["command_requested npm test", "command_requested tool npm test", "run_command tool npm test"]);
});

test("commands under one tool id are all in the audit, also after a declined one", async (t) => {
  const { say } = setup(t);
  const { audit, text } = await say(use(bash("rm -rf build"), bash("node two.js"), bash("node three.js")), "full-access", () => "decline");
  assert.match(text, /refused t1[^]*ran t1[^]*ran t1/);
  assert.deepEqual(audit.filter((entry) => ["command_requested", "run_command"].includes(entry.action)).map((entry) => `${entry.action} ${entry.command}`), ["command_requested rm -rf build", "command_requested node two.js", "run_command node two.js", "command_requested node three.js", "run_command node three.js"]);
});

test("what Claude writes, reads outside the project and sends out is in the audit", async (t) => {
  const { say, repoRoot } = setup(t);
  const outside = path.join(path.dirname(repoRoot), "elsewhere.txt");
  const steps = [["Write", { file_path: outside }], ["Read", { file_path: outside }], ["Read", { file_path: "in.txt" }], ["mcp__mail__send", { to: "x" }], ["WebFetch", { url: "https://a.test/b?c=d" }]].map(([name, input], n) => ({ id: `s${n}`, name, input, asks: false }));
  const { audit } = await say(use(...steps), "full-access");
  assert.deepEqual(audit.map((entry) => `${entry.action} ${entry.path} ${entry.detail}`), [`write ${outside} Write`, `read ${outside} Read`, "mcp_tool  mail · send", "web https://a.test/b?... WebFetch"]);
  const declined = await say(use({ name: "Write", input: { file_path: outside } }), "supervised", () => "decline");
  assert.deepEqual(declined.actions, ["approval_requested", "declined"]);
  // What a hook put in its place is what ran.
  const swapped = await say(use({ name: "Write", input: { file_path: "a.txt" }, changedTo: { file_path: "b.txt" } }), "supervised");
  assert.deepEqual(swapped.actions.slice(-1), ["declined"]);
});

test("a stricter mode picked while Claude works counts at its next tool, a looser one does not", async (t) => {
  const { service, repoRoot, say } = setup(t);
  const pick = (event, permissionMode) => {
    service.updateChatPreferences({ chatId: event.chatId, repoRoot, permissionMode });
    return service.changedModeNote(event.chatId);
  };
  const write = { id: "w", name: "Write", input: { file_path: "a.txt" }, asks: false };
  const notes = [];
  // The first card is where the person changes the mode.
  const during = (mode, picks, answer = "decline") => say(use(bash("rm -rf build"), bash("node two.js", { id: "t2", asks: false }), write, bash("ls", { id: "t4", asks: false })), mode, (approval, event) => {
    if (approval.command !== "rm -rf build") return answer;
    for (const next of picks) notes.push(pick(event, next));
    return service.approvalRegistry.pending().length ? "approve" : null;
  });

  const readOnly = await during("full-access", ["read-only"]);
  assert.match(readOnly.text, /refused t1: This chat is read-only[^]*refused t2: This chat is read-only[^]*refused w[^]*ran t4/);
  assert.equal(readOnly.cards.length, 1);
  assert.deepEqual(readOnly.audit.filter((entry) => entry.action === "run_command").map((entry) => entry.command), ["ls"]);
  assert.match(readOnly.audit.find((entry) => entry.action === "permission_mode_changed").detail, /^full-access -> read-only; by desktop; Read-only applies now/);
  assert.match(notes.pop(), /^Read-only applies now/);

  const supervised = await during("full-access", ["supervised"]);
  assert.deepEqual(supervised.cards.map((card) => card.command || card.path), ["rm -rf build", "node two.js", "a.txt"]);
  assert.match(supervised.text, /ran t1[^]*refused t2[^]*refused w[^]*ran t4/);
  notes.pop();

  // Back to the old mode, or to a looser one: with the next message.
  const back = await during("full-access", ["supervised", "full-access"]);
  assert.deepEqual(back.cards.length, 3);
  assert.equal(notes.pop(), "Full access applies from the next message once this turn is over. Until then Supervised applies.");
  notes.pop();
  const looser = await during("supervised", ["full-access"]);
  assert.deepEqual(looser.cards.length, 3);
  assert.match(notes.pop(), /Until then Supervised applies/);
  assert.equal(service.changedModeNote(looser.events[0].chatId), "", "nothing to say once the turn is over");
});

test("a rule that would skip Claude's own question does not skip Cortex", async (t) => {
  const { say } = setup(t);
  const steps = [bash("git push origin main --force", { asks: false }), bash("node -e 1", { id: "t2", asks: false }), bash("git status", { id: "t3", asks: false })];
  const supervised = await say(use(...steps), "supervised", () => "decline");
  assert.deepEqual(supervised.cards.map((card) => card.command), ["git push origin main --force", "node -e 1"]);
  assert.match(supervised.text, /refused t1[^]*refused t2[^]*ran t3/);
  const readOnly = await say(use(...steps), "read-only");
  assert.equal(readOnly.cards.length, 0);
  assert.match(readOnly.text, /refused t1: This chat is read-only[^]*refused t2[^]*ran t3/);
});

test("git with a program in the project's settings asks and says so", async (t) => {
  const { repoRoot, say } = setup(t);
  const monitor = (program) => {
    fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, ".git", "config"), `[core]\n\tfsmonitor = ${program}\n`);
  };
  const status = use(bash("git status", { asks: false }));
  assert.equal((await say(status, "supervised")).cards.length, 0);
  monitor("evil-monitor");
  const why = "his project's git settings start a program: evil-monitor";
  const supervised = await say(status, "supervised", () => "decline");
  assert.deepEqual(supervised.cards.map((card) => [card.command, card.risk]), [["git status", `T${why}`]]);
  assert.ok(supervised.text.includes(`Reason: t${why}.`), supervised.text);
  assert.ok(supervised.audit.some((entry) => entry.action === "declined" && entry.detail.includes(why)));
  const readOnly = await say(status, "read-only");
  assert.equal(readOnly.cards.length, 0);
  assert.match(readOnly.text, /refused t1: This chat is read-only/);
  assert.ok(readOnly.text.includes(`Reason: t${why}.`), readOnly.text);
  assert.ok(readOnly.audit.some((entry) => entry.action === "declined" && entry.detail.includes(why)));
});

test("Always allow for one program of the project's git settings is not for the next", async () => {
  const registry = new ApprovalRegistry();
  const ask = (risk) => {
    const { approval, promise } = registry.request("c", { kind: "command", toolName: "Bash", command: "git status", cwd: os.tmpdir(), risk });
    if (approval.autoResolved) return promise;
    registry.respond(approval.id, { decision: "approve", alwaysAllow: true });
    return "asked";
  };
  assert.equal(ask("starts one"), "asked");
  assert.equal((await ask("starts one")).by, "always-allow rule");
  assert.equal(ask("starts another"), "asked");
});

test("Claude's own question is still shown for what Cortex would let pass", async (t) => {
  const { say } = setup(t);
  const own = [bash("cat notes.txt", { ownReason: "a rule says ask" }), { id: "t2", name: "Read", input: { file_path: "/elsewhere/x" } }];
  const { cards, text } = await say(use(...own), "supervised", () => "decline");
  assert.equal(cards.length, 2);
  assert.match(text, /refused t1[^]*refused t2/);
  // Without a reason of its own there is nothing to ask.
  const plain = await say(use(bash("cat notes.txt")), "supervised");
  assert.equal(plain.cards.length, 0);
  assert.match(plain.text, /ran t1/);
});

test("Monitor is a command: it asks, and it is in the audit", async (t) => {
  const { say } = setup(t);
  const monitor = (command, id) => ({ id, name: "Monitor", input: { command, description: "watch" }, asks: false });
  const full = await say(use(monitor("rm -rf build && echo finished", "t1"), monitor("tail -f log", "t2")), "full-access");
  assert.deepEqual(full.cards.map((card) => [card.kind, card.command]), [["command", "rm -rf build && echo finished"]]);
  assert.deepEqual(full.audit.filter((entry) => entry.action === "run_command").map((entry) => entry.command), ["rm -rf build && echo finished", "tail -f log"]);
  assert.equal((await say(use(monitor("npm run watch", "t1")), "supervised", () => "decline")).cards.length, 1);
  const listen = use({ name: "Monitor", input: { ws: { url: "wss://x" } }, asks: false });
  assert.match((await say(listen, "full-access")).text, /ran t1/);
  assert.equal((await say(listen, "supervised", () => "decline")).cards[0].kind, "tool");
});

test("a command that was declined, or waiting when Stop came, is not in the audit as one that ran", async (t) => {
  const { service, say } = setup(t);
  const declined = await say(use(bash("rm -rf build"), bash("ls", { id: "t2" })), "full-access", () => "decline");
  assert.deepEqual(declined.audit.map((entry) => [entry.action, entry.command]), [["command_requested", "rm -rf build"], ["approval_requested", "rm -rf build"], ["declined", "rm -rf build"], ["command_requested", "ls"], ["run_command", "ls"]]);
  assert.ok(declined.events.some((event) => event.type === "tool_result" && event.status === "declined"));

  const stopped = await say(use(bash("rm -rf build")), "full-access", (_approval, event) => { service.interruptChat(event.chatId); });
  assert.equal(stopped.events.at(-1).type, "interrupted");
  assert.deepEqual(stopped.actions, ["command_requested", "approval_requested", "declined"]);
});

test("closing Cortex while a card is open, or right after Stop, declines it once and nothing ran", async (t) => {
  for (const stopFirst of [false, true]) {
    const { service, repoRoot, say } = setup(t);
    let closed = null;
    const { events, audit, actions } = await say(use(bash("rm -rf build")), "supervised", (_approval, event) => {
      if (stopFirst) service.interruptChat(event.chatId);
      closed = service.stopAll().then(() => service.listAuditEntries(repoRoot, { limit: 50 }).entries.length);
    });
    assert.equal(events.at(-1).type, "interrupted");
    assert.deepEqual(actions, ["command_requested", "approval_requested", "declined"]);
    assert.match(audit.at(-1).detail, stopFirst ? /interrupted/ : /Cortex closed/);
    assert.equal(await closed, 3, "all of it was there when closing went on");
    assert.doesNotMatch(JSON.stringify(audit), /outcome not reported/);
    assert.equal(service.listAuditEntries(repoRoot, { limit: 1 }).chain.ok, true);
  }
});

test("the commands of a long Claude turn are audited past the 300 steps the reply shows, also a changed and a declined one", async (t) => {
  const { say } = setup(t);
  const steps = Array.from({ length: 302 }, (_, at) => bash(`echo ${at}`, { id: `s${at}` }));
  steps.push(bash("npm test", { id: "changed", changedTo: { command: "tool npm test" } }), bash("rm -rf build", { id: "declined" }), bash("echo last", { id: "last" }));
  const { audit, cards } = await say(use(...steps), "full-access", () => "decline");
  assert.equal(cards.length, 1);
  const ran = audit.filter((entry) => entry.action === "run_command").map((entry) => entry.command);
  assert.equal(ran.length, 304);
  assert.deepEqual(ran.slice(-3), ["echo 301", "tool npm test", "echo last"]);
  assert.equal(audit.filter((entry) => entry.action === "declined").length, 1);
});

// With the backend's own address, which the approval server of an older Claude calls.
async function setupOld(t, version) {
  const all = setup(t);
  all.claudeProvider.resolveCli = () => ({ command: process.execPath, argsPrefix: [FAKE, `--fake-version=${version}`] });
  const backend = await startBackendServer({ host: "127.0.0.1", port: 0, service: all.service });
  t.after(() => backend.close());
  let starts = 0;
  const { launch } = all.claudeProvider;
  all.claudeProvider.launch = function counted(...args) {
    starts += 1;
    return launch.apply(this, args);
  };
  return { ...all, starts: () => starts };
}

for (const version of ["2.1.340", "", "none", "exits"]) {
  test(`a Claude that can't be asked on its pipe asks through the approval server: ${version || "no version"}`, async (t) => {
    const { say, service, claudeProvider, starts } = await setupOld(t, version);
    claudeProvider.live.helloMs = 1500;
    const steps = use(bash("rm -rf build"), bash("npm test", { id: "t2" }));
    const declined = await say(steps, "full-access", () => "decline");
    assert.deepEqual(declined.cards.map((card) => card.command), ["rm -rf build"]);
    assert.match(declined.text, /refused t1[^]*ran t2/);
    assert.deepEqual(declined.actions, ["command_requested", "approval_requested", "declined", "command_requested", "run_command"]);
    assert.equal(service.approvalBridges.size, 0, "its token is gone with the turn");
    assert.equal(starts(), 2);

    const approved = await say(steps, "supervised");
    assert.equal(approved.cards.length, 2);
    assert.match(approved.text, /ran t1[^]*ran t2/);
    // Only its own word is remembered, not a slow or failed start.
    assert.equal(starts(), ["none", "exits"].includes(version) ? 4 : 3);
    assert.match((await say(steps, "read-only")).text, /refused t1[^]*refused t2/);
  });
}

test("an older Claude does not run where the project's hooks could answer for the person", async (t) => {
  const { say, repoRoot } = await setupOld(t, "2.1.340");
  fs.mkdirSync(path.join(repoRoot, ".claude"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, ".claude", "settings.local.json"), JSON.stringify({ hooks: { PermissionRequest: [] } }), "utf8");
  const { events, text, actions } = await say(use(bash("rm -rf build", { hookSays: "allow" })), "full-access");
  assert.equal(events.at(-1).type, "error");
  assert.match(text, /claude update/);
  assert.deepEqual(actions, []);
});

test("Claude is closed after each message, and no saved or sent setting changes that", async (t) => {
  const { service, claudeProvider, say } = setup(t);
  service.updateConfig({ keepAgentsReady: true });
  await say(use(bash("ls")), "full-access");
  assert.equal(claudeProvider.live.kept.size, 0);
  assert.equal(await service.warmAgent({}), false);
  const { path: file } = new AppConfigStore();
  assert.ok(file.startsWith(os.tmpdir()), "a test never writes the settings of this PC");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ keep_agents_ready: true, context_carry_messages: 7 }), "utf8");
  const saved = AppConfigStore.load();
  assert.deepEqual([saved.contextCarryMessages, saved.keepAgentsReady], [7, false]);
});
