const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The label mapping lives in the web app (an ES module); load it from there.
const modulePath = path.join(__dirname, "..", "..", "web", "src", "app", "auditActions.js");
const load = () => import(pathToFileURL(modulePath).href);

// Every literal `action: "..."` the backend can hand to the audit store.
function backendAuditActions() {
  const backendDir = path.join(__dirname, "..");
  const found = new Set();
  for (const name of fs.readdirSync(backendDir)) {
    if (!name.endsWith(".js") || name.endsWith(".test.js")) continue;
    const text = fs.readFileSync(path.join(backendDir, name), "utf8");
    for (const match of text.matchAll(/\baction:\s*"([a-z_]+)"/g)) found.add(match[1]);
    // Actions passed positionally, e.g. this._audit(approval, "approval_requested").
    for (const match of text.matchAll(/_audit\([^,()]+,\s*"([a-z_]+)"/g)) found.add(match[1]);
  }
  // The approval registry picks "approved" / "declined" from the decision.
  const registry = fs.readFileSync(path.join(backendDir, "approvalRegistry.js"), "utf8");
  for (const match of registry.matchAll(/\?\s*"([a-z_]+)"\s*:\s*"([a-z_]+)"\s*,\s*\{/g)) {
    found.add(match[1]);
    found.add(match[2]);
  }
  // Blocked tool calls use the TOOL_AUDIT_ACTIONS map in toolExecutor.js.
  const executor = fs.readFileSync(path.join(backendDir, "toolExecutor.js"), "utf8");
  const map = executor.match(/TOOL_AUDIT_ACTIONS = \{([^}]*)\}/);
  for (const match of (map?.[1] || "").matchAll(/:\s*"([a-z_]+)"/g)) found.add(match[1]);
  return [...found];
}

test("every backend audit action has a label, icon and filter", async () => {
  const { auditActionInfo } = await load();
  const actions = backendAuditActions();
  assert.ok(actions.includes("run_command") && actions.includes("write"), `scan found ${actions}`);
  for (const action of actions) {
    const info = auditActionInfo(action);
    assert.ok(info, `no audit label for "${action}"`);
    assert.ok(info.label && info.attempt && info.filter && info.icon, `incomplete entry for "${action}"`);
  }
});

test("blocked, failed and incomplete entries are told apart", async () => {
  const { auditEntryStatus } = await load();
  assert.equal(auditEntryStatus({ action: "edit", success: true }), "ok");
  assert.equal(auditEntryStatus({ action: "edit" }), "ok");
  assert.equal(auditEntryStatus({ action: "write", success: false, detail: "blocked: read-only mode (write_file)" }), "blocked");
  assert.equal(auditEntryStatus({ action: "read", success: false, detail: "rejected: Path rejected: outside repo root." }), "blocked");
  assert.equal(auditEntryStatus({ action: "run_command", success: false, detail: "blocked by safety policy" }), "blocked");
  assert.equal(auditEntryStatus({ action: "run_command", success: false, exit_code: 2 }), "failed");
  assert.equal(auditEntryStatus({ action: "audit_incomplete", success: false, detail: "Repo scan stopped" }), "incomplete");
});

test("labels read as attempts when the action did not happen", async () => {
  const { auditEntryLabel } = await load();
  assert.equal(auditEntryLabel({ action: "edit", success: true }), "Edited file");
  assert.equal(auditEntryLabel({ action: "edit", success: false, detail: "blocked: read-only mode (edit_file)" }), "Edit file");
  assert.equal(auditEntryLabel({ action: "some_new_thing" }), "Some new thing");
  assert.equal(auditEntryLabel({}), "Agent action");
});

test("middleTruncate keeps the start and the file name", async () => {
  const { middleTruncate } = await load();
  assert.equal(middleTruncate("src/a.js", 20), "src/a.js");
  const long = `C:/Users/someone/projects/${"deep/".repeat(20)}component.test.jsx`;
  const short = middleTruncate(long, 40);
  assert.equal(short.length, 40);
  assert.ok(short.startsWith("C:/Users/"));
  assert.ok(short.endsWith("component.test.jsx"));
  assert.ok(short.includes("…"));
  assert.equal(middleTruncate(null, 10), "");
});

test("displayCommand shows the command inside a shell wrapper and keeps the recorded line", async () => {
  const { displayCommand } = await load();
  const recorded = String.raw`"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'node --test'`;
  assert.deepEqual(displayCommand(recorded), { text: "node --test", shell: "PowerShell", raw: recorded });
  assert.equal(
    displayCommand(String.raw`pwsh -NoProfile -Command "node -e \"console.log(1)\""`).text,
    `node -e "console.log(1)"`,
  );
  assert.deepEqual(displayCommand("/bin/bash -lc 'ls -la'"), { text: "ls -la", shell: "bash", raw: "/bin/bash -lc 'ls -la'" });
  assert.equal(displayCommand("cmd.exe /c dir").shell, "cmd");
  // A quoted path with spaces is still recognised.
  assert.deepEqual(
    displayCommand(String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command 'git status'`),
    { text: "git status", shell: "PowerShell", raw: String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -Command 'git status'` },
  );
  // Only a program named exactly like the shell counts, and only the plain
  // "run this" flags: anything else is shown as recorded.
  for (const recorded of [
    String.raw`"C:\Temp\not-powershell.exe" -Command 'npm test'`,
    "powershell -ExecutionPolicy Bypass -Command 'npm test'",
    "mybash -c 'ls'",
  ]) {
    assert.deepEqual(displayCommand(recorded), { text: recorded, shell: "", raw: recorded });
  }
  // A plain command is shown as recorded.
  assert.deepEqual(displayCommand("git status"), { text: "git status", shell: "", raw: "git status" });
  assert.deepEqual(displayCommand(null), { text: "", shell: "", raw: "" });
});

test("matchesAuditSearch needs every word, across command, path and label", async () => {
  const { matchesAuditSearch } = await load();
  const entry = { action: "run_command", command: "npm test", provider: "Codex", seq: 18, success: true };
  assert.ok(matchesAuditSearch(entry, ""));
  assert.ok(matchesAuditSearch(entry, "NPM"));
  assert.ok(matchesAuditSearch(entry, "ran codex"));
  assert.ok(matchesAuditSearch(entry, "#18"));
  assert.ok(!matchesAuditSearch(entry, "npm claude"));
  assert.ok(matchesAuditSearch({ action: "edit", path: "src/tasks.js" }, "tasks edited"));
});

test("groupAuditByDay labels today, yesterday and older days in order", async () => {
  const { groupAuditByDay } = await load();
  const now = new Date(2026, 10, 19, 15, 0, 0);
  const at = (day, hour) => new Date(2026, 10, day, hour, 0, 0).toISOString();
  const groups = groupAuditByDay([
    { seq: 5, ts: at(19, 14) },
    { seq: 4, ts: at(19, 9) },
    { seq: 3, ts: at(18, 23) },
    { seq: 2, ts: at(13, 9) },
    { seq: 1, ts: "not a date" },
  ], now);
  assert.deepEqual(groups.map((group) => [group.label === groups[2].label ? "older" : group.label, group.entries.map((entry) => entry.seq)]), [
    ["Today", [5, 4]],
    ["Yesterday", [3]],
    ["older", [2]],
    ["Unknown date", [1]],
  ]);
  assert.match(groups[2].label, /13/);
  assert.match(groups[2].label, /2026/);
});
