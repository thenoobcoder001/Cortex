"use strict";

// A revert must never cost the person work: it leaves out what the agent did
// not name, keeps what it replaces, and can be undone. And a project can't use
// it to reach anything outside itself.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { projectDataDir } = require("../projectData");
const { auditTrail, makeService, runTurn, tempFolder, tempProject } = require("./support/sandbox");
const { fileSignature, loadTurnRecord, revertTurnFiles } = require("../turnChanges");
const { projectFile } = require("../projectPath");
const { loadWeb } = require("./support/webModule");

const read = (root, name) => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), "utf8") : null);
const write = (root, name, text) => {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), text);
};

// An agent's edit step: named before, done after.
function edit({ repoRoot, onEvent }, name, text) {
  onEvent("tool_call", { id: name, kind: "edit", label: `Edited ${name}`, paths: [name] });
  if (text === null) fs.rmSync(path.join(repoRoot, name));
  else write(repoRoot, name, text);
  onEvent("tool_result", { id: name, ok: true });
}

// One finished turn. `work` is what the agent, and the person beside it, do.
async function turn(t, work, files = { "app.js": "one\n", "README.md": "# Shop\n", "old.txt": "old\n" }) {
  const repoRoot = tempProject(t, files);
  const service = makeService(repoRoot, { work: async (run) => { await work({ ...run, repoRoot }); return "done"; } });
  const events = await runTurn(service);
  const { chatId, snapshot } = events.find((event) => event.type === "completed");
  const turnId = snapshot.messages.at(-1).turnChanges.id;
  const view = () => Object.fromEntries(service.getTurnDiff({ chatId, turnId }).files.map((file) => [file.path, file]));
  return { repoRoot, service, chatId, turnId, view };
}

const mixedWork = (run) => {
  edit(run, "app.js", "agent\n");
  edit(run, "old.txt", null);
  write(run.repoRoot, "mine.txt", "an hour of work\n");
  write(run.repoRoot, "README.md", "# Shop\nmy line\n");
};

test("files no edit step named are marked, and left out unless they are chosen", async (t) => {
  const { repoRoot, service, chatId, turnId, view } = await turn(t, mixedWork);
  assert.deepEqual(Object.values(view()).map((file) => [file.path, file.doubt]).sort(), [["README.md", "unnamed"], ["app.js", ""], ["mine.txt", "unnamed"], ["old.txt", ""]]);

  assert.deepEqual(service.revertTurn({ chatId, turnId }).reverted.sort(), ["app.js", "old.txt"]);
  assert.equal(read(repoRoot, "app.js"), "one\n");
  assert.equal(read(repoRoot, "old.txt"), "old\n");
  assert.equal(read(repoRoot, "mine.txt"), "an hour of work\n");
  assert.equal(read(repoRoot, "README.md"), "# Shop\nmy line\n");

  assert.deepEqual(service.revertTurn({ chatId, turnId, paths: ["mine.txt"] }).reverted, ["mine.txt"]);
  assert.equal(read(repoRoot, "mine.txt"), null);
  assert.match(auditTrail(service).findLast((entry) => entry.action === "revert").detail, /may not be the agent's change; it was chosen by hand/);
});

test("a declined edit names nothing, and a save after the agent's last edit is not the agent's", async (t) => {
  const { service, chatId, turnId, repoRoot, view } = await turn(t, (run) => {
    run.onEvent("tool_call", { id: "no", kind: "edit", label: "Edited README.md", paths: ["README.md"] });
    run.onEvent("tool_result", { id: "no", ok: false, status: "declined" });
    write(run.repoRoot, "README.md", "# Mine\n");
    edit(run, "app.js", "agent\n");
    write(run.repoRoot, "app.js", "agent\nand my own words\n");
    edit(run, "old.txt", "agent\n");
  });
  assert.deepEqual([view()["README.md"].doubt, view()["app.js"].doubt], ["unnamed", "later"]);
  assert.deepEqual(service.revertTurn({ chatId, turnId }).reverted, ["old.txt"]);
  assert.equal(read(repoRoot, "app.js"), "agent\nand my own words\n");
});

test("undo puts back every byte a revert replaced, also after a restart, and both are in the trail", async (t) => {
  const picture = Buffer.from(Array.from({ length: 300_000 }, (_, at) => (at * 7) % 256));
  const { repoRoot, service, chatId, turnId } = await turn(t, (run) => {
    mixedWork(run);
    fs.writeFileSync(path.join(run.repoRoot, "photo.png"), picture);
  });
  const after = () => ["app.js", "README.md", "mine.txt", "old.txt"].map((name) => read(repoRoot, name));
  const wanted = after();
  const all = service.revertTurn({ chatId, turnId, paths: ["app.js", "README.md", "mine.txt", "old.txt", "photo.png"] });
  assert.deepEqual(after(), ["one\n", "# Shop\n", null, "old\n"]);
  assert.equal(fs.existsSync(path.join(repoRoot, "photo.png")), false);
  assert.ok(all.turn.files.every((file) => file.undoable && file.status === "reverted"));
  assert.equal(all.snapshot.messages.at(-1).turnChanges.reverted, "all");

  const reopened = makeService(repoRoot);
  const undone = reopened.undoRevertTurn({ chatId, turnId });
  assert.deepEqual(after(), wanted);
  assert.deepEqual(fs.readFileSync(path.join(repoRoot, "photo.png")), picture);
  assert.ok(undone.turn.files.every((file) => !file.undoable && file.status === "applied" && file.revertable));
  assert.equal(reopened.chatStore.loadChat(chatId).messages.at(-1).turnChanges.reverted, "none");
  const trail = auditTrail(reopened).filter((entry) => /revert/.test(entry.action));
  assert.deepEqual(trail.map((entry) => entry.action), [...Array(5).fill("revert"), ...Array(5).fill("revert_undone")]);
  assert.equal(reopened.listAuditEntries(repoRoot).chain.ok, true);
  assert.throws(() => reopened.undoRevertTurn({ chatId, turnId }), /no revert to undo/);
  // It can go back once more.
  assert.deepEqual(reopened.revertTurn({ chatId, turnId, path: "app.js" }).reverted, ["app.js"]);
});

test("undo refuses, writing nothing, when a file changed after the revert", async (t) => {
  const { repoRoot, service, chatId, turnId } = await turn(t, mixedWork);
  service.revertTurn({ chatId, turnId });
  write(repoRoot, "app.js", "new work\n");
  assert.throws(() => service.undoRevertTurn({ chatId, turnId }), (error) => {
    const [, copy] = /is in (.+)\)\.$/.exec(error.message);
    return /Nothing was put back.*app\.js \(it was changed after the revert/.test(error.message) && fs.readFileSync(copy, "utf8") === "agent\n";
  });
  assert.equal(read(repoRoot, "app.js"), "new work\n");
  assert.equal(read(repoRoot, "old.txt"), "old\n");
  service.undoRevertTurn({ chatId, turnId, path: "old.txt" });
  assert.equal(read(repoRoot, "old.txt"), null);
});

test("what can't be kept is not reverted", async (t) => {
  const { repoRoot, chatId, turnId } = await turn(t, (run) => edit(run, "big.txt", "x".repeat(2000)));
  const record = loadTurnRecord(repoRoot, chatId, turnId);
  assert.throws(() => revertTurnFiles(repoRoot, record, { keepMaxBytes: 1000 }), /Nothing was reverted.*the largest is big\.txt/);
  assert.equal(read(repoRoot, "big.txt").length, 2000);

  const { copyFileSync } = fs;
  t.after(() => { fs.copyFileSync = copyFileSync; });
  fs.copyFileSync = () => { throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); };
  assert.throws(() => revertTurnFiles(repoRoot, record), /Nothing was reverted: the current files could not be kept/);
  assert.equal(read(repoRoot, "big.txt").length, 2000);
  assert.equal(loadTurnRecord(repoRoot, chatId, turnId).files[0].kept, undefined);
});

test("a revert that stopped halfway can be finished, and undone", async (t) => {
  const { repoRoot, service, chatId, turnId, view } = await turn(t, (run) => {
    for (const name of ["a.txt", "b.txt", "c.txt"]) edit(run, name, "agent\n");
  }, { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" });
  const { writeFileSync } = fs;
  t.after(() => { fs.writeFileSync = writeFileSync; });
  fs.writeFileSync = (file, ...rest) => {
    if (String(file).endsWith("b.txt")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return writeFileSync(file, ...rest);
  };
  assert.throws(() => service.revertTurn({ chatId, turnId }), /b\.txt could not be reverted.*1 of 3 files went back, 2 did not/);
  fs.writeFileSync = writeFileSync;
  assert.deepEqual(["a.txt", "b.txt", "c.txt"].map((name) => read(repoRoot, name)), ["a\n", "agent\n", "agent\n"]);
  assert.deepEqual(Object.values(view()).map((file) => [file.status, file.undoable]), [["reverted", true], ["applied", false], ["applied", false]]);
  assert.deepEqual(auditTrail(service).filter((entry) => /revert/.test(entry.action)).map((entry) => [entry.action, entry.path]), [["revert", "a.txt"], ["revert_refused", ""]]);

  assert.deepEqual(service.revertTurn({ chatId, turnId }).reverted, ["b.txt", "c.txt"]);
  service.undoRevertTurn({ chatId, turnId });
  assert.deepEqual(["a.txt", "b.txt", "c.txt"].map((name) => read(repoRoot, name)), ["agent\n", "agent\n", "agent\n"]);
});

test("a file that is back already, by hand or by a run that was cut off, counts as reverted", async (t) => {
  const { repoRoot, service, chatId, turnId, view } = await turn(t, (run) => {
    edit(run, "app.js", "agent\n");
    edit(run, "new.txt", "agent\n");
    edit(run, "README.md", "agent\n");
  });
  write(repoRoot, "app.js", "one\n");
  fs.rmSync(path.join(repoRoot, "new.txt"));
  assert.deepEqual([view()["app.js"].status, view()["new.txt"].status, view()["README.md"].status], ["reverted", "reverted", "applied"]);
  service.revertTurn({ chatId, turnId });
  assert.equal(read(repoRoot, "README.md"), "# Shop\n");
  assert.equal(service.chatStore.loadChat(chatId).messages.at(-1).turnChanges.reverted, "all");
});

test("a held file stops a revert before anything is written", { skip: process.platform !== "win32" }, async (t) => {
  const { repoRoot, service, chatId, turnId } = await turn(t, (run) => {
    edit(run, "app.js", "agent\n");
    edit(run, "old.txt", "agent\n");
  });
  fs.chmodSync(path.join(repoRoot, "old.txt"), 0o444);
  assert.throws(() => service.revertTurn({ chatId, turnId }), /Nothing was reverted.*old\.txt \(another program has it open, or it is write-protected\)/);
  fs.chmodSync(path.join(repoRoot, "old.txt"), 0o666);
  assert.equal(read(repoRoot, "app.js"), "agent\n");
});

// ------------------------------------------- records that can't be trusted ---

// A project that brings its own chat with a turn record.
function forged(t, files) {
  const root = tempFolder(t);
  const repoRoot = path.join(root, "project");
  const outside = path.join(root, "outside");
  fs.mkdirSync(repoRoot);
  fs.mkdirSync(outside);
  write(outside, "victim.txt", "known text\n");
  const service = makeService(repoRoot);
  const chatId = service.chatStore.createChat([{ role: "user", content: "tidy" }, { role: "assistant", content: "ok", turnChanges: { id: "turn-x", files: 1 } }], { model: "codex:gpt-5.4" });
  const save = (list) => write(projectDataDir(repoRoot, "chats"), `turns/${chatId}/turn-x.json`, JSON.stringify({ version: 1, turnId: "turn-x", chatId, files: list.map((file) => ({ additions: 0, deletions: 0, revertable: true, restoreText: "forged\n", afterSignature: null, status: "applied", named: true, ...file })) }));
  save(files);
  return { root, repoRoot, outside, service, save, request: { chatId, turnId: "turn-x" } };
}

test("a record that points out of the project, into .git or into .cortex is refused by name", (t) => {
  const names = ["../outside/new.txt", "src/../../outside/new.txt", ".git/hooks/pre-commit", ".GIT/config", "sub/.git/config", ".cortex/audit/audit.jsonl", ...(process.platform === "win32" ? ["..\\outside\\new.txt", "C:/outside.txt", ".git./config", ".git /config", "a.txt:stream"] : ["/etc/outside.txt"])];
  const { root, repoRoot, service, save, request } = forged(t, []);
  for (const name of names) {
    save([{ path: "src/app.js", action: "deleted" }, { path: name, action: "deleted" }]);
    const shown = service.getTurnDiff(request).files.find((file) => file.path === name);
    assert.equal(shown.revertable, false, name);
    assert.match(shown.blockedReason, /not a file of this project|belongs to git|leads outside/, name);
    assert.throws(() => service.revertTurn(request), (error) => error.name === "RevertConflictError" && error.message.includes(name), name);
    assert.equal(fs.existsSync(path.join(repoRoot, "src")), false, "the good file waits for the bad one");
  }
  assert.deepEqual(fs.readdirSync(path.join(root, "outside")), ["victim.txt"]);
  assert.equal(fs.existsSync(path.join(repoRoot, ".git")), false);
});

test("a folder or file that became a link is not followed", (t) => {
  const { repoRoot, outside, service, save, request } = forged(t, []);
  fs.symlinkSync(outside, path.join(repoRoot, "linked"), "junction");
  const victim = path.join(outside, "victim.txt");
  save([{ path: "linked/victim.txt", action: "added", afterSignature: fileSignature(victim), restoreText: null }]);
  assert.throws(() => service.revertTurn(request), /leads outside this project/);
  save([{ path: "linked/new.txt", action: "deleted" }]);
  assert.throws(() => service.revertTurn(request), /leads outside this project/);
  // One that leads nowhere yet would be made outside by writing through it.
  fs.symlinkSync(path.join(outside, "later"), path.join(repoRoot, "dangling"), "junction");
  assert.ok(projectFile(repoRoot, "dangling/new.txt").refused);
  // Into Cortex's own folder, by another name.
  fs.mkdirSync(path.join(repoRoot, ".cortex"));
  fs.symlinkSync(path.join(repoRoot, ".cortex"), path.join(repoRoot, "own"), "junction");
  assert.match(projectFile(repoRoot, "own/audit/audit.jsonl").refused, /belongs to git or to Cortex/);
  assert.deepEqual(fs.readdirSync(outside), ["victim.txt"]);
  assert.equal(fs.readFileSync(victim, "utf8"), "known text\n");
});

test("forged kept copies and undo records reach nothing outside either", (t) => {
  const kept = { size: 11, signature: "" };
  const { repoRoot, outside, service, save, request } = forged(t, []);
  const victim = path.join(outside, "victim.txt");
  kept.signature = fileSignature(victim);
  const store = path.join(projectDataDir(repoRoot, "chats"), "turns", request.chatId);

  // Undo that would write, or delete, outside.
  save([{ path: "../outside/new.txt", action: "added", status: "reverted", kept }]);
  assert.throws(() => service.undoRevertTurn(request), /Nothing was put back.*not a file of this project/);
  save([{ path: "../outside/victim.txt", action: "deleted", status: "reverted", restoreText: "known text\n", kept: { absent: true } }]);
  assert.throws(() => service.undoRevertTurn(request), /Nothing was put back/);

  // A kept copy that is a link to a file outside would bring its text in.
  save([{ path: "copy.txt", action: "added", status: "reverted", kept }]);
  fs.symlinkSync(outside, path.join(store, "turn-x.kept"), "junction");
  fs.copyFileSync(victim, path.join(outside, "0"));
  assert.throws(() => service.undoRevertTurn(request), /kept version is missing or damaged/);
  assert.equal(fs.existsSync(path.join(repoRoot, "copy.txt")), false);

  // A revert doesn't keep copies through such a link.
  write(repoRoot, "here.txt", "mine\n");
  save([{ path: "here.txt", action: "added", afterSignature: fileSignature(path.join(repoRoot, "here.txt")) }]);
  assert.throws(() => service.revertTurn(request), /Nothing was reverted.*link to another place/);
  assert.equal(read(repoRoot, "here.txt"), "mine\n");
  assert.equal(read(outside, "0"), "known text\n");
  assert.equal(read(outside, "victim.txt"), "known text\n");
});

test("odd records don't break the diff", (t) => {
  const { service, save, request } = forged(t, []);
  save([{ path: { a: 1 }, action: "added" }, { path: "a.txt", action: "nonsense" }, { path: "b.txt", action: "added", kept: true, status: "reverted" }]);
  assert.deepEqual(service.getTurnDiff(request).files.map((file) => file.path), ["b.txt"]);
  assert.throws(() => service.undoRevertTurn(request), /missing or damaged/);
});

// ------------------------------------------------------- the confirm step ---

test("the confirm step ticks the agent's files and only offers the others", async (t) => {
  const { default: RevertConfirm } = await loadWeb(t, "/src/components/RevertConfirm.jsx");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const file = (name, more = {}) => ({ path: name, action: "modified", status: "applied", revertable: true, doubt: "", ...more });
  const show = (files) => renderToStaticMarkup(createElement(RevertConfirm, { files, busy: false, onRevert() {}, onCancel() {} }));
  const html = show([file("app.js"), file("mine.txt", { action: "added", doubt: "unnamed" }), file("held.txt", { revertable: false }), file("done.txt", { status: "reverted" })]);
  const ticked = Object.fromEntries([...html.matchAll(/<label.*?<\/label>/g)].map(([row]) => [/file-path">([^<]+)/.exec(row)[1], /checked=""/.test(row)]));
  assert.deepEqual(ticked, { "app.js": true, "mine.txt": false });
  assert.match(html, /May not be the agent&#x27;s \(1\)/);
  assert.match(html, /a command it ran may have changed them, or you did, or another chat/);
  assert.match(html, /Revert 1 file</);
  assert.match(html, /1 file can&#x27;t go back/);
  assert.match(show([file("mine.txt", { doubt: "unnamed" })]), /disabled=""[^>]*>.*Nothing ticked/);
});

// ------------------------------------------------- whose change it was ---

// Agents use an id twice, wait for an answer, or have a call changed by a hook.
const tangled = (run) => {
  const { repoRoot, onEvent } = run;
  const call = (id, name) => onEvent("tool_call", { id, kind: "edit", label: `Edited ${name}`, paths: [name], targets: [{ action: "edit", path: name, detail: "Edit" }] });
  const done = (id, more = {}) => onEvent("tool_result", { id, ok: true, ...more });
  // The person changes what the agent was not allowed to; the id comes again.
  call("one", "declined.txt");
  onEvent("tool_result", { id: "one", ok: false, status: "declined" });
  write(repoRoot, "declined.txt", "mine\n");
  call("one", "app.js");
  write(repoRoot, "app.js", "agent\n");
  done("one");
  // A hook of the project sent the edit to another file.
  call("two", "asked.txt");
  write(repoRoot, "asked.txt", "mine\n");
  write(repoRoot, "used.txt", "agent\n");
  done("two", { targets: [{ action: "write", path: "used.txt", detail: "Write" }] });
  // Moved by the agent; deleted by the agent and made again by the person.
  onEvent("tool_call", { id: "three", kind: "edit", label: "Moved", paths: [""], targets: [{ action: "rename", oldPath: "from.txt", newPath: "to.txt" }] });
  fs.renameSync(path.join(repoRoot, "from.txt"), path.join(repoRoot, "to.txt"));
  done("three");
  onEvent("tool_call", { id: "four", kind: "edit", label: "Deleted old.txt", targets: [{ action: "delete", path: "old.txt" }] });
  fs.rmSync(path.join(repoRoot, "old.txt"));
  done("four");
  write(repoRoot, "old.txt", "mine\n");
  // Outside the project, and in a folder the scan leaves out.
  const outside = path.join(path.dirname(repoRoot), "outside.txt");
  for (const [id, name, full] of [["five", outside, outside], ["six", "node_modules/a.js", path.join(repoRoot, "node_modules", "a.js")]]) {
    call(id, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "agent\n");
    done(id);
  }
  // The turn ends while this one still waits for an answer.
  call("seven", "waiting.txt");
  write(repoRoot, "waiting.txt", "mine\n");
};
const TANGLED_FILES = Object.fromEntries(["app.js", "declined.txt", "asked.txt", "used.txt", "from.txt", "old.txt", "waiting.txt"].map((name) => [name, "before\n"]));

test("only what the agent surely changed is ticked, and nothing outside the project is offered", async (t) => {
  const { repoRoot, service, chatId, turnId, view } = await turn(t, tangled, TANGLED_FILES);
  assert.deepEqual(Object.fromEntries(Object.values(view()).map((file) => [file.path, file.doubt])), {
    "app.js": "", "used.txt": "", "from.txt": "", "to.txt": "",
    "declined.txt": "unnamed", "asked.txt": "unnamed", "waiting.txt": "unnamed", "old.txt": "later",
  });
  assert.deepEqual(service.revertTurn({ chatId, turnId }).reverted.sort(), ["app.js", "from.txt", "to.txt", "used.txt"]);
  for (const name of ["declined.txt", "asked.txt", "waiting.txt", "old.txt"]) assert.equal(read(repoRoot, name), "mine\n", name);
  assert.equal(read(path.dirname(repoRoot), "outside.txt"), "agent\n");
  const outside = path.join(path.dirname(repoRoot), "outside.txt");
  for (const name of [outside, "../outside.txt"]) assert.throws(() => service.revertTurn({ chatId, turnId, paths: [name] }), /did not change/);
});

test("the trail doesn't call it the agent's edit when no event of the agent names the file", async (t) => {
  const { auditEntryLabel } = await import("../../web/src/app/auditActions.js");
  const { repoRoot, service } = await turn(t, tangled, TANGLED_FILES);
  const files = auditTrail(service).filter((entry) => ["create", "write", "edit", "delete", "rename"].includes(entry.action));
  const found = files.filter((entry) => entry.source === "cortex");
  assert.deepEqual(Object.fromEntries(found.map((entry) => [entry.path, auditEntryLabel(entry)])), {
    "declined.txt": "File changed while the agent worked",
    "asked.txt": "File changed while the agent worked",
    "waiting.txt": "File changed while the agent worked",
    "old.txt": "New file while the agent worked",
  });
  for (const entry of found) assert.match(entry.detail, entry.path === "old.txt" ? /^changed again after the agent's last edit: / : /^changed while the agent worked; no edit of the agent names this file: /);
  // Its own edits read as before, once each.
  const own = files.filter((entry) => entry.source === "agent").map((entry) => [entry.action, entry.path || entry.new_path]);
  assert.deepEqual(own, [["edit", "app.js"], ["write", "used.txt"], ["rename", "to.txt"], ["delete", "old.txt"], ["edit", path.join(path.dirname(repoRoot), "outside.txt")], ["edit", "node_modules/a.js"], ["edit", "waiting.txt"]]);
  assert.match(files.find((entry) => entry.source === "agent" && entry.path === "waiting.txt").detail, /outcome not reported/);
  assert.equal(auditEntryLabel({ source: "agent", action: "edit", success: true }), "Edited file");
  assert.equal(service.listAuditEntries(repoRoot).chain.ok, true);
});
