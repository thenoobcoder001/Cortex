"use strict";

// The backend can crash while the window stays open. The window then looked
// alive with nothing behind it.

const test = require("node:test");
const assert = require("node:assert/strict");
const { AppConfigStore } = require("../configStore");
const { loadMain } = require("./support/fakeElectron");
const { until } = require("./support/sandbox");

async function open(t, answer = ({ payload }, reply) => reply({ url: `http://${payload.host}:${payload.port === 8765 ? 9612 : payload.port}` })) {
  const main = loadMain(t, { onMessage: (...args) => answer(...args) });
  main.app.becomeReady();
  await until(() => main.app.windows.length, "the window");
  await main.invoke("desktop:get-config");
  return main;
}

test("after a crash the person is told, and can start the backend again on the same port", async (t) => {
  const main = await open(t);
  main.workers[0].emit("exit", 1);
  const question = await until(() => main.app.asked[0], "the question");
  assert.match(question.message, /has stopped/);
  assert.deepEqual(question.buttons, ["Start it again", "Close Cortex"]);
  assert.equal(main.workers.length, 1, "nothing starts by itself");
  question.answer(0);
  await until(() => main.workers.length === 2, "the new backend");
  assert.deepEqual(main.sent.at(-1).payload, { host: "127.0.0.1", port: 9612 });
  assert.equal((await main.invoke("desktop:get-config")).backendUrl, "http://127.0.0.1:9612");
  assert.ok(!main.app.windows[0].calls.includes("reload"), "typed text stays");
  assert.equal(main.app.quits, 0);
});

test("a crash while Cortex is only an icon by the clock brings the window back with the question", async (t) => {
  const load = AppConfigStore.load.bind(AppConfigStore);
  t.mock.method(AppConfigStore, "load", () => Object.assign(load(), { keepInTray: true }));
  const main = await open(t);
  const [window] = main.app.windows;
  window.pressClose();
  await until(() => !window.isVisible(), "the window to go");
  main.workers[0].emit("exit", 1);
  const question = await until(() => main.app.asked[0], "the question");
  assert.deepEqual([window.isVisible(), main.app.icons.length], [true, 0]);
  question.answer(1);
  await until(() => main.app.quits, "the quit");
  assert.equal(main.app.lastQuitPrevented, false, "nothing left to stop");
});

test("a backend that can't start again asks once more; another port reloads the window", async (t) => {
  let starts = 0;
  const main = await open(t, ({ payload }, reply, worker) => {
    starts += 1;
    if (starts === 2) worker.emit("exit", 3); // it crashes again at once
    else reply({ url: `http://${payload.host}:${9611 + starts}` });
  });
  main.workers[0].emit("exit", 1);
  (await until(() => main.app.asked[0], "the question")).answer(0);
  const again = await until(() => main.app.asked[1], "the second question");
  assert.match(again.detail, /exited unexpectedly/);
  again.answer(0);
  await until(() => main.app.windows[0].calls.includes("reload"), "the reload");
  assert.equal(main.app.asked.length, 2);
});

test("closing Cortex is the other choice, and ending the backend ourselves asks nothing", async (t) => {
  const main = await open(t);
  main.workers[0].emit("exit", 1);
  (await until(() => main.app.asked[0], "the question")).answer(1);
  await until(() => main.app.quits, "the quit");
  assert.equal(main.workers.length, 1);

  t.mock.restoreAll();
  const closed = await open(t);
  closed.app.quit();
  await until(() => closed.app.quits === 2, "the end");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(closed.app.asked, []);
});
