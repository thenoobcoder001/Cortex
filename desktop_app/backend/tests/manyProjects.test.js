"use strict";

// The sidebar keeps every project; the backend's list of recent ones holds 20.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startBackendServer } = require("../server");
const { assertInside, makeService, tempFolder } = require("./support/sandbox");

test("the desktop can work in its 21st project; a phone only in listed ones", async (t) => {
  const root = tempFolder(t);
  const projects = Array.from({ length: 23 }, (_, at) => path.join(root, `p${at}`));
  projects.forEach((folder) => fs.mkdirSync(folder));
  assertInside(projects);
  const service = makeService(projects[0], { work: async () => "done" });
  for (const folder of projects) service.updateConfig({ repoRoot: folder });
  const instance = await startBackendServer({ port: 0, service, speech: { stop() {} }, voice: { stop() {} } });
  t.after(() => instance.close());
  const send = async (repoRoot, headers = {}) => {
    const response = await fetch(`${instance.url}/api/chat/send`, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ message: "go", repoRoot, model: "codex:gpt-5.4" }),
    });
    return { status: response.status, body: await response.json() };
  };
  const oldest = await send(projects[0]);
  assert.equal(oldest.status, 200, JSON.stringify(oldest.body).slice(0, 200));
  assert.equal((await send(path.join(root, "gone"))).status, 400, "a folder that isn't there");
  assert.equal(fs.existsSync(path.join(root, "gone")), false, "is not created");
  const phone = await send(projects[1], { "X-PocketAI-Relay-Device": "phone-1" });
  assert.match(String(phone.body.detail), /Add this folder on the desktop first/);
});
