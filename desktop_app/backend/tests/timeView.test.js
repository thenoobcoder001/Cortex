const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The helpers live in the web app (an ES module); load them from there.
const modulePath = path.join(__dirname, "..", "..", "web", "src", "app", "time.js");
const load = () => import(pathToFileURL(modulePath).href);

test("parseBackendTime reads zone-less backend times as UTC", async () => {
  const { parseBackendTime } = await load();
  assert.equal(parseBackendTime("2026-11-19T04:05:52").toISOString(), "2026-11-19T04:05:52.000Z");
  assert.equal(parseBackendTime("2026-11-19T04:05:52Z").toISOString(), "2026-11-19T04:05:52.000Z");
  assert.equal(parseBackendTime("2026-11-19T09:35:52+05:30").toISOString(), "2026-11-19T04:05:52.000Z");
  assert.equal(parseBackendTime(""), null);
  assert.equal(parseBackendTime("not a time"), null);
});

test("relativeTime is short and steps from minutes to weeks to a date", async () => {
  const { relativeTime } = await load();
  const now = new Date("2026-11-19T12:00:00Z");
  assert.equal(relativeTime("2026-11-19T11:59:40", now), "now");
  assert.equal(relativeTime("2026-11-19T11:55:00", now), "5m");
  assert.equal(relativeTime("2026-11-19T09:00:00", now), "3h");
  assert.equal(relativeTime("2026-11-13T12:00:00", now), "6d");
  assert.equal(relativeTime("2026-10-29T12:00:00", now), "3w");
  // Older than five weeks: a date, with the year only when it differs.
  const sameYear = relativeTime("2026-06-13T12:00:00", now);
  assert.match(sameYear, /13/);
  assert.doesNotMatch(sameYear, /2026/);
  assert.match(relativeTime("2025-06-13T12:00:00", now), /2025/);
  // A clock that is slightly behind never shows a negative time.
  assert.equal(relativeTime("2026-11-19T12:00:30", now), "now");
  assert.equal(relativeTime("", now), "");
});
