"use strict";

// Loads electron/main.js and electron/backend-worker.js in plain Node with
// everything that opens a window, starts a process or listens replaced.

const childProcess = require("node:child_process");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const electronDir = path.join(__dirname, "..", "..", "..", "electron");

function withModules(stubs, load) {
  const original = Module._load;
  Module._load = function fakeLoad(request, ...rest) {
    return Object.hasOwn(stubs, request) ? stubs[request] : original.call(this, request, ...rest);
  };
  try {
    return load();
  } finally {
    Module._load = original;
  }
}

// main.js checks for updates by timers that would keep the test running.
for (const name of ["setTimeout", "setInterval"]) {
  const real = globalThis[name];
  globalThis[name] = (run, ms, ...rest) => {
    const timer = real(run, ms, ...rest);
    return ms >= 10_000 && ms !== 15_000 ? timer.unref() : timer;
  };
}

// `onMessage(message, reply)` plays the backend worker: reply(result) or
// reply(null, "error"); not replying at all is a hang.
function loadMain(t, { onMessage, firstInstance = true, notices = false } = {}) {
  const handlers = new Map();
  const sent = [];
  const workers = [];
  const app = Object.assign(new EventEmitter(), {
    isPackaged: false, quits: 0, exits: 0, windows: [], icons: [], notices: [], openedOutside: [], asked: [], errorBoxes: [],
    disableHardwareAcceleration() {}, setAppUserModelId() {}, setName() {}, setPath() {}, getPath: () => os.tmpdir(), getVersion: () => "0", whenReady: () => app.ready,
    requestSingleInstanceLock: () => firstInstance,
    relaunches: 0, relaunch() { app.relaunches += 1; },
    quit() { app.quits += 1; const event = { prevented: false, preventDefault() { this.prevented = true; } }; app.emit("before-quit", event); app.lastQuitPrevented = event.prevented; },
    exit() { app.exits += 1; },
  });
  app.ready = new Promise((resolve) => { app.becomeReady = resolve; });
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { send() {}, reload: () => { this.calls.push("reload"); }, setWindowOpenHandler(handler) { this.openHandler = handler; } });
      this.calls = [];
      app.windows.push(this);
      for (const name of ["loadURL", "loadFile", "restore", "show", "showInactive", "focus", "hide", "destroy", "flashFrame"]) this[name] = () => { this.calls.push(name); };
    }

    isMinimized() { return true; }
    isDestroyed() { return this.calls.includes("destroy"); }
    isVisible() { return this.calls.findLast((name) => ["show", "showInactive", "hide"].includes(name)) !== "hide"; }
    // The X of the window; true when it stays open.
    pressClose() { const event = { prevented: false, preventDefault() { this.prevented = true; } }; this.emit("close", event); return event.prevented; }
    isFocused() { return true; }
  }
  // The icon by the clock: `icons` are those there now, `menu` what a right click shows.
  class Tray extends EventEmitter {
    constructor() { super(); app.icons.push(this); }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu; }
    destroy() { app.icons.splice(app.icons.indexOf(this), 1); }
  }
  class Notification extends EventEmitter {
    static isSupported() { return notices; }
    constructor(options) { super(); Object.assign(this, options); }
    show() { app.notices.push(this); }
    close() { app.notices.splice(app.notices.indexOf(this), 1); }
  }
  const session = { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } };
  const electron = {
    app, nativeImage: { createFromPath: () => ({ isEmpty: () => false }) }, BrowserWindow, Tray, Menu: { buildFromTemplate: (items) => items }, session, shell: { openExternal: async (url) => { app.openedOutside.push(url); } }, dialog: { showErrorBox: (title, text) => { app.errorBoxes.push(`${title}: ${text}`); }, showMessageBox: (options) => new Promise((resolve) => { app.asked.push({ ...options, answer: (response) => resolve({ response }) }); }) }, Notification,
    powerSaveBlocker: { start: () => 1, stop() {} },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: (name, handler) => handlers.set(name, handler) },
  };
  const autoUpdater = Object.assign(new EventEmitter(), { checkForUpdates: async () => {}, installs: 0, quitAndInstall() { autoUpdater.installs += 1; app.quit(); } });
  t.mock.method(childProcess, "fork", () => {
    const worker = Object.assign(new EventEmitter(), { killed: false, kill() { worker.killed = true; setImmediate(() => worker.emit("exit", null)); } });
    worker.send = (message) => {
      sent.push(message);
      const reply = (result, error) => setImmediate(() => worker.emit("message", { id: message.id, ok: !error, result, error }));
      onMessage(message, reply, worker);
    };
    workers.push(worker);
    return worker;
  });
  for (const name of ["uncaughtException", "unhandledRejection"]) {
    const before = process.listeners(name);
    t.after(() => process.listeners(name).filter((one) => !before.includes(one)).forEach((one) => process.off(name, one)));
  }
  const file = path.join(electronDir, "main.js");
  delete require.cache[file];
  // The updater is only loaded when it is needed, so its stand-in stays.
  const updaterFile = require.resolve("electron-updater");
  const realUpdater = require.cache[updaterFile];
  require.cache[updaterFile] = { id: updaterFile, loaded: true, exports: { autoUpdater } };
  t.after(() => { if (realUpdater) require.cache[updaterFile] = realUpdater; else delete require.cache[updaterFile]; });
  withModules({ electron }, () => require(file));
  return { app, autoUpdater, handlers, sent, workers, invoke: (name, payload) => handlers.get(name)({}, payload) };
}

// The worker with a stand-in for ../backend/server. `send(type, payload)`
// resolves to the worker's answer.
function loadWorker(t, server) {
  const file = path.join(electronDir, "backend-worker.js");
  delete require.cache[file];
  const before = { message: process.listeners("message"), disconnect: process.listeners("disconnect"), send: process.send };
  const waiting = new Map();
  process.send = (answer) => { waiting.get(answer.id)?.(answer); };
  withModules({ "../backend/server": server }, () => require(file));
  t.after(() => {
    process.send = before.send;
    for (const name of ["message", "disconnect"]) process.listeners(name).filter((one) => !before[name].includes(one)).forEach((one) => process.off(name, one));
  });
  let id = 0;
  const listeners = process.listeners("message").filter((one) => !before.message.includes(one));
  return (type, payload = {}) => new Promise((resolve) => {
    const message = { id: ++id, type, payload };
    waiting.set(message.id, resolve);
    listeners.forEach((listener) => listener(message));
  });
}

module.exports = { loadMain, loadWorker };
