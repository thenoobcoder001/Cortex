"use strict";

// "Remove" on a linked phone. The phone still holds the signing secret and the
// direct token, and a valid signature approves an unknown device, so removing
// the id alone let the phone straight back in.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { AppConfigStore } = require("../configStore");
const { CortexRelayClient } = require("../cortexRelay");
const { isAuthorized, relayConnect, relayDisconnect, startBackendServer } = require("../server");
const { assertInside, makeService, tempProject } = require("./support/sandbox");

test("a removed phone is out; the other phones get the new secrets", async (t) => {
  const config = AppConfigStore.load();
  assertInside(config.path);
  Object.assign(config, { approvedDeviceIds: ["old-phone", "my-phone"], relaySessionExpiresAt: new Date(Date.now() + 3600_000).toISOString() });
  config.save();
  const secrets = { hmac: config.relayHmacSecret, token: config.mobileToken };

  let client = null;
  t.mock.method(CortexRelayClient.prototype, "connect", async function connect() { client = this; return {}; });
  const reached = [];
  const pushed = [];
  t.mock.method(CortexRelayClient.prototype, "_callLocal", async (_method, path) => { reached.push(path); return { status: 200, body: {} }; });
  t.mock.method(CortexRelayClient.prototype, "sendToDevice", (id, payload) => pushed.push({ id, payload }));
  t.mock.method(CortexRelayClient.prototype, "_relayTo", () => {});
  await relayConnect({ token: "t" });
  t.after(() => relayDisconnect());
  const instance = await startBackendServer({ port: 0, service: makeService(tempProject(t)), speech: { stop() {} }, voice: { stop() {} } });
  t.after(() => instance.close());
  const signed = (path, secret) => {
    const [request_id, ts] = [crypto.randomUUID(), Date.now()];
    const hmac = crypto.createHmac("sha256", Buffer.from(secret, "hex")).update(`${request_id}:${path}:${ts}`).digest("hex");
    return { type: "api_request", request_id, method: "GET", path, ts, hmac };
  };
  const remove = (deviceId) => fetch(`${instance.url}/api/cortex/remove-device`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId }) });

  await client._handleRelay("old-phone", signed("/api/before", secrets.hmac));
  assert.deepEqual(reached, ["/api/before"]);
  assert.equal((await remove("old-phone")).status, 200);

  await client._handleRelay("old-phone", signed("/api/after", secrets.hmac));
  await client._handleRelay("old-phone-new-id", signed("/api/after", secrets.hmac));
  assert.deepEqual(reached, ["/api/before"], "the removed phone's requests no longer run");
  const now = AppConfigStore.load();
  assert.deepEqual(now.approvedDeviceIds, ["my-phone"]);
  assert.equal(isAuthorized({ socket: { remoteAddress: "192.168.1.9" }, headers: { "x-pocketai-token": secrets.token } }, now), false, "nor directly");

  assert.deepEqual(pushed.map((item) => [item.id, item.payload.type]), [["my-phone", "pairing_approved"]]);
  await client._handleRelay("my-phone", signed("/api/mine", pushed[0].payload.relayHmacSecret));
  assert.deepEqual(reached, ["/api/before", "/api/mine"]);

  // The last phone: nothing is left approved and its secret is dead too.
  await remove("my-phone");
  await client._handleRelay("my-phone", signed("/api/late", pushed[0].payload.relayHmacSecret));
  assert.deepEqual(reached, ["/api/before", "/api/mine"]);
  assert.deepEqual(AppConfigStore.load().approvedDeviceIds, []);
});
