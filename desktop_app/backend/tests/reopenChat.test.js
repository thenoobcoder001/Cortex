"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { ProjectChatStore } = require("../chatStore");
const { DesktopSessionService } = require("../sessionService");

const provider = () => ({ setRepoRoot() {}, setApiKey() {}, isInstalled: () => false, sessionId: "" });

function open(repoRoot, config) {
  return new DesktopSessionService({
    config, repoRoot, codexProvider: provider(), claudeProvider: provider(), agyProvider: provider(), hermesProvider: provider(),
  });
}

test("Cortex opens on the chat that was open when it closed, even mid-answer", (t) => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-reopen-"));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const chatId = new ProjectChatStore(repoRoot).createChat([{ role: "user", content: "Build a snag list." }], { model: "claude:claude-sonnet-5-6" });
  const saved = [];
  const config = {
    repoRoot, activeChatId: chatId, model: "claude:claude-sonnet-5-6", modelExplicit: true, interruptedRuns: [],
    activeRuns: [{ chat_id: chatId, repo_root: repoRoot }],
    save() { saved.push(this.activeChatId); },
  };
  const service = open(repoRoot, config);
  assert.equal(service.activeChatId, chatId);
  assert.equal(service.messages[0].content, "Build a snag list.");
  assert.ok(service.interruptedRuns.has(chatId), "and it knows the answer was cut off");
  assert.ok(saved.every((id) => id === chatId), "the open chat is never saved as empty");
});

test("a deleted chat doesn't stop Cortex from opening", (t) => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-reopen-"));
  t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
  const config = { repoRoot, activeChatId: "gone", model: "", interruptedRuns: [{ chat_id: "other" }], activeRuns: [], save() {} };
  const service = open(repoRoot, config);
  assert.equal(service.activeChatId, "");
  assert.equal(config.activeChatId, "");
  assert.ok(service.interruptedRuns.has("other"));
});
