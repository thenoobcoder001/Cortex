"use strict";

// What Windows calls this app and which picture it shows for it. Started from
// the source it runs inside electron.exe, and would be "Electron".

const fs = require("node:fs");
const path = require("node:path");

const APP_ID = "com.chirag.cortex";
const NOTICE_CLICKS = "{2D336C92-9D6B-4D1E-940F-A843A782B2C3}"; // stays the same, so Windows keeps one entry for it
const ICON_FILE = path.join(__dirname, process.platform === "win32" ? "icon.ico" : "icon.png");
const LOOK_EVERY_MS = 500;
const LOOKS = 20;

function beCortex({ app, shell, Notification, main, platform = process.platform }) {
  // The folder with the window's data is named after the app: keep the one it
  // had, or saved projects and settings would seem to be gone.
  const userData = app.getPath("userData");
  app.setName("Cortex");
  app.setPath("userData", userData);
  app.setAppUserModelId(APP_ID);
  if (platform !== "win32" || app.isPackaged) return; // the installer does the rest

  // Notices carry the name and picture of the Start menu entry with this id.
  const startMenu = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  try {
    app.setToastActivatorCLSID(NOTICE_CLICKS);
    shell.writeShortcutLink(path.join(startMenu, "Cortex.lnk"), "create", {
      target: process.execPath,
      args: `"${main}"`,
      cwd: path.dirname(path.dirname(main)),
      description: "Cortex",
      icon: ICON_FILE,
      iconIndex: 0,
      appUserModelId: APP_ID,
      toastActivatorClsid: NOTICE_CLICKS,
    });
  } catch {
    return; // then Electron's own entry is better than none
  }

  // Once per start Electron adds an entry of its own with the same id, and
  // Windows would take that one's name. Have it done now, not at the first
  // notice, and take it away again.
  const theirs = path.join(startMenu, "Electron.lnk");
  void app.whenReady().then(() => {
    Notification.isSupported();
    let looks = 0;
    const timer = setInterval(() => {
      looks += 1;
      let gone = false;
      try {
        if (fs.existsSync(theirs) && shell.readShortcutLink(theirs).appUserModelId === APP_ID) {
          fs.unlinkSync(theirs);
          gone = true;
        }
      } catch { /* still being written */ }
      if (gone || looks >= LOOKS) clearInterval(timer);
    }, LOOK_EVERY_MS);
    timer.unref?.();
  });
}

module.exports = { APP_ID, ICON_FILE, beCortex };
