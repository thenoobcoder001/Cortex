"use strict";

// Settings gets the saved settings again with every status poll (each 2.5
// seconds while a chat runs). That must not undo what is being typed.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { loadWeb } = require("./support/webModule");

test("typed settings stay when the status poll brings the saved ones again", async (t) => {
  const tinyReact = path.join(__dirname, "support", "tinyReact.mjs");
  const { useSettingsDrafts } = await loadWeb(t, "/src/hooks/useSettings.js", { react: pathToFileURL(tinyReact).href });
  const { render } = await import(pathToFileURL(tinyReact).href);
  const poll = (config) => render(() => useSettingsDrafts({ snapshot: { config } }));
  const saved = { assistantMemory: "Be brief.", contextCarryMessages: 5, promptPreset: "code", remoteAccessEnabled: false, openaiApiKey: "" };

  let drafts = poll({ ...saved });
  assert.equal(drafts.assistantMemoryDraft, "Be brief.");
  drafts.setAssistantMemoryDraft("Be brief. Use British spelling.");
  drafts.setContextCarryMessagesDraft("12");
  drafts = poll({ ...saved });
  assert.equal(drafts.assistantMemoryDraft, "Be brief. Use British spelling.");
  assert.equal(drafts.contextCarryMessagesDraft, "12");

  // A field nobody edited still follows a change made elsewhere.
  drafts = poll({ ...saved, promptPreset: "plan" });
  assert.equal(drafts.settingsPromptPreset, "plan");
  assert.equal(drafts.assistantMemoryDraft, "Be brief. Use British spelling.");
  // Saved: the draft follows the saved value again.
  poll({ ...saved, assistantMemory: "Be brief. Use British spelling." });
  drafts = poll({ ...saved, assistantMemory: "" });
  assert.equal(drafts.assistantMemoryDraft, "");
});
