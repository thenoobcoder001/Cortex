"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createClose, installUpdate, closeWithWindows } = require("../../electron/closing");
const { AppConfigStore } = require("../configStore");
const { loadMain } = require("./support/fakeElectron");
const { until } = require("./support/sandbox");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function cortex({ shutdownMs = 30, limitMs } = {}) {
  const log = [];
  const close = createClose({
    begin: () => log.push("begin"),
    shutdown: async () => { await wait(shutdownMs); log.push("agents stopped"); },
    stop: async () => { log.push("backend ended"); },
    limitMs,
  });
  const app = { quit: () => log.push("quit"), relaunch: () => log.push("relaunch") };
  const updater = new EventEmitter();
  updater.quitAndInstall = () => log.push("installer");
  return { log, close, app, updater };
}

test("closing stops the agents once, whoever asks, and does not wait for ever", async () => {
  const { log, close } = cortex();
  await Promise.all([close(), close()]);
  assert.deepEqual(log, ["begin", "agents stopped", "backend ended"]);
  const slow = cortex({ shutdownMs: 300, limitMs: 20 });
  await slow.close();
  assert.deepEqual(slow.log, ["begin", "backend ended"]);
  const broken = createClose({ begin: () => {}, shutdown: () => { throw new Error("no worker"); }, stop: () => { throw new Error("gone"); } });
  await broken();
});

test("an update is installed only after the agents have stopped", async () => {
  const { log, close, app, updater } = cortex();
  await installUpdate({ updater, isReady: () => true, close, app });
  assert.deepEqual(log, ["begin", "agents stopped", "backend ended", "installer"]);
  assert.equal(updater.listenerCount("error"), 0);
});

test("without a downloaded update nothing is closed; if it can't be installed Cortex opens again", async () => {
  const none = cortex();
  await assert.rejects(installUpdate({ ...none, isReady: () => false }), /No update/);
  assert.deepEqual(none.log, []);
  const bad = cortex();
  bad.updater.quitAndInstall = () => bad.updater.emit("error", new Error("No update filepath provided"));
  await installUpdate({ ...bad, isReady: () => true });
  assert.deepEqual(bad.log.slice(-2), ["relaunch", "quit"]);
});

test("Windows waits for a working agent, and only for that", async () => {
  const ask = (window, reasons) => {
    let held = false;
    window.emit("query-session-end", { reasons, preventDefault: () => { held = true; } });
    return held;
  };
  const busy = cortex();
  const window = Object.assign(new EventEmitter(), { isVisible: () => true });
  closeWithWindows(window, { ...busy, isWorking: () => true });
  assert.equal(ask(window, ["logoff"]), true);
  assert.equal(ask(window, ["logoff"]), true);
  await wait(80);
  assert.deepEqual(busy.log.slice(0, 4), ["begin", "agents stopped", "backend ended", "quit"]);

  const idle = cortex();
  const quiet = Object.assign(new EventEmitter(), { isVisible: () => true });
  closeWithWindows(quiet, { ...idle, isWorking: () => false });
  assert.equal(ask(quiet, ["shutdown"]), false);
  assert.deepEqual(idle.log, []);

  const forced = cortex();
  const urgent = Object.assign(new EventEmitter(), { isVisible: () => true });
  closeWithWindows(urgent, { ...forced, isWorking: () => true });
  assert.equal(ask(urgent, ["critical"]), false);
  urgent.emit("session-end", {});
  assert.deepEqual(forced.log, ["begin"], "starts at once, once");
});

const signOut = (window, reasons = ["logoff"]) => {
  const event = { reasons, held: false, preventDefault() { this.held = true; } };
  window.emit("query-session-end", event);
  return event.held;
};

// Each way is run in the real main process; the last ones with Cortex hidden behind its icon.
const ways = {
  "the X of the window": ({ app, window }) => { window.pressClose(); window.destroy(); app.emit("window-all-closed"); },
  "Quit on the icon": ({ app }) => app.icons[0].menu.at(-1).click(),
  "an update": ({ invoke }) => invoke("updater:install"),
  "Windows signing out": ({ window }) => { assert.equal(signOut(window), true); },
  "Quit on the icon, hidden": ({ app, window }) => { window.hide(); app.icons[0].menu.at(-1).click(); },
  "Windows signing out, hidden": ({ window }) => {
    window.hide();
    assert.equal(signOut(window), true, "Windows waits");
    assert.equal(window.isVisible(), true, "which it does only for a window it can see");
  },
  "everything at once": ({ app, window, invoke }) => {
    signOut(window);
    app.quit();
    window.emit("session-end", {});
    window.emit("closed");
    app.emit("window-all-closed");
    return invoke("updater:install");
  },
};

for (const [name, leave] of Object.entries(ways)) {
  test(`one clean closing, whatever the way out: ${name}`, async (t) => {
    const config = AppConfigStore.load();
    config.keepInTray = name !== "the X of the window";
    config.save();
    let finish = null;
    const main = loadMain(t, {
      onMessage: ({ type }, reply) => { if (type === "shutdown") finish = () => reply({}); else reply({ url: "http://127.0.0.1:9612" }); },
    });
    const { app, workers, sent, autoUpdater } = main;
    app.becomeReady();
    const window = await until(() => app.windows[0], "the window");
    await until(() => sent.length, "the backend's start");
    await wait(30);
    workers[0].emit("message", { event: "activity", running: 1 });
    await main.invoke("updater:check");
    autoUpdater.emit("update-downloaded", { version: "9" });
    if (config.keepInTray) {
      window.pressClose();
      await until(() => app.icons.length, "the icon");
      window.show();
    }
    const left = leave({ ...main, window });
    await until(() => finish, "the agents being told");
    await wait(30);
    assert.equal(workers[0].killed, false, "the backend is left alone until its agents have stopped");
    assert.deepEqual([app.icons.length, autoUpdater.installs], [0, 0]);
    finish();
    await left;
    await until(() => app.quits && !app.lastQuitPrevented, "Cortex to go");
    await wait(30);
    assert.equal(sent.filter(({ type }) => type === "shutdown").length, 1);
    assert.deepEqual([workers.length, workers[0].killed, app.lastQuitPrevented, app.asked.length], [1, true, false, 0]);
    assert.equal(autoUpdater.installs, name === "an update" || name === "everything at once" ? 1 : 0);
  });
}

test("closing from \"the background part has stopped\" has nothing left to wait for", async (t) => {
  const { app, workers, sent } = loadMain(t, { onMessage: (_message, reply) => reply({ url: "http://127.0.0.1:9612" }) });
  app.becomeReady();
  const window = await until(() => app.windows[0], "the window");
  await until(() => sent.length, "the backend's start");
  await wait(30);
  workers[0].emit("message", { event: "activity", running: 1 });
  workers[0].emit("exit", 1);
  assert.equal(signOut(window), false, "no agent works any more, so Windows needn't wait");
  (await until(() => app.asked[0], "the question")).answer(1);
  await until(() => app.quits, "Cortex to go");
  assert.deepEqual([app.lastQuitPrevented, workers.length, sent.some(({ type }) => type === "shutdown")], [false, 1, false]);
});
