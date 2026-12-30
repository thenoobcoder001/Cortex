"use strict";

// The window may open files, start editors and use the backend without a
// token. A web page shown in it would get all of that.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { loadMain } = require("./support/fakeElectron");
const { until } = require("./support/sandbox");

const OWN = pathToFileURL(path.join(__dirname, "..", "..", "web", "dist", "index.html")).href;

test("a reload while the page still loads is no error; a page that can't load is", async (t) => {
  const main = loadMain(t, { onMessage: ({ payload }, reply) => reply({ url: `http://${payload.host}:9612` }) });
  main.app.becomeReady();
  const { webContents } = await until(() => main.app.windows[0], "the window");
  webContents.emit("did-fail-load", {}, -3, "", OWN, true); // ERR_ABORTED: the reload took over
  webContents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", "https://example.com/frame", false);
  assert.deepEqual(main.app.errorBoxes, []);
  webContents.emit("did-fail-load", {}, -6, "ERR_FILE_NOT_FOUND", OWN, true);
  assert.equal(main.app.errorBoxes.length, 1);
});

test("the window only ever shows Cortex's own page", async (t) => {
  const main = loadMain(t, { onMessage: ({ payload }, reply) => reply({ url: `http://${payload.host}:9612` }) });
  main.app.becomeReady();
  const { webContents } = await until(() => main.app.windows[0], "the window");
  const goes = (url) => {
    const event = { stopped: false, preventDefault() { this.stopped = true; } };
    webContents.emit("will-navigate", event, url);
    return !event.stopped;
  };
  for (const url of ["https://evil.example/", "http://127.0.0.1:5173/", "file:///C:/Users/me/Downloads/page.html", "file://evil.example/share/index.html", "about:blank", "not a url"]) {
    assert.equal(goes(url), false, url);
  }
  assert.equal(goes(OWN), true, "a reload");
  assert.equal(goes(`${OWN}#top`), true);

  for (const url of ["https://example.com/docs", "mailto:me@example.com", "file:///C:/Windows/notepad.exe", "ms-settings:privacy", "javascript:alert(1)"]) {
    assert.deepEqual(webContents.openHandler({ url }), { action: "deny" }, url);
  }
  assert.deepEqual(main.app.openedOutside, ["https://example.com/docs", "mailto:me@example.com"], "links open in the browser");
});
