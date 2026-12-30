"use strict";

// config.json has several writers: the main process, the session service and
// the pairing routes. Each holds its own copy, and saving one used to write
// back every old value in it.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { AppConfigStore } = require("../configStore");
const cortexRoutes = require("../routes/cortex");
const { assertInside, makeService, tempProject } = require("./support/sandbox");

const onDisk = () => JSON.parse(fs.readFileSync(new AppConfigStore().path, "utf8"));

function start(t, before = {}) {
  const file = new AppConfigStore().path;
  assertInside(file);
  fs.rmSync(file, { force: true });
  const config = AppConfigStore.load();
  Object.assign(config, before);
  config.save();
  return makeService(tempProject(t));
}

const relay = { approveDevice() {}, removeDevice() {}, clearSession() {}, disconnect() {}, status: () => ({}), pendingDevices: () => [] };
async function pairing(pathname, body) {
  let answer = null;
  await cortexRoutes.handle({ method: "POST", pathname, body, isLocal: true, relay, port: 1, reply: (status, payload) => { answer = { status, payload }; }, fail: (error) => { throw error; } });
  assert.equal(answer.status, 200);
}

test("a phone link saved by the main process survives the next settings save", (t) => {
  const service = start(t);
  // The main process writes the file itself, so do the same.
  fs.writeFileSync(service.config.path, JSON.stringify({ ...onDisk(), cortex_token: "LINK", cortex_device_id: "desk" }));
  assert.equal(onDisk().cortex_token, "LINK");

  service.updateConfig({ assistantMemory: "Be brief." });
  assert.equal(onDisk().cortex_token, "LINK");
  assert.equal(onDisk().cortex_device_id, "desk");
  assert.equal(onDisk().assistant_memory, "Be brief.");
});

test("an approved phone stays approved and a removed phone stays removed", async (t) => {
  const service = start(t);
  await pairing("/api/cortex/approve-device", { deviceId: "phone-1" });
  service.persistConfig();
  assert.deepEqual(onDisk().approved_device_ids, ["phone-1"]);

  await pairing("/api/cortex/remove-device", { deviceId: "phone-1" });
  service.persistConfig();
  assert.deepEqual(onDisk().approved_device_ids, [], "removing a phone must hold");

  const config = AppConfigStore.load();
  config.cortexToken = "LINK";
  config.save();
  service.persistConfig();
  await pairing("/api/cortex/disconnect", {});
  service.persistConfig();
  assert.equal(onDisk().cortex_token, "", "signing out must hold");
});

test("remote access switched off stays off when the backend saves", (t) => {
  const service = start(t, { remoteAccessEnabled: true });
  const main = AppConfigStore.load();
  main.remoteAccessEnabled = false;
  main.save();
  service.persistConfig();
  assert.equal(onDisk().remote_access_enabled, false);
});

test("deleting the settings also forgets the phone link, and it stays forgotten", (t) => {
  const service = start(t, { cortexToken: "LINK", cortexReconnectSecret: "s", approvedDeviceIds: ["phone-1"] });
  const before = onDisk().mobile_token;
  service.deleteSettingsFile();
  AppConfigStore.load(); // the next request writes a new file
  service.persistConfig();
  const now = onDisk();
  assert.deepEqual([now.cortex_token, now.cortex_reconnect_secret, now.approved_device_ids], ["", "", []]);
  assert.ok(now.mobile_token && now.mobile_token !== before, "phones get a new token");
  assert.ok(now.relay_hmac_secret);
});

test("a damaged settings file is kept aside, not silently replaced", (t) => {
  start(t, { assistantMemory: "Keep me." });
  const file = new AppConfigStore().path;
  const damaged = fs.readFileSync(file, "utf8").slice(0, 200);
  fs.writeFileSync(file, damaged);
  AppConfigStore.load().save();
  assert.equal(fs.readFileSync(`${file}.damaged`, "utf8"), damaged);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp")), []);
});

test("every setting is read back as it was saved", (t) => {
  const other = { notifyWhenAway: false, keepInTray: true, defaultEffort: "high", contextCarryMessages: 7 };
  const service = start(t, other);
  service.persistConfig();
  fs.utimesSync(service.config.path, new Date(), new Date(Date.now() + 5000)); // not from the cache
  const saved = AppConfigStore.load();
  assert.deepEqual(Object.fromEntries(Object.keys(other).map((key) => [key, saved[key]])), other);
});
