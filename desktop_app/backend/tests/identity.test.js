"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { APP_ID, ICON_FILE, beCortex } = require("../../electron/identity");

function start(t, { isPackaged = false, id = APP_ID } = {}) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-identity-"));
  t.after(() => fs.rmSync(appData, { recursive: true, force: true }));
  const menu = path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
  fs.mkdirSync(menu, { recursive: true });
  const theirs = path.join(menu, "Electron.lnk");
  const seen = { paths: { userData: path.join(appData, "Electron"), appData }, links: [] };
  const app = {
    isPackaged,
    getPath: (name) => seen.paths[name],
    setName: (name) => { seen.name = name; seen.paths.userData = path.join(appData, name); },
    setPath: (name, value) => { seen.paths[name] = value; },
    setAppUserModelId: (value) => { seen.id = value; },
    setToastActivatorCLSID: (value) => { seen.clicks = value; },
    whenReady: () => Promise.resolve(),
  };
  const shell = { writeShortcutLink: (...args) => { seen.links.push(args); return true; }, readShortcutLink: () => ({ appUserModelId: id }) };
  beCortex({ app, shell, Notification: { isSupported: () => { fs.writeFileSync(theirs, ""); return true; } }, main: path.join("C:/cortex", "electron", "main.js"), platform: "win32" });
  return { seen, menu, theirs, appData };
}

test("Windows is told the name Cortex, and the window's data stays where it was", async (t) => {
  const { seen, menu, theirs, appData } = start(t);
  assert.equal(seen.name, "Cortex");
  assert.equal(seen.paths.userData, path.join(appData, "Electron"));
  assert.equal(seen.id, APP_ID);
  const [[file, how, link]] = seen.links;
  assert.deepEqual([file, how], [path.join(menu, "Cortex.lnk"), "create"]);
  assert.equal(link.appUserModelId, APP_ID);
  assert.equal(link.toastActivatorClsid, seen.clicks);
  assert.ok(fs.existsSync(ICON_FILE));
  await Promise.resolve();
  assert.ok(fs.existsSync(theirs), "Electron adds its own entry");
  t.mock.timers.tick(500);
  assert.ok(!fs.existsSync(theirs), "which would win over ours");
});

test("another app's Electron entry stays", async (t) => {
  const { theirs } = start(t, { id: "someone.else" });
  await Promise.resolve();
  t.mock.timers.tick(500 * 30);
  assert.ok(fs.existsSync(theirs));
});

test("an installed Cortex leaves the Start menu to its installer", async (t) => {
  const { seen, theirs } = start(t, { isPackaged: true });
  await Promise.resolve();
  assert.deepEqual(seen.links, []);
  assert.ok(!fs.existsSync(theirs));
});
