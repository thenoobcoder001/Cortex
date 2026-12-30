"use strict";

// Shared by the fault tests: projects and agents that exist only in a
// temporary folder, and a check that nothing outside it can be touched.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AppConfigStore } = require("../../configStore");
const { DesktopSessionService } = require("../../sessionService");

const TEMP = fs.realpathSync(os.tmpdir());

// Every folder a test may delete or write in has to be inside the temp folder.
function assertInside(...targets) {
  for (const target of targets.flat()) {
    const resolved = path.resolve(target);
    const parent = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
    assert.ok([TEMP, path.resolve(os.tmpdir())].some((root) => parent.startsWith(root + path.sep)), `${resolved} is outside the test's folder`);
  }
}

function tempFolder(t, name = "cortex-fault-") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return root;
}

function tempProject(t, files = { "seed.txt": "seed\n" }) {
  const root = tempFolder(t);
  const repoRoot = path.join(root, "project");
  fs.mkdirSync(repoRoot);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repoRoot, name), text, "utf8");
  return repoRoot;
}

// An agent that does what `work(turn)` says. `turn` is what a provider gets.
class FakeAgent {
  constructor(work = async () => "done") {
    Object.assign(this, { available: true, connected: true, sessionId: "", sessionMode: "fresh", work });
  }

  setRepoRoot() {}
  setApiKey() {}

  chatCompletionStreamRaw(_messages, _model, options) {
    return this.work({ ...options, repoRoot: this.repoRoot });
  }
}

function makeService(repoRoot, { work, config = null, ...overrides } = {}) {
  assertInside(repoRoot);
  const settings = config || AppConfigStore.load();
  assertInside(settings.path, settings.recentRepoRoots, settings.repoRoot || repoRoot);
  const service = new DesktopSessionService({
    config: settings,
    repoRoot,
    codexProvider: new FakeAgent(work),
    claudeProvider: new FakeAgent(),
    hermesProvider: new FakeAgent(),
    agyProvider: new FakeAgent(),
    ...overrides,
  });
  assertInside(service.repoRoot, service.config.recentRepoRoots);
  return service;
}

async function runTurn(service, options = {}, onEvent = null) {
  const events = [];
  for await (const event of service.sendMessageEvents("go", { model: "codex:gpt-5.4", repoRoot: service.repoRoot, permissionMode: "full-access", ...options })) {
    events.push(event);
    await onEvent?.(event);
  }
  return events;
}

const auditTrail = (service, repoRoot = service.repoRoot) => service.listAuditEntries(repoRoot, { limit: 5000 }).entries.reverse();

async function until(check, what, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

module.exports = { FakeAgent, assertInside, auditTrail, makeService, runTurn, tempFolder, tempProject, until };
