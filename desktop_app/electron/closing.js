"use strict";

// The ways Cortex goes away besides closing its window: an update that is
// installed, and Windows signing out, restarting or shutting down. Both must
// stop the agents first and let them save and audit what they did.

const CLOSE_LIMIT_MS = 9000;

/**
 * Returns `close()`: stops the agents (`shutdown`), then the backend (`stop`),
 * whoever asks first. Everyone gets the same promise, which never rejects.
 */
function createClose({ begin, shutdown, stop, limitMs = CLOSE_LIMIT_MS }) {
  let closing = null;
  return () => {
    closing ||= (async () => {
      begin();
      let timer = null;
      const limit = new Promise((resolve) => { timer = setTimeout(resolve, limitMs); });
      await Promise.race([Promise.resolve().then(shutdown).catch(() => {}), limit]);
      clearTimeout(timer);
      await stop();
    })().catch(() => {});
    return closing;
  };
}

// The installer force-stops Cortex about a second after it starts, so it is
// started last. By then the backend is gone: if there is nothing to install
// after all, Cortex starts again.
async function installUpdate({ updater, isReady, close, app }) {
  if (!isReady()) throw new Error("No update has been downloaded yet.");
  await close();
  let failed = false;
  const onError = () => { failed = true; };
  updater.once("error", onError);
  try {
    updater.quitAndInstall();
  } catch {
    failed = true;
  }
  updater.removeListener("error", onError);
  if (!failed) return;
  app.relaunch();
  app.quit();
}

// Windows asks every window first. While an agent works the answer is "not
// yet": Windows then shows that Cortex is still closing, and goes on by itself
// once it has. It only waits for a window it can see, so that one stays open.
// When Windows doesn't wait, the time left is used.
function closeWithWindows(window, { isWorking, close, app }) {
  window.on("query-session-end", (event) => {
    if (!isWorking()) return;
    if (!event.reasons?.includes("critical")) event.preventDefault();
    if (!window.isVisible()) window.showInactive(); // it was only an icon by the clock
    void close().then(() => app.quit());
  });
  window.on("session-end", () => { void close(); });
}

module.exports = { createClose, installUpdate, closeWithWindows };
