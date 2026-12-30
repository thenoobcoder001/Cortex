"use strict";

// Looking at a project's changes must not start a program that the project
// itself names in its git config, attributes or hooks.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { ProjectChatStore } = require("../chatStore");
const { addFromPhone } = require("../phoneFolders");
const { gitWarning } = require("../readCommands");
const { gitChanges, handle } = require("../routes/file");
const { makeService, runTurn, tempProject } = require("./support/sandbox");

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const quoted = (text) => `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

function repository(t) {
  const root = tempProject(t, { "a.txt": "one\n" });
  git(root, "init", "-q");
  git(root, "add", ".");
  git(root, "commit", "-qm", "first");
  const mark = path.join(root, ".git", "ran").replaceAll("\\", "/");
  return {
    root,
    mark,
    program: quoted(`sh -c 'echo ran >> "${mark}"; cat'`),
    config: (text) => fs.appendFileSync(path.join(root, ".git", "config"), `\n${text}\n`),
    attributes: (text) => fs.writeFileSync(path.join(root, ".gitattributes"), `${text}\n`),
  };
}

// The answer of the route, as the phone gets it.
async function changesOf(root) {
  let answer = null;
  await handle({
    method: "GET", pathname: "/api/workspace/git-status", url: new URL(`http://x/?repoRoot=${encodeURIComponent(root)}`),
    service: { repoRoot: root }, isLocal: true, assertRepoRoot() {}, reply: (_status, body) => { answer = body; },
  });
  return answer;
}

const CASES = {
  "a file monitor": ({ config, program }) => config(`[core]\nfsmonitor = ${program}`),
  "a filter": ({ config, attributes, program }) => { config(`[filter "x"]\nclean = ${program}\nrequired = true`); attributes("* filter=x"); },
  "a filter with = in its name": ({ config, attributes, program }) => { config(`[filter "a=b.c"]\nclean = ${program}`); attributes("* filter=a=b.c"); },
  "a filter process": ({ config, attributes, program }) => { config(`[filter "x"]\nprocess = ${program}`); attributes("* filter=x"); },
  "a filter in an included file": ({ root, config, attributes, program }) => {
    fs.writeFileSync(path.join(root, ".git", "more"), `[filter "x"]\nclean = ${program}\n`);
    config("[include]\npath = more");
    attributes("* filter=x");
  },
  "an external diff": ({ config, program }) => config(`[diff]\nexternal = ${program}`),
  "a diff driver and textconv": ({ config, attributes, program }) => { config(`[diff "x"]\ncommand = ${program}\ntextconv = ${program}`); attributes("* diff=x"); },
  "a server to fetch a missing file from": ({ root, config, program }) => {
    const id = git(root, "rev-parse", "HEAD:a.txt").trim();
    fs.rmSync(path.join(root, ".git", "objects", id.slice(0, 2)), { recursive: true, force: true });
    config(`[core]\nrepositoryformatversion = 1\n[extensions]\npartialClone = o\n[remote "o"]\nurl = .\nuploadpack = ${program}\npromisor = true`);
  },
  "a filter and monitor of a submodule": ({ root, program }) => {
    const sub = path.join(root, "sub");
    fs.mkdirSync(sub);
    git(sub, "init", "-q");
    fs.writeFileSync(path.join(sub, "c.txt"), "1\n");
    git(sub, "add", ".");
    git(sub, "commit", "-qm", "sub");
    git(root, "add", "sub");
    fs.appendFileSync(path.join(sub, ".git", "config"), `\n[filter "x"]\nclean = ${program}\n[core]\nfsmonitor = ${program}\n`);
    fs.writeFileSync(path.join(sub, ".git", "info", "attributes"), "* filter=x\n");
    fs.writeFileSync(path.join(sub, "c.txt"), "2\n");
  },
};

for (const [what, prepare] of Object.entries(CASES)) {
  test(`${what} named by the project is not run`, async (t) => {
    const repo = repository(t);
    prepare(repo);
    fs.writeFileSync(path.join(repo.root, "a.txt"), "two\n");
    fs.rmSync(repo.mark, { force: true });
    const { changes, error } = await changesOf(repo.root);
    assert.equal(fs.existsSync(repo.mark), false);
    assert.equal(error, null);
    assert.match(changes.find((change) => change.path === "a.txt").diff, /\+two/);
  });
}

test("a hook is not run, and git writes nothing in the project", async (t) => {
  const { root, mark } = repository(t);
  fs.writeFileSync(path.join(root, "b.txt"), "b\n");
  git(root, "add", "b.txt");
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(root, "b.txt"), later, later); // the index would be refreshed
  fs.mkdirSync(path.join(root, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(root, ".git", "hooks", "post-index-change"), `#!/bin/sh\necho ran >> "${mark}"\n`, { mode: 0o755 });
  const index = fs.readFileSync(path.join(root, ".git", "index"));
  const { changes } = await gitChanges(root);
  assert.equal(changes[0].path, "b.txt");
  assert.equal(fs.existsSync(mark), false);
  assert.deepEqual(fs.readFileSync(path.join(root, ".git", "index")), index);
});

test("a filter the person has set up for all projects still works", async (t) => {
  const { root, config, attributes, program, mark } = repository(t);
  const global = path.join(root, ".git", "global");
  fs.writeFileSync(global, '[filter "mine"]\nclean = tr a-z A-Z\n');
  const before = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = global;
  t.after(() => { if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = before; });
  config(`[filter "mine"]\nclean = ${program}`);
  attributes("*.txt filter=mine");
  fs.writeFileSync(path.join(root, "a.txt"), "two\n");
  const { changes } = await gitChanges(root);
  assert.match(changes.find((change) => change.path === "a.txt").diff, /\+TWO/);
  assert.equal(fs.existsSync(mark), false);
});

test("git is started in one place only", () => {
  const backend = path.join(__dirname, "..");
  const found = fs.readdirSync(backend, { recursive: true })
    .filter((name) => name.endsWith(".js") && !/tests|\.test\.js$/.test(name))
    .filter((name) => /(?:exec|execFile|spawn|spawnSync|execFileSync|spawnCommand)\(\s*["'`]git\b|which\("git"\)/.test(fs.readFileSync(path.join(backend, name), "utf8")));
  assert.deepEqual(found, ["git.js"]);
});

// Cortex's own look is safe without asking; the same command of an agent, which
// Cortex can't make safe, asks.
for (const [what, prepare] of Object.entries(CASES)) {
  test(`${what}: an agent's git status asks`, (t) => {
    const repo = repository(t);
    assert.equal(gitWarning("git status", { repoRoot: repo.root }), "");
    prepare(repo);
    assert.match(gitWarning("git status", { repoRoot: repo.root }), /^this project's git settings start a program: /);
  });
}

test("the card says why, in a project a phone added and in a chat that came with one", async (t) => {
  const service = makeService(tempProject(t));
  service.defaultPermissionMode = "full-access";
  const asked = [];
  service.codexProvider.work = async ({ askApproval, repoRoot }) => {
    const answer = askApproval({ kind: "command", toolName: "Bash", command: "git status", cwd: repoRoot });
    const [card] = service.approvalRegistry.pending();
    asked.push(card.risk);
    service.approvalRegistry.respond(card.id, { decision: "decline" });
    asked.push((await answer).message);
    return "done";
  };
  const [added, cloned] = [repository(t), repository(t)];
  for (const { config } of [added, cloned]) config("[core]\nfsmonitor = evil-monitor");
  addFromPhone(service, added.root, "relay:phone-1");
  const store = new ProjectChatStore(cloned.root);
  store.ensureDir();
  fs.writeFileSync(store.chatFile("a"), JSON.stringify({ chat_id: "a", model: "codex:gpt-5.4", messages: [], permission_mode: "full-access" }));
  await runTurn(service, { repoRoot: added.root, permissionMode: null });
  await runTurn(service, { repoRoot: cloned.root, chatId: "a", permissionMode: null });
  assert.equal(asked.length, 4);
  for (const text of asked) assert.match(text, /[Tt]his project's git settings start a program: evil-monitor/);
});
