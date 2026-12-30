"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { needsPerson } = require("../claudeGate");
const { onlyReads } = require("../readCommands");

const windows = process.platform === "win32";
// The full name: "~" in a short one (RUNNER~1) always asks.
const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cortex-read-")));
const repoRoot = path.join(top, "project");
fs.mkdirSync(path.join(repoRoot, "src", "lib"), { recursive: true });
fs.mkdirSync(path.join(top, "other"));
for (const file of ["a.txt", "b.txt", "src/a.js", "src/lib/c.js"]) fs.writeFileSync(path.join(repoRoot, file), "x\n");
fs.writeFileSync(path.join(top, "other", "secret.txt"), "secret\n");
const reads = (command, { tool = "Bash", ...where } = {}) => onlyReads(tool, command, { repoRoot, ...where });
const here = repoRoot.replace(/\\/g, "/");

const MAY_RUN = [
  "ls", "ls -la src", "ls -1 *.txt", "ls src/*/", "ls 2>/dev/null", "cat a.txt | grep -n 'x;y' | head -5", "cat a.txt src/a.js", "cat ./src/../a.txt", `cat ${here}/a.txt`, "cat a.txt 2>&1 | wc -l", "cat *.txt", "cat .env*",
  "head -5 a.txt", "head -n 5 -- a.txt", "tail -n +5 a.txt", "tail -f a.txt", "wc -l src/*.js", "nl -ba a.txt", "stat -c '%n %s' a.txt", "du -sh src", "du -d 1", "df -h", "pwd", "which node", "realpath src",
  "grep -rn foo src", "grep -rn /api/x src", "grep -E '^/usr/(a|b)' a.txt", "grep -A 5 foo a.txt", "grep -rn --include='*.js' foo .", "grep -rn --include=*.js foo src", "grep -rnie foo src", "grep -e foo -e bar a.txt", "grep -m1 -c foo a.txt b.txt", "grep -- -x a.txt", "egrep 'a|b' a.txt",
  "rg foo", "rg -n 'a b' src", "rg /api/x src", "rg --files", "rg --files src | head", "rg -t js -g '*.js' foo src", "rg -l --hidden foo",
  "find . -name \"*.js\"", "find . -path /x", "find -name a.txt", "find -H src -type f", "find src . -maxdepth 2 -not -path './node_modules/*' -print", "find . '(' -name a -o -name b ')' -mtime -1", "find . -newer a.txt",
  "git status", "git status -sb", "git log --oneline -5 && git diff --stat", "git log -- src", "git log -n 5 --format='%h %s'", "git log --graph --all --decorate --oneline", "git diff main..dev -- src/a.js", "git diff --cached --name-only", "git show HEAD:src/a.js", "git show --stat HEAD", "git blame -L 1,5 a.txt",
  "git diff HEAD~1", "git diff HEAD~3..HEAD", "git diff HEAD~2 HEAD~1 -- src", "git log main~2", "git log -3 HEAD^", "git show HEAD^^", "git show HEAD~~", "git show HEAD^2~1", "git diff HEAD@{1}", "git log HEAD@{2.days.ago}..HEAD", "git diff main@{u}...HEAD", "git show HEAD^{commit}", "git show abc123~1", "git show HEAD~1:src/a.js", "git diff HEAD~1 | head -5", "cat a.txt~", "git branch -a", "git remote -v", "git ls-files src", "git rev-parse --show-toplevel", "git rev-parse --abbrev-ref HEAD",
  "sort -rn a.txt | uniq -c", "sort -k 2 a.txt", "sort -t/ -k2,2 a.txt", "cut -d/ -f1 a.txt", "cut -d ':' -f 1,2 a.txt", "cut -d / -f 1 a.txt", "tr / _", "diff a.txt b.txt", "diff -u src src/lib", "cmp a.txt b.txt",
  "sed -n '1,40p' a.txt", "sed -n '5,$p' a.txt", "tree -L 2 src", "tree -I 'node_modules|dist'", "echo /etc", "echo \"done\"", "printf '%s\\n' /etc", "basename /x/y", "date +%Y-%m-%d", "uname -a", "node --version", "npm -v", "cd src && ls", "cd src && cat lib/c.js",
];
// More than reading, or not clear.
const MAY_CHANGE = [
  "", "node -e 1", "node --version x", "node --eval 1", "npm test", "cat a > b", "echo x >> b", "echo $(rm x)", "echo `rm x`", "echo \"$(rm x)\"", "echo \"${x}\"", "ls; rm x", "ls && rm x", "ls || rm x", "ls | xargs rm", "ls & rm x", "ls\nrm x",
  "ls \\\"; rm -rf x; \\\"", "echo \"a\\\" ; rm x ; \\\"b\"", "echo 'a' 'b", "X=1 ls", "env rm x", "env", "find . -delete", "find . -exec rm {} +", "find *", "find . -fprint out", "find . -unknown", "git diff --output=x", "git diff --outpu=x", "git log --ext-diff", "git log --help", "git diff *",
  "git -c core.pager=x log", "git branch new", "git branch -D main", "git remote add o x", "git push", "git stash", "sort -o a b", "sort -no a b", "sort --output=a b", "sort *", "sort -T src a.txt", "sort --compress-program=x a.txt", "uniq a b", "date -s 1", "date 0101", "tree -o x", "rg --pre x y", "rg -nz x y", "rg --hostname-bin=x y",
  "sed -n '1w x' a", "sed -n -i 1p a", "sed -n 1p -i a", "sed '1e x' a", "sed -n '1,2p;w x' a", "awk '{print}' a", "sed -i s/a/b/ c", "tee x", "cat <(rm x)", "ls 2>/dev/null/../x", "ls >&2 x", "(rm x)", "{ rm x; }", "ls # a", "! rm x", "printf -v PATH src && ls", "cat a.txt\u00a0b", "constructor", "git constructor",
  "git diff HEAD@{1,2}", "git diff HEAD@{1..2}", "git diff {HEAD@{1},x}", "git diff HEAD@{$x}", "git diff HEAD@{1", "git diff HEAD@{a b}", "git diff HEAD@{`x`}", "git diff HEAD~$(x)", "git diff HEAD~{1,2}", "git diff HEAD{1}", "git diff HEAD~1 > a", "git diff --no-index HEAD~1 a", "git checkout HEAD~1", "git reset HEAD~1",
];
const OUTSIDE = [
  "grep -re. /c/Users/x/.ssh/id_rsa", "grep -e. ../other/secret.txt", "grep --regexp=secret -r /c/Users", "grep --regex=x ../other/secret.txt", "grep --regexp x ../other/secret.txt", "grep -f a.txt ../other/secret.txt", "grep -f ../other/secret.txt a.txt", "grep -f../other/secret.txt a.txt", "grep --file=/x y", "grep x ../y", "grep x -e y ../other/secret.txt", "grep -rnA5 x ..", "grep -- x ../other/secret.txt", "grep --exclude-from ../x y a.txt", "grep x a.txt /etc/passwd", "grep ../* a.txt", "egrep x /c/x", "grep -R x src",
  "rg --files /c/Users/x", "rg --files ..", "rg -e . /c/Users/x", "rg -f ../other/secret.txt", "rg foo ..", "rg -L foo", "rg --follow foo", "rg --ignore-file ../x foo",
  "find -L /c/x", "find -L src", "find -H ..", "find -P /c/x", "find -O3 /c/x", "find -D tree /c/x", "find / -newer x", "find / -name x", "find src /c/x", "find src .. -name x", "find . -newer ../other/secret.txt", "find . -samefile ../other/secret.txt", "find . -files0-from ../x", "find src -follow",
  "cat ../a.txt", "cat /etc/passwd", "cat /c/x.txt", "cat //server/share/x", "cat 'src/../../other/secret.txt'", "cat ../*/secret.txt", "cat .*/x", "cat -- ../other/secret.txt", "cat a.txt ../other/secret.txt", "cat < ../other/secret.txt", "cat ~/x", "cat $HOME/x", "head -c100 ../other/secret.txt", "tail --lines=5 ../other/secret.txt", "wc --files0-from=../other/secret.txt", "wc -l ../other/secret.txt", "sort --files0-from=../x", "sort -k1 ../other/secret.txt", "cut -c1-9 ../other/secret.txt", "nl ../other/secret.txt", "sed -n 1p ../other/secret.txt", "du --files0-from=../x", "du --exclude-from=../x", "stat ../other", "tree ..", "diff a.txt ../other/secret.txt", "diff --from-file=../other/secret.txt a.txt", "diff -r src src", "diff -X ../x a.txt b.txt", "cmp a.txt ../other/secret.txt", "realpath ..", "file -f ../x", "file a.txt",
  "ls ..", "ls -la/c/x", "echo ../*", "echo /*", "ls .*", "cd .. && ls", "cd && ls", "cd - && ls", "cd src && cat ../../x", "cd src; cat ../../other/secret.txt",
  "ls ~", "ls ~/x", "ls ~name", "ls ~+", "ls ~-", "cat ~/x~1", "git diff ~/x", "git diff HEAD~1 ~/x", "git diff HEAD~1 ../other", "git diff HEAD~1 /c/x", "git log HEAD~1 -- ../other", "grep x --file=~/x", "grep x a=~/x", "git show HEAD:~/x", "cat ''~/x", "cat a/~", "cat a.txt;ls ~",
  "git -C .. status", "git --git-dir=../x log", "git diff --no-index a.txt b.txt", "git diff a.txt ../other/secret.txt", "git blame --contents ../other/secret.txt a.txt", "git blame --contents=../x a.txt", "git blame -S ../other/secret.txt a.txt", "git blame --ignore-revs-file=../x a.txt", "git diff -O../x", "git ls-files -X ../x", "git ls-files --exclude-from=../x", "git log ../other",
  ...(windows ? ["cat C:/x.txt", "cat C:x", "cat /x", "cat '.. /other/secret.txt'", "cat 'C:\\x'", "cat '..\\other\\secret.txt'"] : []),
];

test("what only reads in the project runs without a question", () => {
  assert.ok(MAY_RUN.length >= 60);
  for (const command of MAY_RUN) {
    assert.equal(reads(command), true, command);
    for (const mode of ["supervised", "auto-accept-edits", "read-only"]) assert.equal(needsPerson("Bash", { command }, { mode, repoRoot, rules: () => [] }), false, `${mode} ${command}`);
  }
});

test("everything else asks, in every mode but Full access", () => {
  assert.ok(OUTSIDE.length >= 60);
  for (const command of [...MAY_CHANGE, ...OUTSIDE]) {
    assert.equal(reads(command), false, command);
    // Accept edits also covers plain changes to files in the project.
    for (const mode of ["supervised", "read-only", ...(OUTSIDE.includes(command) ? ["auto-accept-edits"] : [])]) assert.equal(needsPerson("Bash", { command }, { mode, repoRoot, rules: () => [] }), true, `${mode} ${command}`);
  }
});

test("PowerShell reads files in the project, no other drive", () => {
  for (const command of ["Get-ChildItem -Recurse src", "Get-Content a.txt", "gc a.txt,b.txt", "gci -Path src -Filter *.js", "Get-Content -Path:a.txt -TotalCount 5", "Select-String -Path src/*.js -Pattern foo", "Test-Path src", "ls", "Get-Location", ...(windows ? ["Get-Content src\\a.js", `gc ${repoRoot}\\a.txt`] : [])]) assert.equal(reads(command, { tool: "PowerShell" }), true, command);
  for (const command of [
    "Get-ChildItem; ri x", "Get-Content a | ri", "gc $(ri x)", "ri x", "Get-Content a > b", "ls & ri x", "ls\nri x", "ls env:", "Get-ChildItem env:", "Get-Content env:PATH", "gc -Path env:PATH", "gc -Path:env:PATH", "gc a.txt,env:PATH", "gci HKCU:\\Software", "gci HKLM:", "ls variable:", "ls cert:\\CurrentUser", "ls alias:", "ls function:", "gci Registry::HKEY_CURRENT_USER",
    "gc ..\\other\\secret.txt", "gc -Path ../other/secret.txt", "gc a.txt,../other/secret.txt", "gc ../other/*", "gc C:\\Users\\x", "gc C:x", "gc \\\\srv\\x", "gc //srv/x", "gc /c/x", "gc -Stream x a.txt", "gc a.txt -Unknown",
  ]) assert.equal(reads(command, { tool: "PowerShell" }), false, command);
});

test("paths are read from the folder the command runs in", () => {
  const cwd = path.join(repoRoot, "src");
  assert.equal(reads("cat ../a.txt", { cwd }), true);
  assert.equal(reads("cat ../../other/secret.txt", { cwd }), false);
  for (const command of ["ls", "grep -r x", "git status"]) assert.equal(reads(command, { cwd: top }), false, command);
});

test("a link that leads out of the project is outside", (t) => {
  const link = path.join(repoRoot, "src", "linked");
  try {
    fs.symlinkSync(path.join(top, "other"), link, "junction");
  } catch {
    t.skip("no links here");
    return;
  }
  t.after(() => fs.rmSync(link, { recursive: true }));
  for (const command of ["cat src/linked/secret.txt", "cat src/linked/../project/a.txt", "cat src/*/secret.txt", "cat s*/linked/secret.txt", "ls src/*", "ls src/**/secret.txt", "cd src && cat linked/secret.txt", "cd src/linked && ls", "diff src src/lib", "grep x src/linked/secret.txt"]) assert.equal(reads(command), false, command);
  for (const command of ["ls src", "grep -r x src", "cat src/*.js", "find . -name x"]) assert.equal(reads(command), true, command);
  assert.equal(reads("gc src/linked/secret.txt", { tool: "PowerShell" }), false);
  for (const [tool, input] of [["Read", { file_path: "src/linked/secret.txt" }], ["Grep", { pattern: "x", path: "src/linked" }], ["Glob", { pattern: "linked/*", path: "src" }]]) assert.equal(needsPerson(tool, input, { mode: "supervised", repoRoot, rules: () => [] }), true, tool);
});

test("a file named like an option is not taken for a file", () => {
  fs.writeFileSync(path.join(repoRoot, "-R"), "");
  try {
    assert.equal(reads("grep x *"), false);
    assert.equal(reads("grep x ./*"), true);
  } finally {
    fs.rmSync(path.join(repoRoot, "-R"));
  }
});
