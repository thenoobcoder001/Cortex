"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => Promise.all([import("../../web/src/app/voiceNotes.js"), import("../../web/src/app/voiceCommands.js")]);

test("facts to remember are told apart from work for the agent", async () => {
  const [{ parseNoteCommand }, { parseAppCommand }] = await load();
  const notes = {
    "Remember that the API runs on port 4300.": "The API runs on port 4300",
    "Okay, please remember that we use tabs, not spaces.": "We use tabs, not spaces",
    "Make a note that tests need Docker running, thanks.": "Tests need Docker running",
    "Hey Cortex, remember for this project that Priya owns the billing code": "Priya owns the billing code",
    "Note: the staging site is read only.": "The staging site is read only",
    "Keep in mind that the page must work on phones": "The page must work on phones",
    "Add to the project notes: always run the linter first.": "Always run the linter first",
  };
  for (const [said, note] of Object.entries(notes)) assert.deepEqual(parseNoteCommand(said), { type: "remember", note }, said);
  for (const said of [
    "Remember to run the tests after this.", "Remember that bug from yesterday? Fix it.", "Remember that bug we had with the login page",
    "Remember that the API runs on 4300, and add a logout button.", "Remember that the API runs on 4300. Now start it.",
    "Remember that thing", "Add a note field to the form.", "Make a note component.", "Do you remember the port?", "Fix the notes page.",
    "Add a notes section to the readme.",
  ]) assert.equal(parseNoteCommand(said), null, said);
  for (const said of ["Read me the project notes.", "What do you remember about this project?", "What are the project notes?"]) assert.equal(parseNoteCommand(said)?.type, "readNotes", said);
  for (const said of ["Forget that note.", "Delete the last note, please."]) assert.equal(parseNoteCommand(said)?.type, "forgetNote", said);
  // An agent's hand-back goes through parseAppCommand, which must not write notes.
  for (const said of Object.keys(notes)) assert.notEqual(parseAppCommand(said)?.type, "remember", said);
});

test("what was saved is said back, and problems are said too", async () => {
  const [, { runAppCommand }] = await load();
  const calls = [];
  const app = { projects: [], models: [], notes: async (change) => { calls.push(change); return { notes: "- One thing.\n- Two things", removed: "Two things" }; } };
  assert.equal((await runAppCommand({ type: "remember", note: "Use tabs" }, app)).say, "Noted for this project: Use tabs.");
  assert.equal((await runAppCommand({ type: "readNotes" }, app)).say, "One thing. Two things.");
  assert.equal((await runAppCommand({ type: "forgetNote" }, app)).say, "Removed the note: Two things.");
  assert.deepEqual(calls, [{ add: "Use tabs" }, {}, { removeLast: true }]);
  const failing = { ...app, notes: async () => { throw new Error("That looks like it contains a secret, so it wasn't saved."); } };
  assert.match((await runAppCommand({ type: "remember", note: "x" }, failing)).say, /secret/);
});
