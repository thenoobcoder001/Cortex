"use strict";

// During a voice call the microphone stays open on Settings and Audit, where
// the call bar was missing: nothing said so and nothing could end the call.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadWeb, web } = require("./support/webModule");

test("Settings and Audit show the call, with a way back and a way to end it", async (t) => {
  const { VoiceAwayBar } = await loadWeb(t, "/src/components/VoiceBar.jsx");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const show = (phase) => renderToStaticMarkup(createElement(VoiceAwayBar, { voice: { state: { phase }, end() {} }, onBack() {} }));
  assert.equal(show("off"), "");
  const html = show("listening");
  assert.match(html, /microphone is still on/i);
  assert.match(html, /Back to chat/);
  assert.match(html, /aria-label="End voice call"/);

  const app = fs.readFileSync(path.join(web, "src", "App.jsx"), "utf8");
  for (const screen of ["settings", "audit"]) {
    const start = app.indexOf(`if (currentScreen === "${screen}")`);
    assert.ok(start > 0 && app.slice(start, app.indexOf("\n  }\n", start)).includes("{callElsewhere}"), `${screen} shows it`);
  }
});

// The strip and the bar in the chat ask the same thing: state.speaking.
test("there too, what Cortex says can be skipped and the agent stopped", async (t) => {
  const { VoiceAwayBar } = await loadWeb(t, "/src/components/VoiceBar.jsx");
  const { Children } = require("react");
  const inside = (node) => (node?.props ? [node, ...Children.toArray(node.props.children).flatMap(inside)] : []);
  const text = (node) => (node?.props ? Children.toArray(node.props.children).map(text).join("") : String(node ?? ""));
  const clicks = [];
  const show = (state) => {
    const nodes = inside(VoiceAwayBar({
      voice: { state: { speaking: "", reading: false, ...state }, end: () => clicks.push("end"), skip: () => clicks.push("skip") },
      onBack: () => clicks.push("back"),
      onStopAgent: () => clicks.push("stop"),
    }));
    return {
      label: text(nodes.find((node) => node.props.className === "voice-label")),
      buttons: nodes.filter((node) => node.type === "button").map((node) => ({ name: node.props["aria-label"] || text(node), click: node.props.onClick })),
    };
  };
  const names = (state) => show(state).buttons.map((button) => button.name);

  const reading = show({ phase: "working", speaking: "The tests pass now.", reading: true });
  assert.match(reading.label, /reading the answer/i);
  assert.deepEqual(reading.buttons.map((button) => button.name), ["Skip", "Stop", "Back to chat", "End voice call"]);
  reading.buttons.forEach((button) => button.click());
  assert.deepEqual(clicks, ["skip", "stop", "back", "end"]);

  assert.match(show({ phase: "speaking", speaking: "Done." }).label, /speaking/i);
  assert.deepEqual(names({ phase: "speaking", speaking: "Done." }), ["Skip", "Back to chat", "End voice call"]);
  assert.deepEqual(names({ phase: "speaking" }), ["Back to chat", "End voice call"], "quiet: nothing to skip");
  assert.deepEqual(names({ phase: "working" }), ["Stop", "Back to chat", "End voice call"]);
  assert.match(show({ phase: "approval", speaking: "Claude wants to run a command." }).label, /your approval/i, "the click it waits for comes first");
  assert.match(show({ phase: "listening" }).label, /on hold/i);

  // The same Stop as in the chat: it silences the voice at once as well.
  assert.match(fs.readFileSync(path.join(web, "src", "App.jsx"), "utf8"), /<VoiceAwayBar .*onStopAgent=\{stopAgent\}/);
});
