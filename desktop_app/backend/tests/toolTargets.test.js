"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { CodexProvider } = require("../providers");
const { address, agyTargets, claudeTargets, codexTargets } = require("../toolTargets");
const { makeService, tempFolder, tempProject } = require("./support/sandbox");

const repoRoot = path.join(os.tmpdir(), "shop");
const outside = path.join(os.tmpdir(), "elsewhere.txt");
const brief = (targets) => targets.map(({ action, path: file, oldPath, newPath, detail }) => [action, file || [oldPath, newPath].filter(Boolean).join(" > "), detail].filter(Boolean).join(" | "));

test("Claude's edits, outside reads, web and MCP tools name their target and no content", () => {
  const of = (tool, input, more = {}) => brief(claudeTargets(tool, input, { repoRoot, ...more }));
  assert.deepEqual(of("Write", { file_path: path.join(repoRoot, "src", "a.js"), content: "password=hunter2" }), ["write | src/a.js | Write"]);
  assert.deepEqual(of("Write", { file_path: "a.js" }, { result: { type: "create", filePath: path.join(repoRoot, "b.js") } }), ["create | b.js | Write"]);
  assert.deepEqual(of("Edit", { file_path: outside }), [`edit | ${outside} | Edit`]);
  assert.deepEqual(of("Edit", { file_path: ".git/hooks/pre-commit" }), ["edit | .git/hooks/pre-commit | Edit"]);
  assert.deepEqual(of("Read", { file_path: "a.js" }), []);
  assert.deepEqual(of("Read", { file_path: outside }), [`read | ${outside} | Read`]);
  assert.deepEqual(of("Read", { file_path: "a.js" }, { result: { type: "text", file: { filePath: outside, content: "secret" } } }), [`read | ${outside} | Read`]);
  assert.deepEqual(of("Grep", { pattern: "secret", path: path.dirname(outside) }), [`read | ${path.dirname(outside)} | Grep`]);
  assert.deepEqual(of("Glob", { pattern: "../*.txt" }), [`read | ${path.join(repoRoot, "..", "*.txt")} | Glob`]);
  assert.deepEqual(of("Glob", { pattern: "**/*.js" }), []);
  assert.deepEqual(of("Glob", { pattern: "*" }, { cwd: os.tmpdir() }), [`read | ${path.join(os.tmpdir(), "*")} | Glob`]);
  assert.deepEqual(of("WebFetch", { url: "https://me:pass@example.com/a?key=abc#x", prompt: "secret" }), ["web | https://example.com/a?... | WebFetch"]);
  assert.deepEqual(of("WebSearch", { query: "secret" }), ["web | WebSearch"]);
  assert.deepEqual(of("mcp__mail__send_it", { to: "secret" }), ["mcp_tool | mail · send_it"]);
  assert.deepEqual([...of("TodoWrite", {}), ...of("Task", { prompt: "secret" })], []);
  assert.equal(address("not a url?token=1"), "not a url");
});

test("Codex and Antigravity: the same", () => {
  const codex = (item) => brief(codexTargets(item, { repoRoot }));
  assert.deepEqual(codex({ type: "fileChange", changes: [
    { path: path.join(repoRoot, "a"), kind: { type: "add" }, diff: "secret" }, { path: "b", kind: { type: "delete" } }, { path: outside, kind: { type: "update", move_path: null } }, { path: "c", kind: { type: "update", move_path: "d" } },
  ] }), ["create | a | apply_patch", "delete | b | apply_patch", `edit | ${outside} | apply_patch`, "rename | c > d | apply_patch"]);
  assert.deepEqual(codex({ type: "mcpToolCall", server: "mail", tool: "send", arguments: { to: "secret" } }), ["mcp_tool | mail · send"]);
  assert.deepEqual(codex({ type: "webSearch", query: "secret", action: { type: "search", query: "secret" } }), ["web | Web search"]);
  assert.deepEqual(codex({ type: "webSearch", action: { type: "openPage", url: "https://a.test/x?q=secret" } }), ["web | https://a.test/x?... | Web page"]);
  assert.deepEqual(codex({ type: "imageView", path: outside }), [`read | ${outside} | Image`]);
  assert.deepEqual(codex({ type: "commandExecution", command: "ls" }), []);
  const agy = (tool, args) => brief(agyTargets(tool, args, { repoRoot }));
  assert.deepEqual(agy("write_file", { Path: path.join(repoRoot, "b.txt"), Content: "secret" }), ["write | b.txt | write_file"]);
  assert.deepEqual(agy("delete_file", { TargetFile: outside }), [`delete | ${outside} | delete_file`]);
  assert.deepEqual(agy("move_file", { SourcePath: "a", DestinationPath: "b" }), ["rename | a > b | move_file"]);
  assert.deepEqual(agy("read_file", { Path: outside }), [`read | ${outside} | read_file`]);
  assert.deepEqual(agy("view_file", { AbsolutePath: path.join(repoRoot, "a") }), []);
  assert.deepEqual(agy("read_url_content", { Url: "https://a.test/?k=secret" }), ["web | https://a.test/?... | read_url_content"]);
  assert.deepEqual(agy("call_mcp_tool", { ServerName: "mail", ToolName: "send", Arguments: { to: "secret" } }), ["mcp_tool | mail · send · call_mcp_tool"]);
});

test("a turn logs what the scan can't see, and nothing twice", async (t) => {
  const root = tempProject(t, { "old.txt": "1", "gone.txt": "1", "both.txt": "1" });
  const elsewhere = path.join(tempFolder(t), "made.txt");
  const work = async ({ onEvent }) => {
    let n = 0;
    const step = (tool, input, act = () => {}, result = { ok: true }) => {
      const id = `t${n += 1}`;
      onEvent("tool_call", { id, kind: "tool", label: tool, targets: claudeTargets(tool, input, { repoRoot: root }) });
      act();
      if (result) onEvent("tool_result", { id, ...result });
    };
    const write = (file) => step("Write", { file_path: path.resolve(root, file) }, () => { fs.mkdirSync(path.dirname(path.resolve(root, file)), { recursive: true }); fs.writeFileSync(path.resolve(root, file), "2"); });
    for (const file of ["new.txt", "old.txt", "both.txt", "node_modules/x/index.js", ".git/hooks/pre-commit", "out/made.js", elsewhere, "brief.txt"]) write(file);
    fs.rmSync(path.join(root, "brief.txt"));
    fs.rmSync(path.join(root, "both.txt")); // as a command would, after the edit
    fs.rmSync(path.join(root, "gone.txt"));
    step("mcp__mail__send", {});
    step("WebFetch", { url: "https://a.test/?token=abc" });
    step("Edit", { file_path: path.join(root, "seed.txt") }, undefined, { ok: false });
    step("Edit", { file_path: path.join(root, "no.txt") }, undefined, { ok: false, status: "declined" });
    step("mcp__mail__read", {}, undefined, null);
    return "done";
  };
  const service = makeService(root, { work });
  const events = await Array.fromAsync(service.sendMessageEvents("go", { repoRoot: root, model: "codex:gpt-5.4", permissionMode: "full-access" }));
  assert.equal(events.at(-1).type, "completed", events.at(-1).message);
  const entries = service.listAuditEntries(root, { limit: 100 }).entries.reverse();
  const others = "a command it ran, you, or another program or chat changed it";
  assert.deepEqual(entries.map((entry) => [entry.action, entry.path, entry.detail, entry.success].join(" | ")), [
    ...["new.txt", "old.txt", "both.txt", "node_modules/x/index.js", ".git/hooks/pre-commit", "out/made.js", elsewhere, "brief.txt"].map((file) => `write | ${file} | Write | true`),
    "mcp_tool |  | mail · send | true",
    "web | https://a.test/?... | WebFetch | true",
    "edit | seed.txt | Edit; failed | false",
    "mcp_tool |  | mail · read; outcome not reported by the agent | true",
    `delete | both.txt | changed again after the agent's last edit: ${others} | true`,
    `delete | gone.txt | changed while the agent worked; no edit of the agent names this file: ${others} | true`,
  ]);
  assert.ok(entries.every((entry) => entry.provider === "Codex"));
  assert.deepEqual(entries.filter((entry) => entry.source !== "agent").map((entry) => [entry.source, entry.path]), [["cortex", "both.txt"], ["cortex", "gone.txt"]]);
  // The turn's changes still show every file, and the window hears no targets.
  const reply = service.chatStore.loadChat(events[0].chatId).messages.at(-1);
  assert.equal(reply.turnChanges.files, 4);
  assert.ok(events.filter((event) => event.type.startsWith("tool_")).every((event) => event.targets === undefined));
  assert.ok(reply.activity.steps.every((step) => step.targets === undefined));
  assert.equal(events.find((event) => event.type === "tool_result").auditSeq, entries[0].seq);
});

test("Codex's app-server: each finished item is reported once with its target, also under an id used before", async (t) => {
  const bin = tempFolder(t);
  const items = [
    { type: "fileChange", id: "1", changes: [{ path: outside, kind: { type: "add" }, diff: "" }], status: "completed" },
    { type: "commandExecution", id: "1", command: "node two.js", status: "completed", exitCode: 0 },
    { type: "commandExecution", id: "1", command: "node two.js", status: "completed", exitCode: 0 },
    { type: "commandExecution", id: "1", command: "node three.js", status: "completed", exitCode: 0 },
    { type: "webSearch", id: "2", query: "", action: { type: "openPage", url: "https://a.test/x" } },
  ];
  const server = path.join(bin, "server.js");
  fs.writeFileSync(server, `const out = (m) => console.log(JSON.stringify(m)); require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method } = JSON.parse(line); if (id === undefined) return;
    out({ id, result: { thread: { id: "th" }, turn: { id: "tu" } } });
    if (method === "turn/start") { for (const item of ${JSON.stringify(items)}) out({ method: "item/completed", params: { item } }); out({ method: "turn/completed", params: { turn: { id: "tu", status: "completed" } } }); }
  });`);
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "codex.cmd"), `@"${process.execPath}" "${server}"\r\n`);
  else fs.writeFileSync(path.join(bin, "codex"), `#!/bin/sh\nexec "${process.execPath}" "${server}"\n`, { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  t.after(() => { process.env.PATH = before; });
  // The provider's time limit for a turn would keep the test process open.
  const later = setTimeout;
  t.mock.method(globalThis, "setTimeout", (run, ms, ...more) => { const timer = later(run, ms, ...more); if (ms > 60_000) timer.unref(); return timer; });
  const seen = [];
  await new CodexProvider(bin).chatCompletionStreamRaw([{ role: "user", content: "go" }], "codex:gpt-5.4", { onEvent: (type, { command, targets }) => seen.push(`${type} ${command || brief(targets)}`) });
  assert.deepEqual(seen.filter((line) => line.startsWith("tool_call")), [`tool_call create | ${outside} | apply_patch`, "tool_call node two.js", "tool_call node three.js", "tool_call web | https://a.test/x | Web page"]);
  assert.equal(seen.filter((line) => line.startsWith("tool_result")).length, 4);
});
