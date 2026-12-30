"use strict";

// Saving settings while a chat ran could open the PC to the network by itself.
// Nothing here listens: the worker, the window and the server are stand-ins.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { AppConfigStore } = require("../configStore");
const { startBackendServer } = require("../server");
const { loadMain, loadWorker } = require("./support/fakeElectron");
const { assertInside, makeService, tempProject, until } = require("./support/sandbox");

const saved = () => JSON.parse(fs.readFileSync(new AppConfigStore().path, "utf8")).remote_access_enabled;

function save(remoteAccessEnabled) {
  const config = AppConfigStore.load();
  assertInside(config.path, config.recentRepoRoots);
  Object.assign(config, { remoteAccessEnabled, cortexToken: "" });
  config.save();
}

async function open(t, remote, restart) {
  save(remote);
  const main = loadMain(t, {
    onMessage: ({ type, payload }, reply) => (type === "restart" ? restart(reply, payload) : reply({ url: `http://${payload.host}:9612` })),
  });
  main.app.becomeReady();
  await until(() => main.app.windows.length, "the window");
  main.hosts = () => main.sent.filter((message) => message.type === "restart").map((message) => message.payload.host);
  return main;
}

test("a save that fails leaves remote access as it was", async (t) => {
  for (const [remote, wanted] of [[false, false], [false, true], [true, false], [true, true]]) {
    const main = await open(t, remote, (reply) => reply(null, 'Worker request "restart" timed out'));
    // The window saves the settings first, then asks for the switch.
    save(wanted);
    await main.invoke("desktop:set-remote-access", { enabled: wanted }).catch(() => {});
    assert.equal(saved(), remote, `was ${remote}, asked for ${wanted}`);
    if (!remote) assert.ok(!main.hosts().slice(1).includes("0.0.0.0"), "and is not restarted on the network");
    t.mock.restoreAll();
  }
});

test("saving without changing remote access restarts nothing", async (t) => {
  const main = await open(t, false, (reply) => reply({ url: "http://127.0.0.1:9612" }));
  const answer = await main.invoke("desktop:set-remote-access", { enabled: false });
  assert.equal(answer.remoteAccessEnabled, false);
  assert.deepEqual(main.hosts(), []);
  await main.invoke("desktop:set-remote-access", { enabled: true });
  assert.deepEqual(main.hosts(), ["0.0.0.0"]);
  assert.equal(saved(), true);
});

test("the backend won't restart under a running chat", async (t) => {
  const running = ["chat-1"];
  const started = [];
  const closed = [];
  const send = loadWorker(t, {
    startBackendServer: async ({ host, port }) => {
      started.push(host);
      return { url: `http://${host}:${port}`, service: { requestRegistry: { ids: () => running }, approvalRegistry: {} }, close: async () => { closed.push(host); } };
    },
  });
  await send("start", { host: "127.0.0.1", port: 9612 });
  const refused = await send("restart", { host: "0.0.0.0", port: 9612 });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /chat is still running/i);
  assert.deepEqual([started, closed], [["127.0.0.1"], []], "the running backend is left alone");
  running.length = 0;
  assert.equal((await send("restart", { host: "0.0.0.0", port: 9612 })).ok, true);
  assert.deepEqual(closed, ["127.0.0.1"]);
});

test("closing the backend doesn't wait for an open terminal view", async (t) => {
  const instance = await startBackendServer({ port: 0, service: makeService(tempProject(t)), speech: { stop() {} }, voice: { stop() {} } });
  await new Promise((resolve, reject) => {
    http.get(`${instance.url}/api/terminal/stream?chatId=x`, (response) => { response.on("error", () => {}); response.once("data", resolve); }).on("error", reject);
  });
  const done = await Promise.race([instance.close().then(() => "closed"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1500))]);
  assert.equal(done, "closed");
});
