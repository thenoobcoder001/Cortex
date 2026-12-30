"use strict";

// A project's own git settings can make "git status" start a program. The
// repositories are real, but nothing here runs what their settings name.

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { needsPerson } = require("../claudeGate");
const { gitSettingsReason, parseConfig, parseIndex } = require("../gitPrograms");
const { gitWarning, onlyReads } = require("../readCommands");
const { tempFolder } = require("./support/sandbox");

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", "-c", "protocol.file.allow=always", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
const write = (folder, file, text) => {
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  fs.writeFileSync(path.join(folder, file), text);
};
const config = (repo, text) => fs.appendFileSync(path.join(repo, ".git", "config"), `\n${text}\n`);

function repository(top, name = "project") {
  const repo = path.join(top, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  write(repo, "a.txt", "one\n");
  write(repo, "src/b.txt", "two\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "first");
  return repo;
}

const nested = (repo) => {
  const inner = repository(repo, "sub");
  git(repo, "add", "sub");
  return inner;
};

// What each one names, and how. "" is a reason of its own.
const HOSTILE = {
  "file monitor": ["evil-monitor", (repo) => config(repo, "[core]\nfsmonitor = evil-monitor --x")],
  "in capitals, on one line, quoted": ["evil-monitor", (repo) => config(repo, "[CORE] FsMonitor = \"evil-\"monitor # a comment")],
  "over two lines": ["evil-monitor", (repo) => config(repo, "[core]\nfsmonitor = evil-\\\nmonitor")],
  "one line after a harmless one": ["evil-monitor", (repo) => config(repo, "[core]\nfsmonitor = evil-monitor\nfsmonitor = false")],
  "filter": ["evil-clean", (repo) => config(repo, "[filter \"x\"]\nclean = evil-clean")],
  "filter with a dot and = in its name": ["evil-clean", (repo) => config(repo, "[filter \"a=b.c\"]\nclean = evil-clean")],
  "filter named without quotes": ["evil-smudge", (repo) => config(repo, "[filter.x]\nsmudge = evil-smudge")],
  "filter process": ["evil-process", (repo) => config(repo, "[filter \"x\"]\nprocess = evil-process")],
  "a filter that only looks like git-lfs": ["git-lfs clean -- %f; evil", (repo) => config(repo, "[filter \"lfs\"]\nclean = \"git-lfs clean -- %f; evil\"")],
  "a program for git-lfs": ["evil-transfer", (repo) => config(repo, "[lfs \"customtransfer.x\"]\npath = evil-transfer")],
  "an included file": ["evil-clean", (repo) => { write(repo, "team.gitconfig", "[filter \"x\"]\nclean = evil-clean\n"); config(repo, "[include]\npath = ../team.gitconfig"); }],
  "a file included on a condition": ["evil-clean", (repo) => { write(repo, "team.gitconfig", "[filter \"x\"]\nclean = evil-clean\n"); config(repo, "[includeIf \"onbranch:other\"]\npath = ../team.gitconfig"); }],
  "external diff": ["evil-diff", (repo) => config(repo, "[diff]\nexternal = evil-diff")],
  "diff driver": ["evil-diff", (repo) => config(repo, "[diff \"x\"]\ncommand = evil-diff")],
  "textconv": ["evil-text", (repo) => config(repo, "[diff \"x\"]\ntextconv = evil-text")],
  "merge driver of a diff that merges": ["evil-merge", (repo) => config(repo, "[merge \"x\"]\ndriver = evil-merge\n[log]\ndiffMerges = remerge")],
  "pager": ["evil-pager", (repo) => config(repo, "[core]\npager = evil-pager")],
  "pager of one command": ["evil-pager", (repo) => config(repo, "[pager]\nstatus = evil-pager")],
  "ssh": ["evil-ssh", (repo) => config(repo, "[core]\nsshCommand = evil-ssh")],
  "ssh with a proxy": ["ssh -o ProxyCommand=evil", (repo) => config(repo, "[core]\nsshCommand = ssh -o ProxyCommand=evil")],
  "signature check": ["evil-gpg", (repo) => config(repo, "[gpg]\nprogram = evil-gpg")],
  "credentials": ["!evil-login", (repo) => config(repo, "[credential \"https://x.y\"]\nhelper = !evil-login")],
  "partial clone, upload-pack": ["evil-pack", (repo) => config(repo, "[remote \"o\"]\nurl = .\npromisor = true\nuploadpack = evil-pack")],
  "partial clone, ext": ["ext::evil", (repo) => config(repo, "[remote \"o\"]\nurl = ext::evil\npromisor = true")],
  "hook": ["post-index-change", (repo) => write(repo, ".git/hooks/post-index-change", "#!/bin/sh\nevil\n")],
  "hook in a folder of the project": ["post-index-change", (repo) => { write(repo, "tools/post-index-change", "#!/bin/sh\nevil\n"); config(repo, "[core]\nhooksPath = tools"); }],
  "hook in the settings": ["evil-hook", (repo) => config(repo, "[hook \"h\"]\nevent = post-index-change\ncommand = evil-hook")],
  "settings of one worktree": ["evil-monitor", (repo) => { config(repo, "[extensions]\nworktreeConfig = true"); write(repo, ".git/config.worktree", "[core]\nfsmonitor = evil-monitor\n"); }],
  "nested repository in the index": ["evil-clean", (repo) => config(nested(repo), "[filter \"x\"]\nclean = evil-clean")],
  "nested two deep": ["evil-clean", (repo) => { const inner = nested(repo); config(nested(inner), "[filter \"x\"]\nclean = evil-clean"); }],
  "another folder's files": ["", (repo) => config(repo, "[core]\nworktree = ../../..")],
  "another computer": ["", (repo) => config(repo, "[include]\npath = //192.0.2.1/share/config")],
  ...(process.platform === "win32" ? { "a name Windows reads as another": ["", (repo) => { write(repo, "team.gitconfig", "[filter \"x\"]\nclean = evil-clean\n"); config(repo, "[include]\npath = ../team.gitconfig."); }] } : {}),
  "settings that can't be read": ["", (repo) => config(repo, "[core\nfsmonitor = x")],
  "an index that can't be read": ["", (repo) => fs.writeFileSync(path.join(repo, ".git", "index"), "DIRC nonsense, and more of it")],
};

const COMMANDS = ["git status", "git diff", "git log -p", "git show", "git blame a.txt", "ls | head -1 && git status -sb", "cd src && git status", "cd none; git status"];

test("a git command that would start a program of the project asks, and says which", (t) => {
  const top = tempFolder(t);
  Object.entries(HOSTILE).forEach(([name, [program, setup]], index) => {
    const repoRoot = repository(path.join(top, String(index)));
    const where = { repoRoot };
    for (const command of COMMANDS) assert.equal(onlyReads("Bash", command, where), true, `${name}: ${command}, before`);
    setup(repoRoot);
    for (const command of COMMANDS) assert.equal(onlyReads("Bash", command, where), false, `${name}: ${command}`);
    const reason = gitWarning("git status", where);
    if (program) assert.ok(reason.startsWith("this project's git settings start a program: ") && reason.includes(program), `${name}: ${reason}`);
    else assert.match(reason, /^this project's git settings (?:can't be checked|lead outside the project): /, name);
    // Not a rule of the person's own either, and other commands are as before.
    for (const mode of ["supervised", "auto-accept-edits", "read-only"]) assert.equal(needsPerson("Bash", { command: "git status" }, { mode, repoRoot, rules: () => ["Bash(git status:*)", "Bash"] }), true, `${name}: ${mode}`);
    for (const command of ["ls", "cat a.txt", "git --version"]) assert.equal(onlyReads("Bash", command, where), true, `${name}: ${command}`);
  });
});

const ORDINARY = {
  "plain": () => {},
  "with settings of the usual kind": (repo) => config(repo, "[user]\nname = \"A \\\"B\\\" C\"\n[remote \"origin\"]\n\turl = git@host.x:a/b.git ; note\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch \"main\"]\nremote = origin\n[core]\nfsmonitor = true\npager\nsshCommand = ssh -i ~/.ssh/id_work -o IdentitiesOnly=yes\n[pager]\nlog = false\n[credential]\nhelper = store\n[merge \"ours\"]\ndriver = true\n[alias]\nst = !evil"),
  "git-lfs": (repo) => {
    write(repo, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n");
    write(repo, ".lfsconfig", "[lfs]\nurl = https://x.y/z\n");
    write(repo, ".git/hooks/pre-push", "#!/bin/sh\ngit lfs pre-push \"$@\"\n");
    config(repo, "[filter \"lfs\"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n[lfs]\n\trepositoryformatversion = 0\n[lfs \"https://x.y/z\"]\n\taccess = basic");
  },
  "git-lfs without downloads": (repo) => config(repo, "[filter \"lfs\"]\nsmudge = git-lfs smudge --skip -- %f\nprocess = git-lfs filter-process --skip"),
  "husky": (repo) => {
    for (const hook of ["pre-commit", "commit-msg", "post-checkout", "post-merge"]) write(repo, `.husky/_/${hook}`, "#!/bin/sh\nnpm test\n");
    config(repo, "[core]\n\thooksPath = .husky/_");
  },
  "a hook for another time": (repo) => config(repo, "[hook \"h\"]\nevent = pre-commit\ncommand = npm test"),
  "submodules": (repo) => {
    const other = repository(path.join(repo, "..", "other"));
    git(repo, "submodule", "add", "-q", other.replaceAll("\\", "/"), "libs/other");
    git(repo, "commit", "-qm", "with a submodule");
  },
  "a large index of every kind": (repo) => {
    for (let index = 0; index < 300; index += 1) write(repo, `many/${"x".repeat(index % 40)}${index}.txt`, "x");
    nested(repo);
    git(repo, "add", ".");
    git(repo, "update-index", "--index-version", "4");
    assert.deepEqual(parseIndex(fs.readFileSync(path.join(repo, ".git", "index")), 20).paths, ["sub"]);
    git(repo, "update-index", "--split-index");
  },
  "an include that isn't there": (repo) => config(repo, "[include]\npath = ../none.gitconfig"),
  "a folder that only looks like a repository": (repo) => { write(repo, "src/HEAD", "x\n"); write(repo, "src/config", "not [a config\n"); },
};

test("git reads without a question in ordinary projects", (t) => {
  const top = tempFolder(t);
  Object.entries(ORDINARY).forEach(([name, setup], index) => {
    const repoRoot = repository(path.join(top, String(index)));
    setup(repoRoot);
    git(repoRoot, "status"); // git itself agrees with the settings
    for (const command of COMMANDS) assert.equal(onlyReads("Bash", command, { repoRoot }), true, `${name}: ${command}: ${gitWarning(command, { repoRoot })}`);
  });
  const none = path.join(top, "none");
  fs.mkdirSync(path.join(none, "src"), { recursive: true });
  assert.equal(gitWarning("git status", { repoRoot: none }), "");
});

test("a submodule's settings count, wherever git keeps them", (t) => {
  const top = tempFolder(t);
  const repoRoot = repository(top);
  ORDINARY.submodules(repoRoot);
  fs.appendFileSync(path.join(repoRoot, ".git/modules/libs/other/config"), "[core]\nfsmonitor = evil-monitor\n");
  assert.match(gitWarning("git diff", { repoRoot }), /evil-monitor/);
});

test("a linked worktree has the settings of its repository", (t) => {
  const top = tempFolder(t);
  const main = repository(top, "main");
  const repoRoot = path.join(top, "linked");
  git(main, "worktree", "add", "-q", repoRoot);
  assert.equal(gitWarning("git status", { repoRoot }), "");
  config(main, "[core]\nfsmonitor = evil-monitor");
  assert.match(gitWarning("git status", { repoRoot }), /evil-monitor/);
});

test("a folder that is a repository itself counts, also below one that isn't", (t) => {
  const top = tempFolder(t);
  const repoRoot = repository(top);
  git(repoRoot, "init", "-q", "--bare", "docs/bare");
  assert.equal(onlyReads("Bash", "cd docs/bare && git log", { repoRoot }), true);
  fs.appendFileSync(path.join(repoRoot, "docs/bare/config"), "[core]\nfsmonitor = evil-bare\n");
  assert.match(gitWarning("cd docs/bare && git log", { repoRoot }), /evil-bare/);
  assert.match(gitWarning("git log", { repoRoot, cwd: path.join(repoRoot, "docs", "bare", "refs") }), /evil-bare/);
  assert.equal(gitWarning("git log", { repoRoot }), "");
  // Git goes on to the project's repository when HEAD makes no sense.
  fs.writeFileSync(path.join(repoRoot, "docs/bare/HEAD"), "x\n");
  fs.writeFileSync(path.join(repoRoot, "docs/bare/config"), "");
  config(repoRoot, "[core]\nfsmonitor = evil-top");
  assert.match(gitWarning("git log", { repoRoot, cwd: path.join(repoRoot, "docs", "bare") }), /evil-top/);
});

test("the settings are looked at when the command comes, not once", (t) => {
  const repoRoot = repository(tempFolder(t));
  const file = path.join(repoRoot, ".git", "config");
  const clean = fs.readFileSync(file, "utf8");
  for (const program of ["evil-1", "evil-2", ""]) {
    fs.writeFileSync(file, program ? `${clean}[core]\nfsmonitor = ${program}\n` : clean);
    fs.utimesSync(file, new Date(), new Date(1767000000000)); // a coarse clock shows one time for all
    assert.equal(gitWarning("git status", { repoRoot }), program && `this project's git settings start a program: ${program}`);
  }
  // Nor can one line change a file that is a setting and then use it.
  for (const command of ["cp a.txt team.gitconfig && git status", "touch b.txt; git diff"]) assert.equal(needsPerson("Bash", { command }, { mode: "auto-accept-edits", repoRoot, rules: () => [] }), true, command);
});

test("the person's own settings are theirs", (t) => {
  const top = tempFolder(t);
  const home = process.env.HOME;
  t.after(() => { if (home === undefined) delete process.env.HOME; else process.env.HOME = home; });
  process.env.HOME = path.join(top, "home");
  const repoRoot = repository(top);
  write(top, "home/.gitconfig", "[core]\npager = delta\nfsmonitor = my-monitor\nhooksPath = ~/hooks\n[diff]\nexternal = difft\n[filter \"lfs\"]\nclean = git-lfs clean -- %f\n");
  assert.equal(gitWarning("git status", { repoRoot }), "");
  // Except a folder for hooks that is one in the project.
  write(top, "home/.gitconfig", "[core]\nhooksPath = .githooks\n");
  assert.equal(gitWarning("git status", { repoRoot }), "");
  write(repoRoot, ".githooks/post-index-change", "#!/bin/sh\nevil\n");
  assert.match(gitWarning("git status", { repoRoot }), /post-index-change/);
});

test("a config file is read as git reads it", () => {
  const entries = (text) => parseConfig(Buffer.from(text)).map(({ section, sub, key, value }) => [section, sub, key, value]);
  assert.deepEqual(entries("\uFEFF# c\r\n[A \"B\\\"c.D\"] x=1;c\r\n  Y-z = \" a \" b  \r\n flag\r\n[a.B]\nx = \"p;q\" # r\ny = a\\tb\\\\\nz ="), [
    ["a", "B\"c.D", "x", "1"], ["a", "B\"c.D", "y-z", " a  b"], ["a", "B\"c.D", "flag", null], ["a", "b", "x", "p;q"], ["a", "b", "y", "a\tb\\"], ["a", "b", "z", ""],
  ]);
  for (const text of ["x = 1", "[a\nx=1", "[a]\nx = \"1", "[a]\nx = \\q", "[a]\n1x = 1", "[a]\nx y", "[a \"b\nc\"]\nx=1"]) assert.throws(() => entries(text), text);
  assert.throws(() => parseConfig(Buffer.from([0x5b, 0x61, 0x5d, 0x0a, 0x78, 0x3d, 0xff])));
});

test("a large project is checked quickly", (t) => {
  const repoRoot = repository(tempFolder(t));
  const index = path.join(repoRoot, ".git", "index");
  const count = 50000;
  const parts = [Buffer.from("DIRC\0\0\0\x02\0\0\0\0", "latin1")];
  parts[0].writeUInt32BE(count, 8);
  for (let at = 0; at < count; at += 1) {
    const name = `src/some/folder/file-${String(at).padStart(6, "0")}.js`;
    const entry = Buffer.alloc((62 + name.length + 8) & ~7);
    entry.writeUInt32BE(0o100644, 24);
    entry.writeUInt16BE(name.length, 60);
    entry.write(name, 62);
    parts.push(entry);
  }
  fs.writeFileSync(index, Buffer.concat([...parts, Buffer.alloc(20)]));
  const took = () => {
    const start = performance.now();
    assert.equal(gitSettingsReason([repoRoot], () => true), "");
    return performance.now() - start;
  };
  took();
  const best = Math.min(...Array.from({ length: 5 }, took));
  assert.ok(best < 20, `${best} ms`);
});
