"use strict";

// How developers really say things on a call: with a reason first, a change of
// mind, or a bit of everything. Most of these came from testers.

const assert = require("node:assert/strict");
const test = require("node:test");

const phrases = import("../../web/src/app/voicePhrases.js");
const commands = import("../../web/src/app/voiceCommands.js");

const SAID = {
  isEndPhrase: ["Actually I gotta jump into a standup, end the call please.", "Uh, yeah, stop listening and drop the call.", "Hey, uh, I gotta run so let's disconnect.", "oh shoot my standup starts in two minutes, gotta jump off this call.", "Ugh, I've got standup in two minutes, let's wrap up this voice call.", "Okay do one thing, disconnect the call now, I'll come back after lunch."],
  isStopPhrase: ["Whoa, hold on, stop the agent!", "Abort, abort, cancel whatever it's doing right now.", "Bro, pull the plug on Codex, it's looping.", "Oh brilliant, it's rewriting the entire repo, make it stop before I cry.", "oh wait no I gave you the wrong file name, hold everything and abort what you're doing."],
  isStatusPhrase: ["Status update? Is it still running tests?", "Are you almost done or what?", "Quick sanity check, how far along is this thing?", "Bloody hell, this is taking ages, is it even making progress or did it hang?", "Oh fantastic, silence again, mind telling me where we're stuck?"],
  isAnswerPhrase: ["Looks good to me, hit allow.", "Deny it, I don't want it touching that file.", "Go on then, let it through, I trust it.", "Nope, reject that one, definitely don't let it run that command."],
  isRepeatPhrase: ["Huh? Come again?", "Could you repeat the last answer? My headphones cut out.", "Wait hold on, replay what it just said before I touch anything."],
  isReadAllPhrase: ["Don't summarize it, read the whole answer out loud.", "Could you please go through the full response word for word? I'm away from my desk."],
  isCancelPhrase: ["Wait, never mind, scratch that.", "Ugh, scratch that, pretend I didn't say anything.", "Uh, forget what I just said, don't send it."],
};

test("natural ways of saying what the call understands", async () => {
  const understood = await phrases;
  for (const [name, said] of Object.entries(SAID)) for (const text of said) assert.equal(understood[name](text), true, `${name}: ${text}`);
});

test("asking for more is told from asking for work, and from wanting it short", async () => {
  const { asksForMore } = await phrases;
  for (const text of ["Explain it more in three four lines at least", "Explain how the login works.", "Can you elaborate?", "Tell me more about that.", "Walk me through the changes.", "Okay, go deeper.", "Why is that, in detail?", "Give me a longer answer.", "I want more details."]) assert.equal(asksForMore(text), true, text);
  for (const text of ["Fix the login test.", "Explain it in one line.", "Briefly explain what changed.", "Give me a short version.", "Add three lines to the readme.", "Add a comment that explains the regex.", "How many commits are there?", "Show the order details page.", "Add more tests."]) assert.equal(asksForMore(text), false, text);
});

test("natural ways of asking Cortex itself", async () => {
  const { parseAppCommand } = await commands;
  for (const [text, expected] of [
    ["Uh, I want to register an existing repo in Cortex, the WebApp one.", { type: "addProjects", names: ["webapp"] }],
    ["Open stuckless, no wait, open WebApp instead.", { type: "switchTo", name: "webapp", projectOnly: true }],
    ["Ugh, I'm bored watching this, flip me over to arduino-simulator-frontend.", { type: "switchTo", name: "arduino-simulator-frontend" }],
    ["Wait, I meant Claude 3.7, switch the model to that.", { type: "setModel", name: "claude 3.7" }],
    ["Yo, switch the brain to Codex, Claude is lowkey hallucinating on my lab.", { type: "setModel", name: "codex" }],
    ["Would you mind closing the terminal?", { type: "terminal", show: false }],
    ["Bon, this conversation is too long now, spin up a brand new session please.", { type: "newChat" }],
    ["Uh, sync and import the project list from T3 Code please.", { type: "importProjects", sources: ["t3code"] }],
  ]) assert.deepEqual(parseAppCommand(text), expected, text);
});

test("work for the agent is never taken for a command", async () => {
  const understood = await phrases;
  const { parseAppCommand, runAppCommand } = await commands;
  const app = {
    projects: [{ path: "C:\\code\\WebApp" }], models: [{ id: "m", label: "Opus 5.6", group: "Claude" }],
    findProjects: async (names) => names.map((name) => ({ name, matches: /^tests?$/.test(name) ? [{ name, path: `C:\\code\\${name}`, parent: "C:\\code" }] : [] })),
    addProjects: () => assert.fail("added a project"), openProject: () => assert.fail("opened a project"), setModel: () => assert.fail("changed the model"), newChat: () => assert.fail("started a chat"),
  };
  for (const text of [
    "Run the tests, then end the call.", "When it's done, end the call.", "If the tests pass, stop the server.", "Stop the dev server and start it again.",
    "Add an end call button to the header.", "Open the settings page component and fix the typo.", "Cancel the request when the component unmounts.",
    "Add a status field to the order model.", "Repeat the request if it fails.", "Read the config file and tell me which port it uses.",
    "Stop, don't touch the config, and rename the button instead.", "Switch the project to TypeScript.", "The approve button is broken, make it disabled while it saves.",
    "The header is too tall, change it to forty pixels.", "Import the settings from the old project.", "Use Postgres instead.", "Put the helper in the utils folder.",
    "Add a new folder for the tests.", "Open a new session for each request.", "Change the agent to use the new endpoint.", "Add the auth middleware to the project.",
    "Show me the terminal output of the build.", "It looks good, commit it.", "Yes, and add a test for it.", "Give me the full list of routes.",
  ]) {
    for (const name of Object.keys(SAID)) assert.equal(understood[name](text), false, `${name}: ${text}`);
    // A guess is fine as long as nothing matches it: then the agent gets the words.
    const command = parseAppCommand(text);
    assert.equal(command && await runAppCommand(command, app), null, text);
  }
});

test("a change of mind counts, and naming only the provider picks a sensible model", async () => {
  const { parseAppCommand, runAppCommand } = await commands;
  assert.equal(parseAppCommand("Open stuckless, no weight, open web app instead.").name, "web app");
  assert.equal(parseAppCommand("Open stuckless. Open web app instead.").name, "web app");
  const models = [["codex:a:low", "GPT-6-Luna · Low", "Codex"], ["codex:a:medium", "GPT-6-Luna · Medium", "Codex", true], ["claude:big", "Claude Fable 5.2", "Claude"], ["claude:mid", "Claude Sonnet 5.6", "Claude", true], ["claude:opus", "Claude Opus 5.6", "Claude"]]
    .map(([id, label, group, standard]) => ({ id, label, group, standard }));
  const pick = async (text, model) => { let id = ""; await runAppCommand(parseAppCommand(text), { projects: [], models, model, findProjects: async (names) => names.map((name) => ({ name, matches: [] })), setModel: (next) => { id = next; } }); return id; };
  assert.equal(await pick("Claude is too slow, can we use Codex instead?", "claude:mid"), "codex:a:medium");
  assert.equal(await pick("Switch back to Claude", "codex:a:low"), "claude:mid");
  assert.equal(await pick("Use Claude for this", "claude:opus"), "claude:opus");
  assert.equal(await pick("Switch to GPT 6 low", "claude:mid"), "codex:a:low");
  const { isStatusPhrase } = await phrases;
  assert.equal(isStatusPhrase("Is Claude stuck still working on that?"), true);
});
