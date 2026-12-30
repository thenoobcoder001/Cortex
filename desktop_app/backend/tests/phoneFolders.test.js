"use strict";

// Adding a project from a paired phone: what lies beside a project of the
// desktop, and nothing else.

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { AppConfigStore } = require("../configStore");
const { phoneProjectsToTell } = require("../phoneFolders");
const { startBackendServer } = require("../server");
const { FakeAgent, auditTrail, makeService, tempFolder } = require("./support/sandbox");

const REFUSAL = "Add this folder on the desktop first.";
let phones = 0; // a new one for each request: one phone may only send so many a minute
const FOLDERS = [
  "work/shop/src", "work/notes", "work/api/.git", "work/api/packages/ui", "work/.private/keys", "work/node_modules/x", "work/AppData/x",
  "work/Windows/x", "work/Program Files/x", "Users/me/site", "Users/me/Documents", "Users/me/AppData/Local/x", "Users/me/.ssh/x", "Users/somebody/Documents", "elsewhere/secret",
];

// A disk with a home folder of its own, one project saved on the desktop, and
// a phone's requests.
async function desktop(t, { saved = "work/shop", mode = "supervised" } = {}) {
  const disk = tempFolder(t);
  for (const folder of FOLDERS) fs.mkdirSync(path.join(disk, folder), { recursive: true });
  const at = (folder) => path.join(disk, folder);
  const home = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = process.env.HOME = at("Users/me");
  t.after(() => {
    for (const [name, value] of Object.entries(home)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const config = AppConfigStore.load();
  Object.assign(config, { recentRepoRoots: [], model: "codex:gpt-5.4", permissionMode: mode, activeChatId: "" });
  const modes = [];
  const agent = () => new FakeAgent(async ({ permissionMode }) => { modes.push(permissionMode); return "done"; });
  const start = () => makeService(at(saved), { config, codexProvider: agent() });
  const service = start();
  config.save();
  const { server, close } = await startBackendServer({ host: "127.0.0.1", port: 0, service });
  t.after(close);
  const ask = (method, route, body, headers = { "X-PocketAI-Relay-Device": `phone-${++phones}` }) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: "127.0.0.1", port: server.address().port, method, path: route, headers: { ...headers, "Content-Type": "application/json" } }, (response) => {
      let text = "";
      response.on("data", (chunk) => { text += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, answer: JSON.parse(text) }));
    });
    request.on("error", reject);
    request.end(body ? JSON.stringify(body) : undefined);
  });
  return {
    ask, at, modes, service, start,
    add: (folder) => ask("POST", "/api/config", { repoRoot: path.isAbsolute(folder) ? folder : at(folder) }),
    browse: (folder) => ask("GET", `/api/folders${folder ? `?path=${encodeURIComponent(path.isAbsolute(folder) ? folder : at(folder))}` : ""}`),
    isSaved: (folder) => service.config.recentRepoRoots.includes(at(folder)),
    window: (method, route, body) => ask(method, route, body, {}),
  };
}

test("a phone finds and adds the folders beside a saved project", async (t) => {
  const { add, at, browse, isSaved, service } = await desktop(t);
  const { roots } = (await browse()).answer;
  assert.deepEqual(roots.map(({ name, isProject }) => [name, isProject]), [["api", true], ["notes", false], ["shop", false]]);
  const inside = (await browse("work/api/packages")).answer;
  assert.deepEqual(inside.folders.map((folder) => folder.path), [at("work/api/packages/ui")]);
  assert.equal(inside.parent, at("work/api"));
  assert.equal((await browse("work/api")).answer.parent, ""); // back to the start, not to the parent folder

  for (const folder of ["work/api", "work/api/packages/ui"]) {
    const { status, answer } = await add(folder);
    assert.equal(status, 200, folder);
    assert.equal(answer.config.repoRoot, at(folder));
    assert.ok(isSaved(folder));
  }
  assert.equal(service.repoRoot, at("work/api/packages/ui"));
});

test("everything else is refused, for browsing and for adding", async (t) => {
  const { add, at, ask, browse, isSaved, service } = await desktop(t);
  fs.symlinkSync(at("elsewhere/secret"), at("work/link"), "junction");
  fs.symlinkSync(at("elsewhere"), at("work/notes/way"), "junction");
  const refused = [
    path.parse(at("")).root, at(""), "work", "elsewhere", "elsewhere/secret", "work/link", "work/notes/way/secret", "work/.private", "work/.private/keys",
    "work/node_modules", "work/AppData", "work/AppData/x", "work/Windows/x", "work/Program Files", "work/Program Files/x", "Users", "Users/me", "Users/me/site", "Users/me/AppData", "Users/me/.ssh", "work/shop/../../elsewhere", "work/missing",
  ];
  if (process.platform === "win32") {
    fs.mkdirSync(at("work/hidden/x"), { recursive: true });
    execFileSync("attrib", ["+h", at("work/hidden")]);
    refused.push("work/hidden", "work/hidden/x", "\\\\?\\" + at("work/api"), `${at("work/.private")}::$INDEX_ALLOCATION`, "\\\\localhost\\share\\x");
  }
  for (const folder of refused) {
    for (const answer of [await browse(folder), await add(folder)]) {
      assert.equal(answer.status, 403, folder);
      assert.equal(answer.answer.detail, REFUSAL, folder);
    }
  }
  assert.deepEqual((await browse()).answer.roots.map((root) => root.name), ["api", "notes", "shop"]);
  // Only the request that adds a project takes a new folder.
  assert.equal((await ask("POST", "/api/chats/new", { repoRoot: at("work/api") })).answer.detail, REFUSAL);
  assert.equal((await ask("POST", "/api/config", { repoRoot: at("work/api"), repoRoots: [at("elsewhere")] })).answer.detail, REFUSAL);
  assert.equal(isSaved("work/api"), false);
  assert.equal(service.repoRoot, at("work/shop"));
});

test("a project in the home folder opens no private folder in it", async (t) => {
  const { add, browse } = await desktop(t, { saved: "Users/me/site" });
  assert.deepEqual((await browse()).answer.roots.map((root) => root.name), ["Documents", "site"]);
  for (const folder of ["Users/me", "Users/me/AppData", "Users/me/AppData/Local/x", "Users/me/.ssh", "Users/somebody", "work/api"]) {
    assert.equal((await add(folder)).status, 403, folder);
  }
  assert.equal((await add("Users/me/Documents")).status, 200);
});

test("projects beside a drive's or a program's own folders open none of them", async (t) => {
  for (const [saved, names] of [["shop", ["elsewhere", "shop", "work"]], ["Users/me/AppData/Local/x", []], ["Users/me", []], ["work/.private/keys", []]]) {
    await t.test(saved, async (each) => {
      const made = await desktop(each, { saved: "work/shop" });
      fs.mkdirSync(made.at(saved), { recursive: true });
      made.service.config.recentRepoRoots = [made.at(saved)];
      assert.deepEqual((await made.browse()).answer.roots.map((root) => root.name), names);
    });
  }
});

test("a project the phone added opens nothing further, also after a restart", async (t) => {
  const { add, at, browse, service, start } = await desktop(t);
  assert.equal((await add("work/api/packages/ui")).status, 200);
  // The desktop's project is no longer in the list, the phone's is.
  const only = () => { service.config.recentRepoRoots = [at("work/api/packages/ui")]; };
  only();
  assert.deepEqual((await browse()).answer.roots, []);
  assert.equal((await add("work/api/packages")).status, 403);
  assert.equal((await add("work/api/packages/ui")).status, 200); // still open to it
  // Another folder put in its place is not the desktop's either.
  fs.renameSync(at("work/api/packages/ui"), at("work/api/packages/old"));
  fs.mkdirSync(at("work/api/packages/ui"));
  only();
  assert.equal((await add("work/api/packages/old")).status, 403);
  start();
  only();
  assert.deepEqual((await browse()).answer.roots, []);
});

test("the desktop's own project stays its own when a phone writes it differently", { skip: process.platform !== "win32" }, async (t) => {
  const { add, at, browse, service } = await desktop(t, { mode: "full-access" });
  assert.equal((await add(at("work/shop").toUpperCase())).answer.config.repoRoot, at("work/shop"));
  assert.deepEqual(service.config.recentRepoRoots, [at("work/shop")]);
  assert.equal(service.permissionMode, "full-access");
  assert.equal((await browse()).answer.roots.length, 3);
});

test("a phone's project starts in Supervised until the desktop picks another mode", async (t) => {
  const { add, ask, at, modes, service, window } = await desktop(t, { mode: "full-access" });
  assert.equal((await add("work/api")).answer.config.permissionMode, "supervised");
  const status = (await window("GET", "/api/status?lite=true")).answer.config;
  assert.equal(status.permissionMode, "supervised");
  assert.match(status.permissionModeInfo.note, /added from your phone/);
  await ask("POST", "/api/chat/send", { repoRoot: at("work/api"), message: "hi" });
  await ask("POST", "/api/chats/new", { repoRoot: at("work/api") });
  assert.equal(service.permissionMode, "supervised");
  await ask("POST", "/api/chat/send", { repoRoot: at("work/shop"), message: "hi" });
  assert.deepEqual(modes, ["supervised", "full-access"]);
  assert.equal(service.defaultPermissionMode, "full-access");

  // Opened again from the desktop it is the same; a mode picked there counts.
  await window("POST", "/api/config", { repoRoot: at("work/api") });
  assert.equal(service.newChat().config.permissionMode, "supervised");
  await window("POST", "/api/chats/preferences", { chatId: service.activeChatId, repoRoot: at("work/api"), permissionMode: "full-access" });
  assert.equal(service.newChat().config.permissionMode, "full-access");
});

test("a Read-only default is not loosened", async (t) => {
  const { add } = await desktop(t, { mode: "read-only" });
  assert.equal((await add("work/api")).answer.config.permissionMode, "read-only");
});

test("the trail has it, and the desktop says so once", async (t) => {
  const { add, at, service, start, window } = await desktop(t);
  const news = async () => (await window("GET", "/api/cortex/pairing-requests")).answer.phoneProjects;
  assert.deepEqual(await news(), []);
  const phone = `phone-${phones + 1}`;
  await add("work/api");
  await add("work/api"); // opening it is not adding it
  const added = auditTrail(service, at("work/api")).filter((entry) => entry.action === "project_added");
  assert.deepEqual(added.map((entry) => entry.detail), [`${at("work/api")}; by relay:${phone}`]);
  assert.deepEqual(await news(), [{ name: "api", path: at("work/api") }]);
  assert.deepEqual(phoneProjectsToTell(start()).map((project) => project.name), ["api"]); // not said yet
  await window("POST", "/api/projects/told", { paths: [at("work/api")] });
  assert.deepEqual(await news(), []);
  assert.deepEqual(phoneProjectsToTell(start()), []);
});
