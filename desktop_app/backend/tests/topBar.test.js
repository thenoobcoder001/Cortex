"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

test("one bar at a time above the chat, the most urgent first", async () => {
  const { topBar } = await import("../../web/src/app/topBar.js");
  const all = { pairing: true, unsaved: true, error: "x", auditProblem: "x", phoneProjects: true, interrupted: {} };
  const order = [];
  for (let bar = topBar(all); bar; bar = topBar(all)) {
    order.push(bar);
    all[{ audit: "auditProblem", phone: "phoneProjects" }[bar] || bar] = null;
  }
  assert.deepEqual(order, ["pairing", "unsaved", "error", "audit", "phone", "interrupted"]);
});
