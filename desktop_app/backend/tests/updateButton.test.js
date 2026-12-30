"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

test("the sidebar's update button checks, downloads, then restarts", async () => {
  const { nextUpdateStatus, updateButton } = await import("../../web/src/app/updateButton.js");
  let status = { state: "idle", version: null, error: null, currentVersion: "0.0.9", packaged: true };
  const step = (event) => {
    status = nextUpdateStatus(status, { version: null, error: null, ...event });
    const { action, label } = updateButton(status);
    return [action, label];
  };
  assert.deepEqual([updateButton(status).action, updateButton(status).label], ["check", ""]);
  assert.deepEqual(step({ state: "checking" }), ["", ""]);
  assert.deepEqual(step({ state: "available", version: "0.1.0" }), ["download", "Update"]);
  assert.deepEqual(step({ state: "downloading", version: "45%" }), ["", "45%"]);
  assert.deepEqual(step({ state: "error", error: "net::ERR_INTERNET_DISCONNECTED" }), ["download", "Retry"]);
  assert.match(updateButton(status).title, /0\.1\.0 failed\. No connection/);
  assert.deepEqual(step({ state: "ready", version: "0.1.0" }), ["install", "Restart"]);
  assert.deepEqual(step({ state: "up-to-date" }), ["check", ""]);
  assert.equal(updateButton(status).note, "Cortex 0.0.9 is the latest version.");
  assert.deepEqual(step({ state: "error", error: "Cannot find latest.yml: HttpError: 404" }), ["check", ""]);
  assert.equal(updateButton(status).note, "No release has been published yet.");
  assert.match(updateButton({ ...status, packaged: false }).note, /runs from the code/);
});
