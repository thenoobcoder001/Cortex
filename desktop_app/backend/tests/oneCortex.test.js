"use strict";

// Two copies of Cortex: on the same chats, or on the same port. Windows lets
// one program listen on 0.0.0.0 and another on 127.0.0.1 with the same port,
// and a window can then talk to the other copy's backend.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { startBackendServer } = require("../server");
const { loadMain } = require("./support/fakeElectron");
const { makeService, tempProject, until } = require("./support/sandbox");

test("a test starts without the settings an earlier process with its number left", () => {
  const { AppConfigStore } = require("../configStore");
  const { path: file } = new AppConfigStore();
  assert.match(path.basename(path.dirname(file)), new RegExp(`^cortex-test-${process.pid}-\\d+$`));
});

test("the backend won't share a port that another program answers on", async (t) => {
  const other = http.createServer((_request, response) => response.end("another Cortex"));
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  t.after(() => other.close());
  const { port } = other.address();
  const service = makeService(tempProject(t));
  // 127.0.0.2 stands in for 0.0.0.0: also a different address of this PC, but
  // nothing outside it can connect.
  const start = startBackendServer({ host: "127.0.0.2", port, service, speech: { stop() {} }, voice: { stop() {} } });
  await assert.rejects(start.then((instance) => instance.close()), { code: "EADDRINUSE" });
});

test("a second start brings the first window back and starts nothing", async (t) => {
  const reply = ({ payload }, answer) => answer({ url: `http://${payload.host}:9612` });
  const said = t.mock.method(console, "log", () => {});
  const second = loadMain(t, { onMessage: reply, firstInstance: false });
  second.app.becomeReady();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(second.workers.length, 0, "no second backend");
  assert.equal(second.app.windows.length, 0);
  assert.equal(second.app.exits, 1);
  assert.match(String(said.mock.calls[0]?.arguments[0]), /already open/, "and says why, for whoever ran npm start");
  t.mock.restoreAll();

  const first = loadMain(t, { onMessage: reply });
  first.app.becomeReady();
  const window = await until(() => first.app.windows[0], "the window");
  first.app.emit("second-instance");
  assert.deepEqual(window.calls.filter((name) => name !== "loadFile"), ["restore", "show", "focus"]);
});
