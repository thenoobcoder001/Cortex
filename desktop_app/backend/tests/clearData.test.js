"use strict";

// Settings > Danger zone. The delete itself is only ever called directly here,
// on projects inside a temporary folder; the route test uses a stub.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const configRoutes = require("../routes/config");
const { AuditStore } = require("../auditStore");
const { ProjectChatStore } = require("../chatStore");
const { assertInside, makeService, tempFolder } = require("./support/sandbox");

function projects(t, count) {
  const root = tempFolder(t);
  return Array.from({ length: count }, (_, at) => {
    const repoRoot = path.join(root, `project-${at}`);
    fs.mkdirSync(repoRoot);
    fs.writeFileSync(path.join(repoRoot, "code.js"), "1\n");
    new ProjectChatStore(repoRoot).createChat([{ role: "user", content: "hello" }], { model: "m" });
    new AuditStore(repoRoot).record({ action: "run_command", command: "npm test" });
    return repoRoot;
  });
}

test("clearing chats and settings keeps every project's audit trail and says so in it", (t) => {
  const [open, saved, untouched] = projects(t, 3);
  const service = makeService(open);
  assertInside(open, saved, untouched, service.repoRoot, service.config.recentRepoRoots, service.config.path);

  service.clearLocalData([open, saved]);

  for (const repoRoot of [open, saved]) {
    assert.equal(new ProjectChatStore(repoRoot).listChats().length, 0, "chats are gone");
    const audit = new AuditStore(repoRoot);
    assert.deepEqual(audit.list().reverse().map((entry) => entry.action), ["run_command", "history_cleared"]);
    assert.equal(audit.verify().ok, true);
    assert.ok(fs.existsSync(path.join(repoRoot, "code.js")));
  }
  assert.equal(new ProjectChatStore(untouched).listChats().length, 1, "a project that wasn't listed is left alone");
  assert.equal(new AuditStore(untouched).list().length, 1);
});

test("a phone can't delete chats of all projects or the settings file", async () => {
  for (const pathname of ["/api/cache/clear", "/api/config/delete"]) {
    const called = [];
    const service = { clearLocalData: () => called.push("clear"), deleteSettingsFile: () => called.push("delete") };
    const ask = async (isLocal) => {
      let status = 0;
      await configRoutes.handle({ method: "POST", pathname, body: { repoRoots: ["C:/any/folder"] }, isLocal, service, reply: (code) => { status = code; } });
      return status;
    };
    assert.equal(await ask(false), 403, pathname);
    assert.deepEqual(called, []);
    assert.equal(await ask(true), 200, pathname);
    assert.equal(called.length, 1);
  }
});
