"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { ProjectFinder } = require("../projectFinder");
const { startBackendServer } = require("../server");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "app", "voiceCommands.js")).href);

test("adding projects is understood however it is said", async () => {
  const { parseAppCommand } = await load();
  const names = {
    "So here there is a project section. So can you add project for Arduino simulator and Cortex and web app just like NT3 code and cloud desktop?": ["arduino simulator", "cortex", "web app"],
    "Add the project Stuckless.": ["stuckless"],
    "Add Stuckless to my projects, please": ["stuckless"],
    "Please add Stuckless and T3 code to the project section": ["stuckless", "t3 code"],
    "Add the Stuckless project": ["stuckless"],
    "Can you add projects called portfolio, swara, and gst agent in Cortex?": ["portfolio", "swara", "gst agent"],
    "I want you to add some projects in Cortex.": [],
    "add project": [],
  };
  for (const [text, expected] of Object.entries(names)) {
    const { type, names: got } = parseAppCommand(text);
    assert.deepEqual([type, got], ["addProjects", expected], text);
  }
});

test("projects can be brought in from T3 Code and Claude Code", async () => {
  const { parseAppCommand, runAppCommand } = await load();
  assert.deepEqual(parseAppCommand("Import my projects from T3 code and cloud code."), { type: "importProjects", sources: ["t3code", "claude"] });
  assert.deepEqual(parseAppCommand("Can you add all the folders from T3 Code?"), { type: "importProjects", sources: ["t3code"] });
  const added = [];
  const app = {
    projects: [{ path: "C:\\a" }], addProjects: (paths) => added.push(...paths),
    importable: async () => [{ path: "C:\\a", sources: ["t3code"], isProject: true }, { path: "C:\\b", sources: ["t3code"], isProject: true },
      { path: "C:\\c", sources: ["claude"], isProject: true }, { path: "C:\\d", sources: ["t3code"], isProject: false }],
  };
  assert.equal((await runAppCommand({ type: "importProjects", sources: ["t3code"] }, app)).say, "Added 1 project from T3 Code.");
  assert.deepEqual(added, ["C:\\b"]);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-import-"));
  for (const name of ["one/.git", "two", "gone", ".t3/userdata"]) fs.mkdirSync(path.join(home, name), { recursive: true });
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(path.join(home, ".t3", "userdata", "statev2.sqlite"));
  db.exec("CREATE TABLE projection_projects (workspace_root TEXT, deleted_at TEXT, archived_at TEXT)");
  const insert = db.prepare("INSERT INTO projection_projects VALUES (?, ?, NULL)");
  insert.run(path.join(home, "one"), null);
  insert.run(path.join(home, "gone"), "2026-01-01");
  db.close();
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ projects: Object.fromEntries([home, path.join(home, "one"), path.join(home, "two"), path.join(home, "missing")].map((key) => [key.replace(/\\/g, "/"), {}])) }));
  const { listImportable } = require("../projectImport");
  const result = listImportable({ home });
  assert.deepEqual(result.folders.map(({ name, sources, isProject }) => [name, sources, isProject]), [["one", ["t3code", "claude"], true], ["two", ["claude"], false]]);
  assert.deepEqual(listImportable({ home: path.join(home, "two") }).sources.map((source) => source.found), [false, false]);
});

test("the other app commands, and ordinary requests that are not commands", async () => {
  const { parseAppCommand } = await load();
  assert.deepEqual(parseAppCommand("Start a new chat."), { type: "newChat" });
  assert.deepEqual(parseAppCommand("Okay, open the settings please"), { type: "settings", show: true });
  assert.deepEqual(parseAppCommand("close the terminal"), { type: "terminal", show: false });
  assert.deepEqual(parseAppCommand("Open the Stuckless project"), { type: "openProject", name: "stuckless" });
  assert.deepEqual(parseAppCommand("switch to Opus 5.6"), { type: "switchTo", name: "opus 5.6" });
  for (const text of ["Fix the login test.", "Add a test for the login page.", "Read the settings file.", "Open the package.json file.",
    "What does this project do?", "Fix the bug. Then run the tests. Then write notes. Then add the project docs."]) {
    assert.equal(parseAppCommand(text), null, text);
  }
});

test("commands run in the app, ask when unsure, and give up on what isn't theirs", async () => {
  const { parseAppCommand, pickOptions, runAppCommand } = await load();
  const folder = (name, parent = "code") => ({ name, parent, path: `C:\\${parent}\\${name}` });
  const folders = {
    cortex: [folder("cortex")], "web app": [folder("WebApp")],
    "arduino simulator": [folder("arduino-simulator-frontend"), folder("arduino-simulator-mobile")],
    api: [folder("api", "one"), folder("api", "two")],
  };
  const did = [];
  const app = {
    projects: [{ path: "C:\\code\\cortex" }],
    models: [{ id: "claude:claude-opus-5-6", label: "Opus 5.6", group: "Claude" }, { id: "claude:claude-opus-5-5", label: "Opus 5.5", group: "Claude" }],
    findProjects: async (names) => names.map((name) => ({ name, matches: folders[name] || [] })),
    addProjects: (paths) => did.push(["add", ...paths]),
    openProject: (target) => did.push(["open", target]),
    setModel: (id) => did.push(["model", id]),
  };
  const run = (text) => runAppCommand(parseAppCommand(text), app);

  const result = await run("Add project for Arduino simulator and Cortex and web app and moon base.");
  assert.deepEqual(did, [["add", "C:\\code\\WebApp"]]);
  assert.equal(result.say, "Added WebApp to your projects. cortex was already there. I couldn't find a folder called moon base. "
    + "I found 2 folders for arduino simulator: arduino simulator frontend and arduino simulator mobile. Which one?");

  const { options } = result.asking;
  const picked = (text) => pickOptions(text, options)?.map((option) => option.name);
  assert.deepEqual(picked("Arduino Simulator Frontend"), ["arduino-simulator-frontend"]);
  assert.deepEqual(picked("the mobile one, please"), ["arduino-simulator-mobile"]);
  assert.deepEqual(picked("The first one."), ["arduino-simulator-frontend"]);
  assert.equal(picked("both").length, 2);
  assert.deepEqual(picked("neither"), []);
  assert.equal(pickOptions("Fix the login test", options), null);
  assert.equal((await runAppCommand({ type: "pick", chosen: [options[0]], rest: [] }, app)).say, "Added arduino simulator frontend to your projects.");

  assert.match((await run("add the api project")).say, /api in one and api in two/);
  assert.equal(await run("Add a project page to the website."), null);
  assert.equal(await run("Use typescript."), null);
  assert.equal((await run("switch to opus")).say, "Switched to Opus 5.6.");
  assert.equal((await run("open the cortex project")).say, "Opened cortex.");
  assert.match((await run("add some projects")).say, /folder's name/);
});

test("project folders are found by spoken name", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-find-"));
  const code = path.join(home, "code");
  for (const name of ["WebApp", "arduino-simulator-frontend", "arduino-simulator-mobile", "cortex", "cortex/desktop_app", "node_modules/cortex", "reaction"]) {
    fs.mkdirSync(path.join(code, name), { recursive: true });
  }
  const finder = new ProjectFinder({ home: code });
  const found = (await finder.find(["web app", "Arduino simulator", "cortex", "react", "", "arduino-simulator-mobile"])).map((item) => item.matches.map((match) => match.name));
  assert.deepEqual(found, [["WebApp"], ["arduino-simulator-mobile", "arduino-simulator-frontend"], ["cortex"], [], [], ["arduino-simulator-mobile"]]);

  const backend = await startBackendServer({ host: "127.0.0.1", port: 0 });
  try {
    const response = await fetch(`${backend.url}/api/projects/find`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-PocketAI-Relay-Device": "phone-1" }, body: JSON.stringify({ names: ["cortex"] }),
    });
    assert.equal(response.status, 403);
  } finally {
    await backend.close();
  }
});

test("typed messages: only the project list is taken from the agent", async () => {
  const { parseTypedCommand } = await load();
  assert.deepEqual(parseTypedCommand("add webapp and arduino simulator frontend to the left panel").names, ["webapp", "arduino simulator frontend"]);
  assert.equal(parseTypedCommand("import my projects from t3code").type, "importProjects");
  for (const text of ["use react", "open the terminal", "new chat", "add a project", "Add a project page to the website and test it. Then commit."]) assert.equal(parseTypedCommand(text)?.type ?? null, null, text);
  const asking = { name: "arduino", options: [{ name: "arduino-frontend", path: "f" }, { name: "arduino-mobile", path: "m" }], rest: [] };
  assert.deepEqual(parseTypedCommand("the mobile one", asking).chosen, [asking.options[1]]);
  assert.equal(parseTypedCommand("fix the login test", asking), null);
});

test("the effort level is changed by voice, alone or with the model", async () => {
  const { parseAppCommand, runAppCommand } = await import("../../web/src/app/voiceCommands.js");
  const { models } = require("../sessionSnapshot");
  const said = [];
  const app = { projects: [], models: models({}), model: "claude:claude-sonnet-5-6:medium", findProjects: async (names) => names.map((name) => ({ name, matches: [] })), setModel: (id) => { app.model = id; } };
  const run = async (text) => {
    const command = parseAppCommand(text);
    const result = command && await runAppCommand(command, app);
    said.push(result?.say);
    return result ? app.model : null;
  };
  const sonnet = (effort) => `claude:claude-sonnet-5-6:${effort}`;
  for (const [text, model] of [
    ["Set the effort to high.", sonnet("high")], ["Switch to extra high effort.", sonnet("xhigh")], ["High effort.", sonnet("high")],
    ["Can you turn up the effort?", sonnet("xhigh")], ["Raise the effort", sonnet("max")], ["Raise the effort", sonnet("max")],
    ["Turn the effort down to low, please.", sonnet("low")], ["Lower the effort", sonnet("low")], ["Change the reasoning effort to maximum", sonnet("max")],
    ["Use Opus on high.", "claude:claude-opus-5-6:high"], ["Switch to Sonnet with low effort", sonnet("low")], ["Switch the model to Haiku 5.5 max effort", "claude:claude-haiku-5-5:max"],
    ["Use Opus, high effort.", "claude:claude-opus-5-6:high"], ["Use Codex.", "codex:gpt-6-luna:medium"], ["Give me extra high effort", "codex:gpt-6-luna:xhigh"],
    ["Use Codex.", "codex:gpt-6-luna:xhigh"], ["Switch to Gemini Neon high", "agy:gemini-4-neon-high"], ["Set effort to minimal", "agy:gemini-4-neon-high"],
  ]) assert.equal(await run(text), model, text);
  assert.ok(said.includes("Extra High effort from your next message."));
  assert.ok(said.includes("Switched to Claude Opus 5.6, high effort."));
  assert.ok(said.includes("It's already on max, the highest there is."));
  assert.equal(said.at(-1), "Gemini Neon has low, medium, high and extra high effort.");
  assert.equal(await run("Use high contrast colours."), null, "nothing by that name, so it's for the agent");
  app.model = "claude:claude-sonnet-5-6:medium";
  assert.equal(await run("Use the highest effort for this"), sonnet("max"));
  assert.equal(await run("Think at low effort from now on"), sonnet("low"));
  app.model = "hermes:default";
  await run("high effort");
  assert.equal(said.at(-1), "Hermes Agent has no effort levels.");
  for (const text of ["Add an effort field to the form.", "Set the priority to high.", "Set the effort to high and fix the login test.", "Set the volume to low.", "Make a new chart.", "Add a new chart to the dashboard."]) {
    assert.equal(parseAppCommand(text), null, text);
  }
  for (const text of ["New chat.", "New charter.", "Start a new chart."]) assert.equal(parseAppCommand(text)?.type, "newChat", text);
});
