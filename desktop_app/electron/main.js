const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, powerSaveBlocker, session, shell, Tray } = require("electron");
const { fork } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const { spawn } = require("node:child_process");
const { AppConfigStore } = require("../backend/configStore");
const { letChildrenStay } = require("../backend/agentJob");
const { getTailscaleInfo, tailscaleUrl } = require("../backend/tailscale");
const { noticeFor, trayIcon } = require("./away");
const { ICON_FILE, beCortex } = require("./identity");
const { leaveProgramFolder } = require("./startFolder");
const { createClose, installUpdate, closeWithWindows } = require("./closing");

// ── auto-updater setup ────────────────────────────────────────────────────────
// Loaded on first use: it takes longer to load than everything else here.
let _autoUpdater = null;
let _updateStatus = { state: "idle", version: null, error: null };

function _setUpdateStatus(state, version = null, error = null) {
  _updateStatus = { state, version, error };
  mainWindow?.webContents?.send("update:status", _updateStatus);
}

function updater() {
  if (_autoUpdater) return _autoUpdater;
  const { autoUpdater } = require("electron-updater");
  _autoUpdater = autoUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("checking-for-update",    () => _setUpdateStatus("checking"));
  autoUpdater.on("update-not-available",   () => _setUpdateStatus("up-to-date"));
  autoUpdater.on("update-available",       (info) => _setUpdateStatus("available", info.version));
  autoUpdater.on("download-progress",      (p) => _setUpdateStatus("downloading", String(Math.round(p.percent)) + "%"));
  autoUpdater.on("update-downloaded",      (info) => _setUpdateStatus("ready", info.version));
  autoUpdater.on("error",                  (err) => _setUpdateStatus("error", null, String(err.message || err)));
  return autoUpdater;
}

// ── Backend worker (child_process.fork) ──────────────────────────────────────
// The HTTP backend runs in its own Node process (Electron runs the fork with
// ELECTRON_RUN_AS_NODE) so its event loop never competes
// with Electron's main-process Win32 message pump ("Not Responding").
let _worker = null;
let _msgId = 0;
const _pending = new Map();

function workerSend(type, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!_worker) {
      reject(new Error("Backend worker is not running"));
      return;
    }
    const id = ++_msgId;
    const timer = setTimeout(() => {
      _pending.delete(id);
      reject(new Error(`Worker request "${type}" timed out`));
    }, 15_000);
    _pending.set(id, { resolve, reject, timer });
    _worker.send({ id, type, payload });
  });
}

function spawnWorker() {
  if (_worker) {
    _worker.kill();
    _worker = null;
  }
  const worker = fork(path.join(__dirname, "backend-worker.js"), [], {
    stdio: "inherit",
  });
  _worker = worker;
  _worker.on("message", (msg) => {
    if (msg.event) {
      onBackendEvent(msg);
      return;
    }
    const pending = _pending.get(msg.id);
    if (pending) {
      clearTimeout(pending.timer);
      _pending.delete(msg.id);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error));
    }
  });
  _worker.on("exit", (code) => {
    logDesktopLaunch("backend.worker.exit", { code });
    if (_worker !== worker) return; // ended by us
    _worker = null;
    // Clear all pending requests
    for (const [id, { reject, timer }] of _pending) {
      clearTimeout(timer);
      reject(new Error("Backend worker exited unexpectedly"));
      _pending.delete(id);
    }
    agentsRunning = 0;
    keepAwake(false);
    [...approvalNotices.keys()].forEach(closeApprovalNotice);
    // During the start and while closing, whoever waits for it says so.
    if (!backendUrl || quitting) return;
    const before = backendUrl;
    backendUrl = null;
    backendStarting = offerNewBackend(before);
  });
}

// Without its backend the window looks alive, but nothing in it works.
async function offerNewBackend(before, problem = "") {
  // Behind the icon by the clock nobody would know what stopped.
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) showWindow();
  const { response } = await dialog.showMessageBox({
    type: "error",
    title: "Cortex",
    message: problem ? "Cortex could not start its background part again" : "The background part of Cortex has stopped",
    detail: `${problem ? `${problem}\n\n` : ""}Nothing you send or click in Cortex works until it runs again. Agents that were working have lost Cortex; `
      + "their last replies may be cut short, and the audit trail will say which runs were cut off. Text you have typed stays.",
    buttons: ["Start it again", "Close Cortex"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (quitting) return;
  if (response === 1) {
    app.quit();
    return;
  }
  try {
    // The same port, so that the window and phones find it where it was.
    await startBackend(backendPort);
    if (backendUrl !== before) mainWindow?.webContents.reload();
  } catch (error) {
    await offerNewBackend(before, String(error?.message || error));
  }
}

// ── What the agents are doing, as the backend reports it ─────────────────────
let quitting = false;
let agentsRunning = 0;
let awakeId = null;

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  tray.remove();
}

const tray = trayIcon({
  Tray, Menu, open: showWindow, quit: () => app.quit(),
  loadPicture: async () => nativeImage.createFromPath(ICON_FILE),
});
let toldAboutTray = false;

// Closing the window with "Keep running" on: the agents and a linked phone go
// on, but nothing listens to the microphone without a window that says so.
async function closeToTray() {
  try {
    await tray.add();
  } catch (error) {
    logDesktopLaunch("tray.error", { message: String(error?.message || error) });
    app.quit();
    return;
  }
  if (quitting) return;
  mainWindow.webContents.send("desktop:to-tray");
  mainWindow.hide();
  // Windows may tuck a new icon away, so say once where Cortex went.
  if (toldAboutTray || !Notification.isSupported()) return;
  toldAboutTray = true;
  const notice = new Notification({ title: "Cortex is still running", body: "Open or quit it from its icon by the clock." });
  notice.on("click", showWindow);
  notice.show();
}

// The PC stays awake only while an agent works. The screen may still turn off.
function keepAwake(wanted) {
  if (wanted && awakeId === null) awakeId = powerSaveBlocker.start("prevent-app-suspension");
  else if (!wanted && awakeId !== null) {
    powerSaveBlocker.stop(awakeId);
    awakeId = null;
  }
}

// Notices of approvals that still wait: one that was answered or taken back
// must not stay in the corner of the screen.
const approvalNotices = new Map();

function closeApprovalNotice(id) {
  approvalNotices.get(id)?.close();
  approvalNotices.delete(id);
}

function onBackendEvent(msg) {
  if (msg.event === "approval-settled") {
    closeApprovalNotice(msg.approvalId);
    return;
  }
  if (msg.event === "left-running") {
    letChildrenStay(_worker);
    return;
  }
  if (msg.event === "activity") {
    agentsRunning = msg.running;
    keepAwake(msg.running > 0);
    return;
  }
  if (quitting || !mainWindow || mainWindow.isDestroyed() || !Notification.isSupported()) return;
  const wanted = noticeFor(msg, mainWindow, AppConfigStore.load());
  if (!wanted) return;
  const notice = new Notification(wanted);
  notice.on("click", () => {
    showWindow();
    mainWindow?.webContents.send("desktop:open-chat", { chatId: msg.chatId, repoRoot: msg.repoRoot });
  });
  notice.show();
  if (msg.event !== "approval") return;
  approvalNotices.set(msg.approvalId, notice); // also keeps it from being cleaned up
  mainWindow.flashFrame(true);
}

let backendUrl = null;
let backendStarting = null; // settles when the backend answers
let mainWindow = null;
let backendPort = 8765;
let remoteAccessEnabled = false;
const desktopLogDir = path.join(os.homedir(), ".cortex", "logs");
const desktopLaunchLogPath = path.join(desktopLogDir, "desktop-launch.log");
const EXTERNAL_EDITORS = {
  vscode:         { command: "code",         label: "VS Code" },
  visualstudio:   { command: "devenv",       label: "Visual Studio" },
  cursor:         { command: "cursor",       label: "Cursor" },
  antigravity:    { command: "antigravity",  label: "Antigravity" },
  fileexplorer: {
    label: "File Explorer",
    command: process.platform === "win32" ? "explorer"
           : process.platform === "darwin" ? "open"
           : "xdg-open",
  },
  terminal: {
    label: "Terminal",
    command: process.platform === "win32" ? "wt"
           : process.platform === "darwin" ? "open"
           : "x-terminal-emulator",
    terminalArgs: process.platform === "darwin" ? ["-a", "Terminal"] : [],
  },
};

function resolveRendererEntry() {
  if (process.env.ELECTRON_RENDERER_URL) {
    return { kind: "url", value: process.env.ELECTRON_RENDERER_URL };
  }
  return {
    kind: "file",
    value: path.join(__dirname, "..", "web", "dist", "index.html"),
  };
}

function loadRemoteAccessPreference() {
  return Boolean(AppConfigStore.load().remoteAccessEnabled);
}

function listRemoteAccessUrls() {
  if (!remoteAccessEnabled || !backendPort) {
    return [];
  }
  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses || []) {
      if (address.internal || address.family !== "IPv4") {
        continue;
      }
      urls.push({
        label: /^tailscale/i.test(name) || String(address.address).startsWith("100.")
          ? `Tailscale (${address.address})`
          : `${name} (${address.address})`,
        url: `http://${address.address}:${backendPort}`,
      });
    }
  }
  return urls;
}

function desktopConfigPayload() {
  return {
    backendUrl,
    remoteAccessEnabled,
    remoteAccessUrls: listRemoteAccessUrls(),
  };
}

function getNetworkUrl(port, tailscale = false) {
  const interfaces = os.networkInterfaces();
  for (const addrs of Object.values(interfaces || {})) {
    for (const addr of addrs || []) {
      if (addr.internal || addr.family !== "IPv4") continue;
      const isTailscale = addr.address.startsWith("100.");
      if (tailscale === isTailscale) return `http://${addr.address}:${port}`;
    }
  }
  return "";
}

// Prefer the CLI-derived Tailscale URL (MagicDNS) for relay registration,
// falling back to the interface scan above.
async function getTailscaleBackendUrl(port) {
  return tailscaleUrl(await getTailscaleInfo(), port) || getNetworkUrl(port, true);
}

async function startBackend(port = 8765) {
  remoteAccessEnabled = loadRemoteAccessPreference();
  const host = remoteAccessEnabled ? "0.0.0.0" : "127.0.0.1";
  spawnWorker();
  const result = await workerSend("start", { host, port });
  backendPort = Number(new URL(result.url).port || 8765);
  backendUrl = `http://127.0.0.1:${backendPort}`;
  // Auto-connect Cortex relay if credentials are saved
  const config = AppConfigStore.load();
  if (config.cortexToken) {
    setImmediate(async () => {
      try {
        const relayResult = await workerSend("relay:connect", {
          token:            config.cortexToken,
          deviceId:         config.cortexDeviceId         || undefined,
          reconnectSecret:  config.cortexReconnectSecret  || undefined,
          localUrl:         getNetworkUrl(backendPort, false),
          tailscaleUrl:     await getTailscaleBackendUrl(backendPort),
          localBackendPort: backendPort,
        });
        const cfg = AppConfigStore.load();
        cfg.cortexDeviceId        = relayResult.deviceId;
        cfg.cortexReconnectSecret = relayResult.reconnectSecret;
        cfg.save();
        logDesktopLaunch("cortex.relay.connected", { deviceId: relayResult.deviceId, socketId: relayResult.socketId });
      } catch (err) {
        logDesktopLaunch("cortex.relay.connect_failed", { message: String(err.message || err) });
      }
    });
  }
}

async function stopBackend() {
  if (_worker) {
    _worker.kill();
    _worker = null;
  }
  backendUrl = null;
  backendPort = 0;
}

// Every way out goes through here, once: it stops the agents and lets them save
// what they did, for at most 9 s.
let closing = false;
let closed = false;
const closeOnce = createClose({
  begin: () => {
    quitting = true;
    closing = true;
    tray.remove();
    // Ends a voice call; when Windows signs out the window is still there.
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop:to-tray");
  },
  shutdown: () => workerSend("shutdown"),
  stop: stopBackend,
});
const closeAgents = () => closeOnce().then(() => { closed = true; });

function closeCortex() {
  const done = closeAgents();
  // Gone, not hidden: a voice call would go on in a hidden window.
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
  return done;
}

async function restartBackend() {
  remoteAccessEnabled = loadRemoteAccessPreference();
  const host = remoteAccessEnabled ? "0.0.0.0" : "127.0.0.1";
  const result = await workerSend("restart", { host, port: 8765 });
  backendPort = Number(new URL(result.url).port || 8765);
  backendUrl = `http://127.0.0.1:${backendPort}`;
  return desktopConfigPayload();
}

function saveRemoteAccessPreference(enabled) {
  const config = AppConfigStore.load();
  config.remoteAccessEnabled = Boolean(enabled);
  config.save();
}

function logDesktopLaunch(event, payload = {}) {
  try {
    fs.mkdirSync(desktopLogDir, { recursive: true });
    const line = JSON.stringify({
      time: new Date().toISOString(),
      event,
      ...payload,
    });
    fs.appendFileSync(desktopLaunchLogPath, `${line}\n`, "utf8");
  } catch {
    // Ignore logging failures.
  }
}

function serializeError(error) {
  if (!error) {
    return null;
  }
  return {
    name: String(error.name || ""),
    message: String(error.message || error),
    stack: String(error.stack || ""),
  };
}

function attachWindowDiagnostics(window) {
  if (!window?.webContents) {
    return;
  }
  window.webContents.on("render-process-gone", (_event, details) => {
    logDesktopLaunch("webcontents.render-process-gone", details || {});
  });
  window.webContents.on("unresponsive", () => {
    logDesktopLaunch("webcontents.unresponsive", {});
  });
  window.webContents.on("responsive", () => {
    logDesktopLaunch("webcontents.responsive", {});
  });
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    logDesktopLaunch("webcontents.did-fail-load", {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
    });
  });
}

function launchDetached(command, args, cwd) {
  logDesktopLaunch("detached.spawn.requested", { command, args, cwd });
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      detached: true,
      shell: process.platform === "win32",
      stdio: "ignore",
    });

    let settled = false;
    child.once("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      logDesktopLaunch("detached.spawn.error", {
        command,
        args,
        cwd,
        message: String(error?.message || error),
      });
      reject(error);
    });
    child.once("spawn", () => {
      if (settled) {
        return;
      }
      settled = true;
      logDesktopLaunch("detached.spawn.started", {
        command,
        args,
        cwd,
        pid: child.pid || null,
      });
      child.unref();
      resolve();
    });
  });
}

// Electron grants every web permission unless told otherwise. The interface
// needs the microphone (voice calls) and the clipboard, and nothing else.
const ALLOWED_PERMISSIONS = new Set(["clipboard-read", "clipboard-sanitized-write"]);

function isAppUrl(url) {
  const entry = resolveRendererEntry();
  if (entry.kind === "file") return String(url || "").startsWith("file:");
  try {
    return new URL(url).origin === new URL(entry.value).origin;
  } catch {
    return false;
  }
}

function restrictPermissions(target) {
  target.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const audioOnly = permission === "media" && (details.mediaTypes || []).every((type) => type === "audio");
    callback(isAppUrl(details.requestingUrl) && (audioOnly || ALLOWED_PERMISSIONS.has(permission)));
  });
  target.setPermissionCheckHandler((_contents, permission, origin, details) => {
    const audioOnly = permission === "media" && details.mediaType !== "video";
    return isAppUrl(details.requestingUrl || origin) && (audioOnly || ALLOWED_PERMISSIONS.has(permission));
  });
}

function isAppPage(url) {
  const entry = resolveRendererEntry();
  if (entry.kind !== "file") return isAppUrl(url);
  try {
    return path.relative(fileURLToPath(new URL(url)), entry.value) === "";
  } catch {
    return false;
  }
}

// The window can open files, start editors and use the backend without a
// token, so it never shows another page: a link in a chat opens in the
// browser, and a file or link dropped on the window does nothing.
function keepToOwnPage(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!isAppPage(url)) event.preventDefault();
  });
}

const WINDOW_COLORS = { light: "#ffffff", dark: "#141414" };

function windowThemeFile() {
  return path.join(app.getPath("userData"), "window-theme");
}

function loadWindowTheme() {
  try {
    return fs.readFileSync(windowThemeFile(), "utf8") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function saveWindowTheme(theme) {
  if (theme === loadWindowTheme()) return;
  try {
    fs.writeFileSync(windowThemeFile(), theme, "utf8");
  } catch { /* only a colour */ }
}

function createWindow() {
  restrictPermissions(session.defaultSession);
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: WINDOW_COLORS[loadWindowTheme()],
    autoHideMenuBar: true,
    icon: ICON_FILE,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  closeWithWindows(mainWindow, { isWorking: () => agentsRunning > 0, close: closeAgents, app });

  keepToOwnPage(mainWindow.webContents);

  const entry = resolveRendererEntry();
  if (entry.kind === "url") {
    mainWindow.loadURL(entry.value);
  } else {
    mainWindow.loadFile(entry.value);
  }

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    // -3 is a load that a newer one replaced: a reload during the start.
    if (errorCode === -3 || !isMainFrame) return;
    dialog.showErrorBox("Cortex — Load Error", `Renderer failed to load (${errorCode}):\n${errorDescription}`);
  });
  attachWindowDiagnostics(mainWindow);
  mainWindow.on("close", (event) => {
    if (quitting || !AppConfigStore.load().keepInTray) return;
    event.preventDefault();
    void closeToTray();
  });
}

if (ipcMain) {
  // The window opens before the backend is up, so the first call waits for it.
  ipcMain.handle("desktop:get-config", async () => {
    await backendStarting;
    return desktopConfigPayload();
  });

  // The colour the next window opens with, before the page has drawn.
  ipcMain.on("desktop:theme", (_event, theme) => saveWindowTheme(theme === "dark" ? "dark" : "light"));

  ipcMain.handle("desktop:set-remote-access", async (_event, payload) => {
    const enabled = Boolean(payload?.enabled);
    // What the backend runs with now. The settings file can't tell: the window
    // has already saved the new value there.
    const before = remoteAccessEnabled;
    saveRemoteAccessPreference(enabled);
    if (enabled === before) return desktopConfigPayload();
    try {
      return await restartBackend();
    } catch (error) {
      saveRemoteAccessPreference(before);
      remoteAccessEnabled = before;
      await restartBackend().catch(() => {});
      throw error;
    }
  });

  // Since Electron 43 dialogs open in Downloads unless defaultPath is set and
  // the OS no longer remembers the last folder, so track it ourselves.
  let lastPickedRepoParent = null;
  ipcMain.handle("desktop:pick-repo", async () => {
    const result = await dialog.showOpenDialog({
      properties: ["openDirectory"],
      defaultPath: lastPickedRepoParent || os.homedir(),
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    lastPickedRepoParent = path.dirname(result.filePaths[0]);
    return result.filePaths[0];
  });

  ipcMain.handle("desktop:open-in-editor", async (_event, payload) => {
    const repoRoot = String(payload?.repoRoot || "").trim();
    const editorId = String(payload?.editor || "").trim().toLowerCase();
    const editor = EXTERNAL_EDITORS[editorId];

    if (!editor) {
      throw new Error("Unsupported editor.");
    }
    if (!repoRoot) {
      throw new Error("No project folder is selected.");
    }

    const targetPath = path.resolve(repoRoot);
    if (!fs.existsSync(targetPath)) {
      throw new Error("Selected project folder does not exist.");
    }

    try {
      const args = editorId === "terminal"
        ? (editor.terminalArgs?.length ? [...editor.terminalArgs] : [targetPath])
        : editorId === "fileexplorer" && process.platform === "win32"
          ? [targetPath]
          : [targetPath];
      await launchDetached(editor.command, args, targetPath);
      return { ok: true };
    } catch {
      throw new Error(`${editor.label} is not available. Install its CLI launcher or add it to PATH.`);
    }
  });

  ipcMain.handle("cortex:status",         () => workerSend("relay:status"));
  ipcMain.handle("cortex:refresh-status", async () => {
    const status = await workerSend("relay:status");
    if (status.state !== "connected") {
      return { ...status, verified: false };
    }
    const result = await workerSend("relay:probe");
    return { ...status, verified: true, lastProbeAt: new Date().toISOString(), probe: result };
  });

  ipcMain.handle("cortex:connect", async (_event, payload) => {
    const { token, deviceId, reconnectSecret } = payload || {};
    if (!token) throw new Error("token is required");
    const result = await workerSend("relay:connect", {
      token, deviceId, reconnectSecret,
      localUrl:         getNetworkUrl(backendPort, false),
      tailscaleUrl:     await getTailscaleBackendUrl(backendPort),
      localBackendPort: backendPort,
    });
    const config = AppConfigStore.load();
    config.cortexToken           = token;
    config.cortexDeviceId        = result.deviceId;
    config.cortexReconnectSecret = result.reconnectSecret;
    config.save();
    return result;
  });

  ipcMain.handle("cortex:disconnect", async () => {
    await workerSend("relay:disconnect");
    const config = AppConfigStore.load();
    config.cortexToken = "";
    config.cortexDeviceId = "";
    config.cortexReconnectSecret = "";
    config.save();
    return { ok: true };
  });

  // Windows slow the timers of a covered window to once a second, and people on
  // a call often look at another one. Full speed only while the call is on.
  ipcMain.on("desktop:on-call", (_event, on) => mainWindow?.webContents.setBackgroundThrottling(on !== true));

  ipcMain.handle("desktop:open-file", async (_event, payload) => {
    const filePath = String(payload?.path || "").trim();
    if (!filePath) {
      throw new Error("No file path was provided.");
    }
    const resolved = path.resolve(filePath);
    if (!fs.existsSync(resolved)) {
      throw new Error("Selected file does not exist.");
    }

    logDesktopLaunch("shell.openPath.requested", { path: resolved });
    const error = await shell.openPath(resolved);
    if (error) {
      logDesktopLaunch("shell.openPath.error", { path: resolved, message: error });
      throw new Error(error);
    }
    logDesktopLaunch("shell.openPath.started", { path: resolved });
    return { ok: true };
  });

  ipcMain.handle("updater:get-status",    () => ({ ..._updateStatus, currentVersion: app.getVersion(), packaged: app.isPackaged }));
  ipcMain.handle("updater:check",         async () => { try { await updater().checkForUpdates(); } catch (err) { _setUpdateStatus("error", null, String(err.message || err)); } return { ..._updateStatus, currentVersion: app.getVersion() }; });
  ipcMain.handle("updater:download",      () => updater().downloadUpdate());
  ipcMain.handle("updater:install",       () => installUpdate({ updater: updater(), isReady: () => _updateStatus.state === "ready", close: closeCortex, app }));
  ipcMain.handle("updater:set-feed-url",  (_event, url) => { if (url) updater().setFeedURL({ url }); return { ok: true }; });
}

if (app) {
  app.disableHardwareAcceleration();
  process.on("uncaughtException", (error) => {
    logDesktopLaunch("process.uncaughtException", { error: serializeError(error) });
  });
  process.on("unhandledRejection", (reason) => {
    logDesktopLaunch("process.unhandledRejection", {
      error: serializeError(reason instanceof Error ? reason : new Error(String(reason))),
    });
  });
  app.on("render-process-gone", (_event, webContents, details) => {
    logDesktopLaunch("app.render-process-gone", {
      details: details || {},
      url: webContents?.getURL?.() || "",
    });
  });
  app.on("child-process-gone", (_event, details) => {
    logDesktopLaunch("app.child-process-gone", details || {});
  });

  // One Cortex at a time: a second one would work on the same chats, settings
  // and audit trail. A second start shows the window that is already there.
  beCortex({ app, shell, Notification, main: __filename });
  if (!app.requestSingleInstanceLock()) {
    // `npm start` and `npm run dev` count as the same Cortex.
    console.log("Cortex is already open; its window is in front now.");
    app.exit(0);
    return;
  }
  leaveProgramFolder({ app });
  let startAgain = false;
  app.on("second-instance", () => {
    if (!quitting) showWindow();
    // Started again while the agents of the last session are being stopped.
    else if (!startAgain) {
      startAgain = true;
      app.relaunch();
    }
  });

  // Side by side with Electron's own start, which takes as long.
  backendStarting = startBackend();
  backendStarting.catch(() => {}); // reported below

  app.whenReady().then(async () => {
    createWindow();
    try {
      await backendStarting;
    } catch (err) {
      dialog.showErrorBox("Cortex — Startup Error", `Backend failed to start:\n\n${err?.message || err}`);
      app.quit();
      return;
    }

    // Check for updates 10s after launch, then every 4 hours
    setTimeout(() => {
      try { updater().checkForUpdates().catch(() => {}); } catch {}
    }, 10_000);
    setInterval(() => {
      try { updater().checkForUpdates().catch(() => {}); } catch {}
    }, 4 * 60 * 60 * 1000);
  });

  app.on("window-all-closed", () => {
    // While closing, whoever asked for it goes on when the agents have stopped.
    if (!quitting && process.platform !== "darwin") {
      app.quit();
    }
  });

  let asked = false;
  app.on("before-quit", (event) => {
    quitting = true;
    tray.remove();
    if (closed || (!_worker && !closing)) return;
    event.preventDefault();
    if (!asked) void closeCortex().then(() => app.quit());
    asked = true;
  });
} else {
  // Fallback: start backend standalone without Electron (for local testing)
  const { startBackendServer } = require("../backend/server");
  console.log("Starting backend without electron...");
  startBackendServer({ host: "127.0.0.1", port: 8765 }).then((h) => {
    console.log("Backend running at", h.url);
  });
}
