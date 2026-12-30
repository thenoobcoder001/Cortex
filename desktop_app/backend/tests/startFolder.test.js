"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { leaveProgramFolder } = require("../../electron/startFolder");

function start(t, { cwd, isPackaged = true }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-start-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const places = { exe: path.join(home, "Programs", "Cortex", "Cortex.exe"), documents: path.join(home, "Documents") };
  let went = "";
  const app = { isPackaged, getPath: (name) => places[name] };
  const folder = leaveProgramFolder({ app, cwd: cwd(home), chdir: (to) => { went = to; }, windows: path.join(home, "Windows") });
  return { home, folder, went, own: path.join(home, "Documents", "Cortex") };
}

for (const [name, cwd] of [
  ["the program's folder", (home) => path.join(home, "Programs", "Cortex")],
  ["the folder of Windows", (home) => path.join(home, "Windows", "System32")],
  ["the root of the disk", (home) => path.parse(home).root],
]) {
  test(`an installed Cortex started in ${name} works in Documents`, (t) => {
    const { folder, went, own } = start(t, { cwd });
    assert.equal(folder, own);
    assert.equal(went, own);
    assert.ok(fs.statSync(own).isDirectory());
  });
}

test("a project folder it is started in stays, also one beside the program", (t) => {
  for (const cwd of [(home) => path.join(home, "site"), (home) => path.join(home, "Programs", "Cortex-site")]) {
    const { home, folder, went, own } = start(t, { cwd });
    assert.equal(folder, cwd(home));
    assert.equal(went, "");
    assert.ok(!fs.existsSync(own));
  }
});

test("run from the source it stays where it is", (t) => {
  const { home, folder } = start(t, { cwd: (home) => path.join(home, "Programs", "Cortex"), isPackaged: false });
  assert.equal(folder, path.join(home, "Programs", "Cortex"));
});
