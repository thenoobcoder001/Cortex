const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The helpers live in the web app (an ES module); load them from there.
const modulePath = path.join(__dirname, "..", "..", "web", "src", "app", "modelMenu.js");
const load = () => import(pathToFileURL(modulePath).href);

const CODEX = [
  { id: "codex:gpt-6-luna:low", label: "GPT-6-Luna · Low", group: "Codex", subGroup: "gpt-6-luna" },
  { id: "codex:gpt-6-luna:medium", label: "GPT-6-Luna · Medium", group: "Codex", subGroup: "gpt-6-luna" },
  { id: "codex:gpt-5.6-terra:high", label: "GPT-5.6-Terra · High", group: "Codex", subGroup: "gpt-5.6-terra" },
];
const CLAUDE = [
  { id: "claude:sonnet", label: "Claude Sonnet", group: "Claude" },
  { id: "claude:opus", label: "Claude Opus", group: "Claude" },
];
const ANTIGRAVITY = [
  { id: "agy:default", label: "Default [Antigravity]", group: "Antigravity", subGroup: "default" },
  { id: "agy:gemini-3.8-flash-high", label: "Gemini 3.8 Flash · High", group: "Antigravity", subGroup: "gemini-3.8-flash" },
  { id: "agy:gemini-3.8-flash-low", label: "Gemini 3.8 Flash · Low", group: "Antigravity", subGroup: "gemini-3.8-flash" },
  { id: "agy:claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Thinking)", group: "Antigravity", subGroup: "claude-sonnet-4-6" },
];

test("modelRows gives one row per model with its effort levels in order", async () => {
  const { modelRows } = await load();
  assert.deepEqual(modelRows(CODEX), [
    {
      key: "gpt-6-luna",
      name: "GPT-6-Luna",
      options: [{ id: "codex:gpt-6-luna:low", effort: "Low" }, { id: "codex:gpt-6-luna:medium", effort: "Medium" }],
    },
    { key: "gpt-5.6-terra", name: "GPT-5.6-Terra", options: [{ id: "codex:gpt-5.6-terra:high", effort: "High" }] },
  ]);
});

test("modelRows keeps models without effort levels as single rows", async () => {
  const { modelRows } = await load();
  assert.deepEqual(modelRows(CLAUDE), [
    { key: "claude:sonnet", name: "Claude Sonnet", options: [{ id: "claude:sonnet", effort: "" }] },
    { key: "claude:opus", name: "Claude Opus", options: [{ id: "claude:opus", effort: "" }] },
  ]);
  const rows = modelRows(ANTIGRAVITY);
  assert.deepEqual(rows.map((row) => [row.name, row.options.map((option) => option.effort)]), [
    ["Default [Antigravity]", [""]],
    ["Gemini 3.8 Flash", ["Low", "High"]],
    ["Claude Sonnet 4.6 (Thinking)", [""]],
  ]);
  assert.deepEqual(modelRows(null), []);
  // A model with no label falls back to its id without the provider prefix.
  assert.equal(modelRows([{ id: "hermes:default" }])[0].name, "default");
});

test("selectedModelDetail names the model and effort for the picker button", async () => {
  const { selectedModelDetail } = await load();
  assert.equal(selectedModelDetail(CODEX, "codex:gpt-6-luna:medium", "Codex"), "GPT-6-Luna · Medium");
  // The provider's name is not repeated.
  assert.equal(selectedModelDetail(CLAUDE, "claude:sonnet", "Claude"), "Sonnet");
  // ...but another provider's model keeps its full name.
  assert.equal(selectedModelDetail(ANTIGRAVITY, "agy:claude-sonnet-4-6", "Antigravity"), "Claude Sonnet 4.6 (Thinking)");
  assert.equal(selectedModelDetail(CODEX, "codex:unknown", "Codex"), "");
});
