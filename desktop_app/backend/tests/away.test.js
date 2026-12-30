"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { noticeFor, trayIcon } = require("../../electron/away");
const { ApprovalRegistry } = require("../approvalRegistry");
const { AppConfigStore } = require("../configStore");
const { loadMain, loadWorker } = require("./support/fakeElectron");
const { until } = require("./support/sandbox");
const { loadWeb } = require("./support/webModule");

const win = (more = {}) => ({ isVisible: () => true, isMinimized: () => false, isFocused: () => true, ...more });
const yes = () => true;
const no = () => false;
const APPROVAL = { event: "approval", chatId: "a", repoRoot: "/w/shop", title: "Fix the login" };

test("notices come only while Cortex is not in front, and a minimised window is not", () => {
  const on = { notifyWhenAway: true };
  assert.equal(noticeFor(APPROVAL, win(), on), null);
  assert.ok(noticeFor(APPROVAL, win({ isMinimized: yes }), on), "minimised, though it says it is focused");
  assert.ok(noticeFor(APPROVAL, win({ isVisible: no }), on));
  assert.ok(noticeFor(APPROVAL, win({ isFocused: no }), on));
  assert.equal(noticeFor(APPROVAL, win({ isFocused: no }), { notifyWhenAway: false }), null);
});

test("a notice says what happened in which chat and has nothing to approve with", () => {
  const away = (msg) => noticeFor(msg, win({ isFocused: no }), { notifyWhenAway: true });
  assert.deepEqual(away(APPROVAL), { title: "Cortex needs your approval", body: "Fix the login" });
  assert.equal(away({ event: "turn-end", ok: true }).title, "Chat finished");
  assert.equal(away({ event: "turn-end", ok: false }).title, "Chat stopped with an error");
});

test("notices are on and the tray is off until changed, and the choice is kept", (t) => {
  const config = AppConfigStore.load(); // a folder of its own under test, see platform.js
  t.after(() => config.deleteFile());
  assert.deepEqual([config.notifyWhenAway, config.keepInTray], [true, false]);
  Object.assign(config, { notifyWhenAway: false, keepInTray: true }).save();
  const saved = AppConfigStore.load();
  assert.deepEqual([saved.notifyWhenAway, saved.keepInTray], [false, true]);
});

async function settings(t, config, more = {}) {
  const { default: SettingsPage } = await loadWeb(t, "/src/SettingsPage.jsx");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(SettingsPage, { config, activeSection: "general", uiPrefs: {}, ...more }));
}

test("Settings has the group When I'm away", async (t) => {
  const html = await settings(t, { notifyWhenAway: true });
  assert.match(html, /When I&#x27;m away/);
  assert.match(html, /Keep running when I close the window[^]*?<option value="off" selected="">Off/);
  assert.match(html, /Tell me when a chat finishes or needs approval[^]*?<option value="on" selected="">On/);
});

test("the icon by the clock opens and quits Cortex, and is not shown without a picture", async () => {
  const [icons, done] = [[], []];
  class Tray {
    constructor() { icons.push(this); }
    setToolTip() {}
    setContextMenu(menu) { this.menu = menu; }
    on(name, run) { this[name] = run; }
    destroy() { this.gone = true; }
  }
  const make = (empty) => trayIcon({
    Tray, Menu: { buildFromTemplate: (items) => items }, loadPicture: async () => ({ isEmpty: () => empty }),
    open: () => done.push("open"), quit: () => done.push("quit"),
  });
  const tray = make(false);
  await Promise.all([tray.add(), tray.add()]);
  assert.equal(icons.length, 1);
  icons[0].click();
  icons[0].menu.filter((item) => item.label).forEach((item) => item.click());
  assert.deepEqual(icons[0].menu.map((item) => item.label), ["Open Cortex", undefined, "Quit Cortex"]);
  assert.deepEqual(done, ["open", "open", "quit"]);
  tray.remove();
  tray.remove();
  assert.equal(icons[0].gone, true);
  await assert.rejects(make(true).add(), /picture/);
});

test("Settings has one switch that lets phones connect directly, off by default", async (t) => {
  assert.equal(new AppConfigStore().remoteAccessEnabled, false);
  const html = await settings(t, {}, { activeSection: "connections", remoteAccessEnabledDraft: false, localNetworkUrls: [], tailscaleUrls: [], remoteAccessUrls: [] });
  assert.match(html, /Let phones connect directly[^]*?<option value="disabled" selected="">Off/);
  assert.equal(html.split('value="enabled"').length - 1, 1);
  assert.doesNotMatch(html, /Network exposure/);
});

test("the notice about an approval goes when it is answered, taken back or its backend is gone", async (t) => {
  // The real registry and worker on one side, the real main process on the other.
  const approvalRegistry = new ApprovalRegistry();
  const send = loadWorker(t, {
    startBackendServer: async () => ({ url: "http://127.0.0.1:9612", service: { approvalRegistry, requestRegistry: { ids: () => [] } } }),
  });
  const main = loadMain(t, { notices: true, onMessage: (_message, reply) => reply({ url: "http://127.0.0.1:9612" }) });
  const answer = process.send;
  process.send = (message) => { if (message.event) main.workers[0].emit("message", message); else answer(message); };
  main.app.becomeReady();
  await until(() => main.app.windows.length, "the window");
  await send("start", {});
  const ask = (command) => approvalRegistry.request("a", { kind: "command", toolName: "Monitor", command }).approval.id;
  const shown = () => main.app.notices.map((notice) => notice.title);

  const [one, two, three] = ["one", "two", "three"].map(ask);
  assert.deepEqual(shown(), Array(3).fill("Cortex needs your approval"));
  approvalRegistry.withdraw(one);
  assert.equal(shown().length, 2);
  approvalRegistry.respond(two, { decision: "approve" });
  assert.equal(shown().length, 1);
  main.workers[0].emit("exit", 1);
  assert.deepEqual(shown(), []);
  approvalRegistry.respond(three, { decision: "decline" });
});
