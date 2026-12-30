"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { which } = require("../providers");
const { RequestRegistry } = require("../requestRegistry");
const { DesktopSessionService } = require("../sessionService");

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-start-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("a CLI is found in PATH, not in the current folder", { skip: process.platform !== "win32" }, (t) => {
  const dir = folder(t);
  const here = folder(t);
  fs.writeFileSync(path.join(dir, "Cortex-Fake.CMD"), "");
  fs.mkdirSync(path.join(dir, "cortex-dir.exe"));
  fs.writeFileSync(path.join(here, "cortex-local.exe"), "");
  const before = { path: process.env.PATH, cwd: process.cwd() };
  process.env.PATH = `relative;"${dir}";${before.path}`;
  process.chdir(here);
  t.after(() => { process.env.PATH = before.path; });
  try {
    assert.equal(which("cortex-fake"), path.join(dir, "Cortex-Fake.CMD"));
    assert.equal(which("cortex-fake.cmd"), path.join(dir, "Cortex-Fake.CMD"));
    assert.equal(which("cortex-dir"), null);
    assert.equal(which("cortex-local.exe"), null);
  } finally {
    process.chdir(before.cwd);
  }
});

test("the registry says when runs start and end", () => {
  const registry = new RequestRegistry();
  const seen = [];
  registry.onChange = () => seen.push(registry.ids().length);
  const run = registry.start("a");
  registry.finish("a", {});
  registry.finish("a", run);
  registry.finish("a");
  assert.deepEqual(seen, [1, 0]);
});

test("closing declines what is waiting and stops every run", async () => {
  const registry = new RequestRegistry();
  const cancelled = [];
  for (const id of ["a", "b"]) {
    const run = registry.start(id);
    registry.trackUnwind(id, new Promise((resolve) => { run.controller.signal.addEventListener("abort", () => setTimeout(resolve, 10)); }));
  }
  const service = { requestRegistry: registry, approvalRegistry: { cancelChat: (id, reason) => cancelled.push([id, reason]) } };
  assert.equal(await DesktopSessionService.prototype.stopAll.call(service), 2);
  assert.deepEqual(cancelled, [["a", "Cortex closed"], ["b", "Cortex closed"]]);
  assert.equal(registry.unwinding.size, 0);
});
