"use strict";

// What Cortex does while its window is not in front. Plain functions, so they
// can be tested without Electron.

// A minimised window still reports that it is focused.
function isInFront(win) {
  return win.isVisible() && !win.isMinimized() && win.isFocused();
}

// The Windows notice for something the backend reported, or null when none is
// wanted. It only brings the chat up: an approval is given on its card, never
// here, so a notice never has buttons.
function noticeFor(msg, win, { notifyWhenAway } = {}) {
  if (!notifyWhenAway || isInFront(win)) return null;
  const title = msg.event === "approval" ? "Cortex needs your approval" : msg.ok ? "Chat finished" : "Chat stopped with an error";
  return { title, body: String(msg.title || "").slice(0, 200) };
}

// The icon by the clock while the window is closed but Cortex goes on. It is the
// only way back and the only way to quit then, so without a picture for it
// `add` fails and the caller quits instead.
function trayIcon({ Tray, Menu, loadPicture, open, quit }) {
  let tray = null;
  return {
    async add() {
      const picture = await loadPicture();
      if (tray) return; // the window was closed twice
      if (picture.isEmpty()) throw new Error("No picture for the icon by the clock.");
      tray = new Tray(picture);
      tray.setToolTip("Cortex");
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: "Open Cortex", click: open },
        { type: "separator" },
        { label: "Quit Cortex", click: quit },
      ]));
      tray.on("click", open);
    },
    remove() {
      tray?.destroy();
      tray = null;
    },
  };
}

module.exports = { isInFront, noticeFor, trayIcon };
