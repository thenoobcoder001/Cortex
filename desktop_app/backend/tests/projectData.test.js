"use strict";

// Cortex keeps nothing in a project: chats, plans and the audit trail are in
// its own folder, and what older versions left in the project is taken out.

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AuditStore } = require("../auditStore");
const { ProjectChatStore } = require("../chatStore");
const { claudeTurnSettings, tidyProject, writtenSettings } = require("../claudeSettings");
const { needsPerson } = require("../claudeGate");
const { deleteProjectData, projectDataDir } = require("../projectData");
const { folderNumber } = require("../projectMemory");
const { makeService } = require("./support/sandbox");

function tempProject(t, name = "project") {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-data-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const repoRoot = path.join(folder, name);
  fs.mkdirSync(repoRoot);
  return repoRoot;
}

function write(root, name, text) {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), text);
}

// A project as an older version left it: made here, then put back in it.
function olderProject(t) {
  const [made, repoRoot] = [tempProject(t), tempProject(t)];
  const chatId = new ProjectChatStore(made).createChat([{ role: "user", content: "hello" }], { model: "codex:gpt-5.4" });
  new AuditStore(made).record({ action: "run_command", command: "dir" });
  for (const part of ["chats", "audit"]) fs.cpSync(projectDataDir(made, part), path.join(repoRoot, ".cortex", part), { recursive: true });
  write(repoRoot, ".cortex/plans/p.md", "# Plan");
  return { repoRoot, chatId };
}

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });

function assertAllThere(repoRoot, chatId) {
  assert.equal(new ProjectChatStore(repoRoot).loadChat(chatId).messages[0].content, "hello");
  assert.deepEqual(new ProjectChatStore(repoRoot).listChats().map((chat) => chat.chatId), [chatId]);
  const trail = new AuditStore(repoRoot);
  assert.equal(trail.verify().ok, true);
  assert.equal(trail.list().length, 1);
}

test("opening a project and chatting in it leaves nothing in its folder", (t) => {
  const repoRoot = tempProject(t);
  const service = makeService(repoRoot);
  service.setRepoRoot(repoRoot);
  service.newChat();
  service.recordAuditEntry({ source: "user", action: "test" }, repoRoot);
  service.chatStore.savePlan("c1", "Plan", "do it", "steps");
  assert.deepEqual(fs.readdirSync(repoRoot), []);
  assert.deepEqual(fs.readdirSync(path.dirname(service.chatStore.storeDir)).sort(), ["audit", "chats", "plans"]);
});

test("what an older version kept in the project is moved out whole", (t) => {
  const { repoRoot, chatId } = olderProject(t);
  assertAllThere(repoRoot, chatId);
  assert.equal(fs.readFileSync(path.join(projectDataDir(repoRoot, "plans"), "p.md"), "utf8"), "# Plan");
  assert.deepEqual(fs.readdirSync(repoRoot), []);
});

test("something of the person's own in the old folder stays", (t) => {
  const { repoRoot, chatId } = olderProject(t);
  write(repoRoot, ".cortex/mine.txt", "mine");
  assertAllThere(repoRoot, chatId);
  assert.deepEqual(fs.readdirSync(path.join(repoRoot, ".cortex")), ["mine.txt"]);
});

test("what is committed to Git is copied, so Git shows no deleted files", (t) => {
  const { repoRoot, chatId } = olderProject(t);
  write(repoRoot, ".claude/settings.json", JSON.stringify(writtenSettings()));
  git(repoRoot, "init", "-q");
  git(repoRoot, "add", "-A", "-f");
  git(repoRoot, "commit", "-qm", "all");
  assertAllThere(repoRoot, chatId);
  assert.equal(tidyProject(repoRoot), "kept");
  assert.equal(git(repoRoot, "status", "--porcelain"), "");
});

test("a chat file another program holds open is not lost", (t) => {
  const { repoRoot, chatId } = olderProject(t);
  const held = fs.openSync(path.join(repoRoot, ".cortex", "chats", `${chatId}.json`), "r");
  try {
    assertAllThere(repoRoot, chatId);
  } finally {
    fs.closeSync(held);
  }
});

test("when nothing can be moved, the chats are used where they are", (t) => {
  const { repoRoot, chatId } = olderProject(t);
  const { renameSync } = fs;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (from.startsWith(path.join(repoRoot, ".cortex")) && !to.startsWith(repoRoot)) throw new Error("in use");
    return renameSync(from, to);
  });
  t.mock.method(fs, "cpSync", () => { throw new Error("no space left"); });
  t.mock.method(console, "warn", () => {});
  assertAllThere(repoRoot, chatId);
  assert.ok(new ProjectChatStore(repoRoot).storeDir.startsWith(repoRoot));
});

test("a test never takes anything out of a real project", (t) => {
  const { mayChange } = require("../projectData");
  assert.equal(mayChange(tempProject(t)), true);
  assert.equal(mayChange(path.join(__dirname, "..", "..")), false);
});

test("an old folder that is a link to another place is not followed", (t) => {
  const [repoRoot, { repoRoot: other }] = [tempProject(t), olderProject(t)];
  fs.symlinkSync(path.join(other, ".cortex"), path.join(repoRoot, ".cortex"), "junction");
  assert.deepEqual(new ProjectChatStore(repoRoot).listChats(), []);
  assert.deepEqual(fs.readdirSync(path.join(other, ".cortex")).sort(), ["audit", "chats", "plans"]);
});

test("a renamed project keeps its data; another folder in its place starts with none", (t) => {
  const repoRoot = tempProject(t);
  const chatId = new ProjectChatStore(repoRoot).createChat([{ role: "user", content: "hello" }], { model: "codex:gpt-5.4" });
  const moved = path.join(path.dirname(repoRoot), "renamed");
  fs.renameSync(repoRoot, moved);
  fs.mkdirSync(repoRoot);
  assert.deepEqual(new ProjectChatStore(repoRoot).listChats(), []);
  assert.deepEqual(new ProjectChatStore(moved).listChats().map((chat) => chat.chatId), [chatId]);
});

test("clearing a project keeps the audit trail and brings no old chats back", (t) => {
  const { repoRoot, chatId } = olderProject(t);
  assertAllThere(repoRoot, chatId);
  assert.equal(deleteProjectData(repoRoot), true);
  assert.equal(deleteProjectData(repoRoot), false);
  assert.deepEqual(new ProjectChatStore(repoRoot).listChats(), []);
  assert.equal(new AuditStore(repoRoot).list().length, 1);
});

test("files Cortex wrote for Claude are removed, a person's own are not", (t) => {
  const ignore = ["# Auto-generated by Cortex — edit freely, never overwritten", ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.keystore", "*.jks", "*secret*", "*password*", "*credential*", ".ssh/", ".aws/", ".gnupg/", "node_modules/", ".gradle/", "*.log", ""].join("\n");
  const repoRoot = tempProject(t);
  write(repoRoot, ".claudeignore", ignore);
  write(repoRoot, ".claude/settings.json", `${JSON.stringify(writtenSettings(), null, 2)}\n`);
  assert.equal(tidyProject(repoRoot), "removed");
  assert.deepEqual(fs.readdirSync(repoRoot), []);

  write(repoRoot, ".claudeignore", `${ignore}mine/\n`);
  write(repoRoot, ".claude/settings.json", JSON.stringify({ ...writtenSettings(), model: "opus" }));
  assert.equal(tidyProject(repoRoot), "kept");
  assert.deepEqual(fs.readdirSync(repoRoot).sort(), [".claude", ".claudeignore"]);
});

test("Claude may read this project's earlier chats, and nothing else there", (t) => {
  const [repoRoot, other] = [tempProject(t), tempProject(t)];
  const file = (root) => path.join(new ProjectChatStore(root).storeDir, "a.json");
  const asks = (tool, input, mode = "supervised") => needsPerson(tool, input, { mode, repoRoot, rules: () => [] });
  for (const mode of ["supervised", "auto-accept-edits", "read-only"]) {
    assert.equal(asks("Read", { file_path: file(repoRoot) }, mode), false, mode);
    assert.equal(asks("Read", { file_path: file(other) }, mode), true, mode);
    assert.equal(asks("Read", { file_path: path.join(projectDataDir(repoRoot, "audit"), "audit.jsonl") }, mode), true, mode);
    assert.equal(asks("Write", { file_path: file(repoRoot), content: "x" }, mode), true, mode);
  }
  const { allow, ask, deny } = claudeTurnSettings(repoRoot).permissions;
  assert.deepEqual(allow, [`Read(${process.platform === "win32" ? "" : "/"}${projectDataDir(repoRoot, "chats").replace(/\\/g, "/")}/**)`]);
  assert.ok(ask.includes("Bash(rm -rf *)") && deny.includes("Bash(rm -rf /)"));
});

test("a folder is not taken for a deleted one that had its number", () => {
  const folder = { dev: 1n, ino: 42n, birthtimeNs: 1000n };
  const later = { ...folder, birthtimeNs: 2000n };
  assert.notEqual(folderNumber(folder, false), folderNumber(later, false), "Linux gives numbers out again");
  assert.equal(folderNumber(folder, false), folderNumber({ ...folder, dev: 7n }, false), "the disk can get another number with a restart");
  assert.equal(folderNumber({ ...folder, birthtimeNs: 0n }, false), "1-42", "a disk that doesn't know when");
  assert.equal(folderNumber(folder, true), "1-42", "on Windows as in earlier versions, so chats are found");
  assert.equal(folderNumber({ dev: 1n, ino: 0n, birthtimeNs: 5n }, false), "");
});
