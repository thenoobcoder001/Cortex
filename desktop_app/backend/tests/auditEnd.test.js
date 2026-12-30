"use strict";

// The trail against what this PC remembers of it: what is cut off, unreadable
// or was never written shows, and what is harmless raises no alarm.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { projectDataDir } = require("../projectData");
const platform = require("../platform");
const { AuditStore } = require("../auditStore");
const { startBackendServer } = require("../server");
const { assertInside, auditTrail, makeService, runTurn, tempFolder, tempProject } = require("./support/sandbox");

const logOf = (repoRoot) => path.join(projectDataDir(repoRoot, "audit"), "audit.jsonl");
const read = (repoRoot) => fs.readFileSync(logOf(repoRoot), "utf8");
const record = (repoRoot, count = 1, options = {}) => {
  const store = new AuditStore(repoRoot, options);
  return Array.from({ length: count }, (_, index) => store.record({ action: "run_command", command: `step ${index}` }));
};
const verify = (repoRoot) => new AuditStore(repoRoot).verify();

function assertBroken(repoRoot, seq, problem, what) {
  const verdict = verify(repoRoot);
  assert.equal(verdict.ok, false, what);
  assert.equal(verdict.brokenAtSeq, seq, what);
  assert.match(verdict.problem, problem, what);
}

function assertFine(repoRoot, note = null) {
  const verdict = verify(repoRoot);
  assert.equal(verdict.ok, true, verdict.problem);
  if (note) assert.match(verdict.note, note);
  else assert.equal(verdict.note, undefined);
}

// Another PC or another version: writes with its own memory of the trail.
function elsewhere(t, work) {
  const mine = platform.getAppDataDir;
  const folder = tempFolder(t);
  // The same trails, without what Cortex remembers about them.
  fs.mkdirSync(path.join(mine(), "projects"), { recursive: true });
  fs.symlinkSync(path.join(mine(), "projects"), path.join(folder, "projects"), "junction");
  platform.getAppDataDir = () => folder;
  try {
    return work();
  } finally {
    platform.getAppDataDir = mine;
  }
}

test("a trail that was cut, emptied, deleted or made unreadable is not verified", (t) => {
  const repoRoot = tempProject(t);
  record(repoRoot, 10);
  const good = read(repoRoot);
  const lines = good.trimEnd().split("\n");
  assertFine(repoRoot);
  const cases = {
    "the last lines cut": [`${lines.slice(0, 6).join("\n")}\n`, 6, /Entries #6 to #9, written here until .* are missing|Missing: Entries #6 to #9/],
    "emptied": ["", 0, /Entries #0 to #9/],
    "a line that can't be read": [good.replace(lines[4], lines[4].slice(0, -3)), 4, /can't be read/],
    "text put in the middle": [[...lines.slice(0, 5), "garbage {{{", ...lines.slice(5)].join("\n"), 5, /can't be read/],
    "a line that is no entry": [[...lines.slice(0, 5), "null", ...lines.slice(5)].join("\n"), 5, /can't be read/],
    "the last line damaged": [`${[...lines.slice(0, 9), lines[9].slice(0, -5)].join("\n")}\n`, 9, /can't be read/],
    "one key twice": [good.replace('"command":"step 3"', '"command":"innocent","command":"step 3"'), 3, /was changed/],
    "the first lines cut": [`${lines.slice(3).join("\n")}\n`, 3, /What came before/],
  };
  for (const [what, [text, seq, problem]] of Object.entries(cases)) {
    fs.writeFileSync(logOf(repoRoot), text);
    assertBroken(repoRoot, seq, problem, what);
  }
  fs.unlinkSync(logOf(repoRoot));
  assertBroken(repoRoot, 0, /Entries #0 to #9/, "deleted");
  fs.mkdirSync(logOf(repoRoot));
  const verdict = verify(repoRoot);
  assert.equal(verdict.ok, false);
  assert.match(verdict.problem, /not a file/);
  fs.rmdirSync(logOf(repoRoot));
  fs.writeFileSync(logOf(repoRoot), good);
  assertFine(repoRoot);
});

test("work that goes on after a cut doesn't hide it", (t) => {
  const repoRoot = tempProject(t);
  record(repoRoot, 10);
  fs.writeFileSync(logOf(repoRoot), `${read(repoRoot).split("\n").slice(0, 4).join("\n")}\n`);
  record(repoRoot, 3);
  assertBroken(repoRoot, 4, /Entries #4 to #9/);
  const entries = new AuditStore(repoRoot).list();
  assert.equal(entries.length, 8);
  assert.equal(entries[3].action, "audit_entries_missing");
  assert.match(entries[3].detail, /Entries #4 to #9/);
});

test("a deleted oldest archive is missed, also when the rest starts a chain of its own", (t) => {
  const repoRoot = tempProject(t);
  record(repoRoot, 40, { maxBytes: 1500 });
  assertFine(repoRoot);
  fs.unlinkSync(`${logOf(repoRoot)}.1`);
  assert.equal(verify(repoRoot).ok, false);
});

test("a deleted archive is still missed after work goes on", (t) => {
  const repoRoot = tempProject(t);
  // Old versions started every file with a chain of its own, so the links
  // don't tell.
  elsewhere(t, () => record(repoRoot, 5));
  const aside = path.join(tempFolder(t), "audit.jsonl");
  fs.renameSync(logOf(repoRoot), aside);
  elsewhere(t, () => record(repoRoot, 5));
  fs.renameSync(aside, `${logOf(repoRoot)}.1`);
  record(repoRoot);
  assertFine(repoRoot, /first saw this trail/);

  fs.unlinkSync(`${logOf(repoRoot)}.1`);
  assertBroken(repoRoot, 0, /Missing/);
  record(repoRoot);
  assertBroken(repoRoot, 0, /Missing/);
  assert.equal(new AuditStore(repoRoot).list()[1].action, "audit_entries_missing");
});

test("a gap the person knows about stays named, and a new one is red again", (t) => {
  const repoRoot = tempProject(t);
  const cut = (lines) => fs.writeFileSync(logOf(repoRoot), `${read(repoRoot).split("\n").slice(0, lines).join("\n")}\n`);
  const actions = () => new AuditStore(repoRoot).list().map((entry) => entry.action);
  record(repoRoot, 10);
  assert.equal(new AuditStore(repoRoot).acknowledge([{ to: 9, written: 0 }]), null);
  cut(6); // not yet noted in the trail
  const first = verify(repoRoot);
  assert.equal(first.acknowledgedAt, null);
  const entry = new AuditStore(repoRoot).acknowledge(first.gaps);
  assert.equal(entry.action, "audit_gap_acknowledged");
  assert.match(entry.detail, /Entries #6 to #9/);
  assert.deepEqual(actions().slice(0, 2), ["audit_gap_acknowledged", "audit_entries_missing"]);

  assertBroken(repoRoot, 6, /Missing: Entries #6 to #9/);
  assert.equal(verify(repoRoot).acknowledgedAt, Date.parse(entry.ts));
  assert.equal(new AuditStore(repoRoot).acknowledge(first.gaps), null); // once
  record(repoRoot, 3);
  assert.ok(verify(repoRoot).acknowledgedAt);

  // Another one, also when the page still shows the first.
  cut(9);
  assertBroken(repoRoot, 9, /Entries #6 to #9, .*\(acknowledged on .*\); Entries #9 to #10/);
  assert.equal(verify(repoRoot).acknowledgedAt, null);
  assert.equal(new AuditStore(repoRoot).acknowledge(first.gaps), null);
  assert.equal(verify(repoRoot).acknowledgedAt, null);
  // The entry that says so is as well guarded as the others.
  new AuditStore(repoRoot).acknowledge(verify(repoRoot).gaps);
  assert.ok(verify(repoRoot).acknowledgedAt);
  cut(9);
  assert.equal(verify(repoRoot).acknowledgedAt, null);
});

test("only missing entries can be acknowledged, and only on the desktop", async (t) => {
  const repoRoot = tempProject(t);
  const service = makeService(repoRoot);
  const { server, close } = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  t.after(close);
  const acknowledge = async (headers = {}) => {
    const { gaps = [{ to: 4, written: 0 }] } = service.listAuditEntries(repoRoot).chain;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/audit/acknowledge`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ repoRoot, gaps }) });
    return [response.status, (await response.json()).acknowledged];
  };
  record(repoRoot, 5);
  const good = read(repoRoot);
  fs.writeFileSync(logOf(repoRoot), good.replace("step 2", "step X"));
  assert.deepEqual(await acknowledge(), [200, false]);
  assertBroken(repoRoot, 2, /was changed/);
  fs.writeFileSync(logOf(repoRoot), `${good.split("\n").slice(0, 3).join("\n")}\n`);
  assert.deepEqual(await acknowledge({ "X-PocketAI-Relay-Device": "phone-1" }), [403, undefined]);
  assert.equal(service.listAuditEntries(repoRoot).chain.acknowledgedAt, null);
  assert.deepEqual(await acknowledge(), [200, true]);
  assert.ok(service.listAuditEntries(repoRoot).chain.acknowledgedAt);
  service.auditStore._noteUnwritten(1, new Error("full")); // another problem is as red as before
  assert.equal(service.listAuditEntries(repoRoot).chain.acknowledgedAt, null);
});

test("no alarm: renamed, cloned, a second PC, line ends, rotation, today's version for a day", (t) => {
  const root = tempFolder(t);
  const [here, renamed, clone] = ["here", "renamed", "clone"].map((name) => path.join(root, name));
  fs.mkdirSync(here);
  record(here, 5);
  // With the trail of an older version in it.
  fs.mkdirSync(clone);
  fs.cpSync(projectDataDir(here, "audit"), path.join(clone, ".cortex", "audit"), { recursive: true });
  fs.renameSync(here, renamed);
  assertFine(renamed);
  record(renamed);
  assertFine(renamed);

  // A clone says from when on it is known, and is watched from then on.
  assertFine(clone, /first saw this trail/);
  record(clone, 2);
  assertFine(clone, /with entries up to #4/);
  fs.writeFileSync(logOf(clone), `${read(clone).split("\n").slice(0, 5).join("\n")}\n`);
  assertBroken(clone, 5, /Entries #5 to #6/);

  // Another folder in the place of a known one.
  fs.rmSync(clone, { recursive: true });
  fs.mkdirSync(clone);
  assertFine(clone, /was replaced/);

  // Others add to it: a second PC through a shared folder, or an older Cortex.
  elsewhere(t, () => record(renamed, 3));
  assertFine(renamed);
  record(renamed);
  elsewhere(t, () => record(renamed, 30, { maxBytes: 1500 }));
  assertFine(renamed);
  record(renamed, 30, { maxBytes: 1500 });
  assertFine(renamed);
  assert.equal(new AuditStore(renamed).list({ limit: 1000 }).some((entry) => entry.action === "audit_entries_missing"), false);

  fs.writeFileSync(logOf(renamed), read(renamed).replaceAll("\n", "\r\n"));
  assertFine(renamed);
});

test("no alarm: Cortex closed between the entry and its note, or in the middle of a line", (t) => {
  const repoRoot = tempProject(t);
  record(repoRoot, 3);
  const memory = path.join(platform.getAppDataDir(), "known");
  const before = Object.fromEntries(fs.readdirSync(memory).map((name) => [name, fs.readFileSync(path.join(memory, name))]));
  record(repoRoot);
  for (const [name, data] of Object.entries(before)) fs.writeFileSync(path.join(memory, name), data);
  assertFine(repoRoot);

  const next = JSON.stringify({ ts: "2026-01-01", seq: 4, action: "run_command", command: "half" });
  fs.appendFileSync(logOf(repoRoot), next.slice(0, 40));
  assertFine(repoRoot, /last line was cut off/);
  record(repoRoot, 2);
  assertFine(repoRoot);
  const entries = new AuditStore(repoRoot).list().reverse();
  assert.deepEqual(entries.slice(4).map((entry) => entry.action), ["audit_line_cut", "run_command", "run_command"]);
});

test("entries that can't be written are counted, told, and said in the trail afterwards", async (t) => {
  const repoRoot = tempProject(t);
  const service = makeService(repoRoot, { work: async ({ onActivity }) => { onActivity?.({ type: "noop" }); return "done"; } });
  assert.equal(service.snapshot().auditProblem, "");
  const folder = path.dirname(logOf(repoRoot));
  fs.rmSync(folder, { recursive: true, force: true });
  fs.writeFileSync(folder, ""); // a file, as it can come with a clone
  assert.match(service.snapshot().auditProblem, /can't write this project's audit trail/);
  const events = await runTurn(service, {});
  assert.ok(events.some((event) => event.type === "status" && /would not be recorded|not recorded/.test(event.message)));
  assert.equal(service.recordAuditEntry({ action: "run_command", command: "a" }), null);
  service.recordAuditEntry({ action: "run_command", command: "b" });
  const { chain } = service.listAuditEntries(repoRoot);
  assert.equal(chain.ok, false);
  assert.match(chain.problem, /entries could not be written .*is a file, not a folder/);

  fs.unlinkSync(folder);
  service.recordAuditEntry({ action: "run_command", command: "c" });
  assert.equal(service.snapshot().auditProblem, "");
  const [last, notice] = service.listAuditEntries(repoRoot).entries;
  assert.equal(last.command, "c");
  assert.equal(notice.action, "audit_incomplete");
  assert.match(notice.detail, /entries could not be written since/);
  assert.equal(service.listAuditEntries(repoRoot).chain.ok, true);
});

test("a lock that is a folder, or that nobody lets go of, holds nothing up for long", (t) => {
  const repoRoot = tempProject(t);
  record(repoRoot);
  const lock = `${logOf(repoRoot)}.lock`;
  assertInside(lock);
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "x"), "x");
  let started = performance.now();
  assert.ok(record(repoRoot)[0]);
  assert.ok(performance.now() - started < 1000, "a folder in place of the lock");
  assert.equal(fs.readdirSync(path.dirname(lock)).filter((name) => name.includes(".aside-")).length, 1);

  // From another machine and dated in the future: its age says nothing.
  fs.writeFileSync(lock, JSON.stringify({ token: "x", host: "elsewhere", pid: 1 }));
  const later = new Date(Date.now() + 86_400_000);
  fs.utimesSync(lock, later, later);
  started = performance.now();
  assert.ok(record(repoRoot)[0]);
  assert.ok(performance.now() - started < 4000, "a lock from the future");
  assertFine(repoRoot);
});

test("no alarm: two chats at work, a revert and its undo, a delete and its Undo, and closing in the middle", async (t) => {
  const repoRoot = tempProject(t, { "a.txt": "1", "b.txt": "1" });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let endless = false;
  const work = async ({ onEvent, signal }) => {
    for (let n = 0; n < 60; n += 1) {
      const id = `t${n}`;
      const file = n % 2 ? "a.txt" : "b.txt";
      onEvent("tool_call", { id, kind: "tool", label: "Write", targets: [{ action: "write", path: file }] });
      fs.writeFileSync(path.join(repoRoot, file), String(Math.random()));
      onEvent("tool_result", { id, ok: true });
      if (n % 10 === 0) await wait(1);
    }
    while (endless && !signal?.aborted) await wait(5);
    return "done";
  };
  const service = makeService(repoRoot, { work });
  const [one, two] = (await Promise.all([runTurn(service), runTurn(service)])).map((events) => events.at(-1));
  assertFine(repoRoot);
  const [chatId, turnId] = [one.chatId, service.chatStore.loadChat(one.chatId).messages.at(-1).turnChanges.id];
  const { files } = service.getTurnDiff({ chatId, turnId, repoRoot });
  const paths = files.map((file) => file.path);
  try {
    service.revertTurn({ chatId, turnId, repoRoot, paths });
    service.undoRevertTurn({ chatId, turnId, repoRoot, paths });
  } catch { /* the other chat changed the same file: refused, which is an entry or none */ }
  assertFine(repoRoot);
  service.deleteChat(two.chatId, repoRoot, { keep: true });
  service.restoreChat(two.chatId, repoRoot);
  assertFine(repoRoot);
  endless = true;
  const running = runTurn(service);
  await wait(100);
  await service.stopAll();
  await running;
  assertFine(repoRoot);
  // The next start finds a run that was cut off.
  service.config.activeRuns = [{ chat_id: one.chatId, repo_root: repoRoot, model: "codex:gpt-5.4", started_at: "2026-01-01T00:00:00" }];
  const again = makeService(repoRoot, { config: service.config });
  const actions = auditTrail(again).map((entry) => entry.action);
  assert.equal(actions.at(-1), "run_cut_off");
  assert.equal(actions.includes("audit_entries_missing"), false);
  assert.ok(actions.filter((action) => action === "write").length >= 120, String(actions.length));
  assertFine(repoRoot);
});
