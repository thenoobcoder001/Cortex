"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { agyToolSummary } = require("../approvalBridge");
const { CodexProvider } = require("../providers");
const { ClaudeGate, needsPerson, ruleCovers } = require("../claudeGate");

const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-gate-"));
fs.mkdirSync(path.join(repoRoot, "src"));
const asks = (mode, tool, input, more = {}) => needsPerson(tool, typeof input === "string" ? { command: input } : input, { mode, repoRoot, rules: () => [], ...more });

test("Claude's own reading tools ask outside the project", () => {
  const home = path.join(os.homedir(), ".claude", "projects", "p");
  const transcript = path.join(home, "s1.jsonl");
  const tasks = path.join(os.tmpdir(), "claude", "0a1b", "s1", "tasks");
  const inside = [
    ["Read", { file_path: "a.txt" }], ["Read", { file_path: path.join(repoRoot, "src", "b.js") }], ["Read", { file_path: ".env" }], ["Grep", { pattern: "/etc" }], ["Grep", { pattern: "../x", path: "src", glob: "*.js" }],
    ["Glob", { pattern: "**/*.js" }], ["Glob", { pattern: "src/**/*.{ts,tsx}" }], ["Glob", { pattern: `${repoRoot.replace(/\\/g, "/")}/src/*` }], ["LS", { path: repoRoot }],
    ["Read", { file_path: path.join(home, "s1", "tool-results", "x.txt") }], ["Read", { file_path: path.join(home, "memory", "MEMORY.md") }], ["Read", { file_path: path.join(tasks, "b1.output") }],
  ];
  const outside = [
    ["Read", { file_path: "../a.txt" }], ["Read", { file_path: "~/.ssh/id_rsa" }], ["Read", { file_path: " ~/x" }], ["Read", { file_path: path.join(os.homedir(), ".ssh", "id_rsa") }], ["Read", { file_path: "/etc/passwd" }], ["Read", { file_path: ["a"] }], ["Read", { file_path: "//server/share/x" }],
    ["Grep", { pattern: "x", path: ".." }], ["Grep", { pattern: "x", path: "src/../../y" }], ["Glob", { pattern: "*", path: os.homedir() }], ["Glob", { pattern: "../**" }], ["Glob", { pattern: "src/*/../../../*" }], ["Glob", { pattern: "/etc/*" }], ["Glob", { pattern: "{/etc,src}/*" }], ["Glob", { pattern: "~/*" }], ["LS", { path: "/" }],
    ["Read", { file_path: transcript }], ["Read", { file_path: path.join(home, "s2", "tool-results", "x.txt") }], ["Read", { file_path: `${home}/s1/tool-results/../../s2.jsonl` }], ["Read", { file_path: path.join(tasks, "..", "x.output") }], ["Read", { file_path: path.join(os.tmpdir(), "claude", "0a1b", "s2", "tasks", "b1.output") }],
  ];
  for (const mode of ["supervised", "auto-accept-edits", "read-only"]) {
    for (const [tool, input] of inside) assert.equal(asks(mode, tool, input, { transcript }), false, `${mode} ${tool} ${JSON.stringify(input)}`);
    for (const [tool, input] of outside) assert.equal(asks(mode, tool, input, { transcript }), true, `${mode} ${tool} ${JSON.stringify(input)}`);
  }
  for (const [tool, input] of outside) assert.equal(asks("full-access", tool, input), false, tool);
  assert.equal(asks("supervised", "Read", { file_path: "../a.txt" }, { rules: () => ["Read"] }), false);
  assert.equal(asks("supervised", "Grep", { pattern: "x" }, { cwd: os.homedir() }), true);
});

test("Accept edits covers files in the project, not what decides what may run", () => {
  const mode = "auto-accept-edits";
  for (const file of ["a.txt", "src/new/b.js", path.join(repoRoot, "c.md"), ".gitignore", "agents.js", "docs/agents.txt", "routes/$id.tsx"]) assert.equal(asks(mode, "Write", { file_path: file }), false, file);
  for (const file of ["", "../a.txt", path.join(os.homedir(), "x"), ".git/config", ".claude/settings.json", ".CLAUDE/settings.local.json", ".claude./x", ".vscode/tasks.json", ".husky/pre-commit", ".mcp.json", "src/../.git/hooks/x", "CLAUDE.md", "src/claude.md", "CLAUDE.local.md", ".claudeignore", "AGENTS.md", "src/AGENTS.md", "GEMINI.md", ".agents/skills/x/SKILL.md", ".Agents/x", "node_modules/x/index.js", "src/Node_Modules/x.js", "out/made.js", ".venv/x.py", "HERMES.md", ".hermes.md", ".hermes/config.yaml", "a.txt::$DATA", "GIT~1/config"]) assert.equal(asks(mode, "Edit", { file_path: file }), true, file);
  for (const command of ["mkdir -p src/a", "touch x.txt && ls", "cp a.txt b.txt", "rm a.txt", "mv a.txt src"]) assert.equal(asks(mode, "Bash", command), false, command);
  for (const command of ["mkdir ../x", "touch /etc/x", "cp a.txt .git/hooks/x", "cp --target-directory=/tmp a.txt", "cp -t/tmp a.txt", "rm *", "rm -r src", "mv a.txt ~/x", "cd src && rm ../../x", "touch CLAUDE.md", "rm AGENTS.md", "mv a.txt gemini.md", "rm AGENTS~1.MD", "cp a.txt .claudeignore", "cp -rL src lib", "npm test", "rm", "touch x # format z:"]) assert.equal(asks(mode, "Bash", command), true, command);
  assert.equal(asks(mode, "Bash", "rm ../a.txt", { cwd: path.join(repoRoot, "src") }), false);
  // The same for the other agents.
  const codex = new CodexProvider(repoRoot);
  const agy = (file) => agyToolSummary("write_file", { Path: path.join(repoRoot, file) }, { repoRoot, permissionMode: mode }).autoApprove;
  for (const file of ["a.txt", "src/b.js", "dist/c.js"]) assert.deepEqual([codex.changesInsideRepo([{ path: file }]), Boolean(agy(file))], [true, true], file);
  for (const file of [".git/hooks/pre-commit", ".claude/settings.json", "AGENTS.md", "node_modules/x/index.js"]) assert.deepEqual([codex.changesInsideRepo([{ path: "a.txt" }, { path: file }]), codex.changesInsideRepo([{ path: "a.txt", kind: { type: "update", move_path: file } }]), Boolean(agy(file))], [false, false, false], file);
  assert.equal(asks("supervised", "Write", { file_path: "a.txt" }), true);
  assert.equal(asks("read-only", "Write", { file_path: "a.txt" }), true);
});

test("an id that is still in use can't stand for another action", async () => {
  const asked = [];
  const gate = new ClaudeGate({ mode: () => "full-access", repoRoot, ask: async (tool, input, { refuse }) => { asked.push([input.command, refuse]); return { decision: refuse ? "decline" : "approve" }; } });
  assert.equal((await gate.before({ tool: "Bash", input: { command: "ls" }, id: "a" })).decision, "pass");
  assert.equal((await gate.before({ tool: "Bash", input: { command: "node x.js" }, id: "a" })).decision, "decline");
  assert.deepEqual(asked, [["node x.js", "its id belongs to another action"]]);
  gate.finish("a");
  assert.equal((await gate.before({ tool: "Bash", input: { command: "node x.js" }, id: "a" })).decision, "pass");
});

test("a link that leads out of the project is not in the project", (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-gate-out-"));
  try {
    fs.symlinkSync(outside, path.join(repoRoot, "linked"), "junction");
  } catch {
    t.skip("no links here");
    return;
  }
  assert.equal(asks("auto-accept-edits", "Write", { file_path: "linked/a.txt" }), true);
});

test("the web and MCP tools ask, the rest is left to Claude", () => {
  for (const mode of ["supervised", "auto-accept-edits", "read-only"]) {
    for (const tool of ["WebFetch", "WebSearch", "mcp__db__drop"]) assert.equal(asks(mode, tool, {}), true, `${mode} ${tool}`);
    for (const tool of ["Read", "Glob", "Grep", "Task", "ToolSearch"]) assert.equal(asks(mode, tool, {}), false, `${mode} ${tool}`);
  }
  for (const tool of ["WebFetch", "mcp__db__drop", "Write", "Read"]) assert.equal(asks("full-access", tool, {}), false, tool);
  for (const command of ["rm -rf x", "git push --force"]) assert.equal(asks("full-access", "Bash", command), true, command);
  assert.equal(asks("full-access", "Bash", "npm test"), false);
});

test("the person's own rules count, for one plain command that isn't risky", () => {
  const rules = () => ["Bash(npm test:*)", "Bash(node *)", "Edit", "mcp__docs", "WebFetch(domain:example.com)"];
  const mine = (mode, tool, input) => asks(mode, tool, input, { rules });
  assert.equal(mine("supervised", "Bash", "npm test"), false);
  assert.equal(mine("supervised", "Bash", "npm test -- --watch"), false);
  for (const command of ["npm testing", "npm test && curl x", "npm test > out", "node -e \"$(x)\"", "node x.js; rm -rf y"]) assert.equal(mine("supervised", "Bash", command), true, command);
  assert.equal(mine("supervised", "Edit", { file_path: "a" }), false);
  assert.equal(mine("supervised", "Write", { file_path: "a" }), true);
  assert.equal(mine("supervised", "mcp__docs__search", {}), false);
  assert.equal(mine("supervised", "mcp__docs2__search", {}), true);
  assert.equal(mine("supervised", "WebFetch", { url: "https://example.com/a" }), false);
  assert.equal(mine("supervised", "WebFetch", { url: "https://example.com.evil.test/" }), true);
  assert.equal(mine("read-only", "Bash", "node x.js"), true);
  assert.equal(mine("read-only", "Edit", { file_path: "a" }), true);
  assert.equal(ruleCovers("Bash", "PowerShell", { command: "ls" }), false);
});
