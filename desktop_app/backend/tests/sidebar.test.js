"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { projectDataDir } = require("../projectData");
const { ProjectChatStore } = require("../chatStore");
const { AuditStore } = require("../auditStore");
const { searchChats } = require("../chatSearch");
const chatRoutes = require("../routes/chats");
const { DesktopSessionService } = require("../sessionService");
const { loadWeb } = require("./support/webModule");

const load = (name) => import(pathToFileURL(path.join(__dirname, "..", "..", "web", "src", "app", name)).href);

const LOGIN = { chatId: "a", title: "Fix the login", updatedAt: "2026-12-28T10:00:00" };
const OLD = { chatId: "b", title: "Old notes", updatedAt: "2026-12-01T10:00:00", settled: true };

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-sidebar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const provider = () => ({ setRepoRoot() {}, setApiKey() {}, isInstalled: () => false, sessionId: "" });

function openService(repoRoot, more = {}) {
  const config = { repoRoot, activeChatId: "", model: "claude:x", modelExplicit: true, interruptedRuns: [], activeRuns: [], recentRepoRoots: [], save() {}, ...more };
  return new DesktopSessionService({ config, repoRoot, codexProvider: provider(), claudeProvider: provider(), agyProvider: provider(), hermesProvider: provider() });
}

const say = (text) => [{ role: "user", content: text }];

// What a route answers; a phone's project check fails here.
async function ask(service, pathname, body, isLocal = true) {
  let answer;
  await chatRoutes.handle({
    method: "POST", pathname, body, service, isLocal, reply: (code, data) => { answer = { code, data }; },
    assertRepoRoot: () => { if (!isLocal) throw new Error("not in the allowed projects list"); },
  });
  return answer;
}

// The sidebar as HTML, for one open project with the given chats.
async function sidebar(t, more = {}) {
  const { default: ProjectSidebar } = await loadWeb(t, "/src/components/ProjectSidebar.jsx");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(ProjectSidebar, {
    activeChatId: "a", activeRepoRoot: "/w/shop", savedProjects: [{ path: "/w/shop", name: "shop" }], expandedRepos: new Set(["/w/shop"]),
    chatsByRepo: { "/w/shop": [LOGIN, OLD] }, runningChatIds: [], sendingChatIds: [], waitingChatIds: [], missingProjects: new Set(), needsYou: [], actions: {}, ...more,
  }));
}

const texts = (html) => html.replace(/<kbd.*?<\/kbd>/g, "").replace(/<[^>]+>/g, "|").split("|").filter((text) => text.trim());

test("the sidebar goes from New chat and Search to projects, then Settings and Audit", async (t) => {
  const html = await sidebar(t);
  assert.deepEqual(texts(html).filter((text) => !/ago|Dec|^\d/.test(text)), ["New chat", "Search", "Projects", "shop", "Fix the login", "Settled (1)", "Settings", "Audit"]);
  assert.match(html, /aria-current="true"[^>]*>.*Fix the login/);
  assert.match(html, /aria-label="Settle Fix the login"/);
  assert.match(html, /aria-label="Options for Fix the login"/);
  assert.match(await sidebar(t, { hidden: true }), /<aside[^>]* inert=""/, "nothing in a hidden sidebar takes focus");
});

test("a chat that waits for approval says so in words, and offers no way to approve", async (t) => {
  const html = await sidebar(t, { waitingChatIds: ["a"], runningChatIds: ["a"] });
  assert.match(html, /, waiting for your approval/);
  assert.doesNotMatch(html, />\s*(Approve|Allow|Decline)/);
});

test("a long project shows its first six chats plus the open and busy ones", async (t) => {
  const { previewChats } = await load("sidebarLists.js");
  const chats = Array.from({ length: 20 }, (_, index) => ({ chatId: `c${index}`, title: `Chat ${index}` }));
  const { shown, hidden } = previewChats(chats, { keepIds: ["c15", "gone"] });
  assert.deepEqual(shown.map((chat) => chat.chatId), ["c0", "c1", "c2", "c3", "c4", "c5", "c15"]);
  assert.equal(hidden, 13);
  assert.equal(previewChats(chats.slice(0, 7)).hidden, 0, "never hides just one");
  const html = await sidebar(t, { chatsByRepo: { "/w/shop": chats }, activeChatId: "c15", runningChatIds: ["c12"] });
  assert.equal(html.match(/class="chat-sidebar-item"/g).length, 8);
  assert.match(html, /aria-expanded="false"[^>]*>Show 12 more</);
});

test("Needs you leads to the chat that has waited longest, and is gone when none waits", async (t) => {
  const { needsYouChats } = await load("sidebarLists.js");
  const approvals = [
    { chatId: "late", repoRoot: "/w/api", requestedAt: "3" }, { chatId: "early", repoRoot: "/w/shop", requestedAt: "1" },
    { chatId: "open", repoRoot: "/w/shop", requestedAt: "0" }, { chatId: "early", repoRoot: "/w/shop", requestedAt: "2" },
  ];
  const list = needsYouChats(approvals, { "/w/shop": [{ chatId: "early", title: "Ship it" }] }, "open");
  assert.deepEqual(list, [{ chatId: "early", repoRoot: "/w/shop", title: "Ship it", project: "shop" }, { chatId: "late", repoRoot: "/w/api", title: "A chat", project: "api" }]);
  const html = await sidebar(t, { needsYou: list });
  assert.match(html, /Needs you \(2\)/);
  assert.match(html, /Ship it · shop/);
  assert.doesNotMatch(html, />\s*(Approve|Allow|Decline)/);
  assert.doesNotMatch(await sidebar(t), /Needs you/);
});

test("a pinned chat stands above the projects until it is unpinned or settled", async (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  const id = store.createChat(say("Fix the login"), { model: "m" });
  const service = openService(repo);
  const pinned = () => service.listChats()[0].pinned;
  await ask(service, "/api/chats/pin", { chatId: id, pinned: true });
  store.saveChat(id, say("Fix the login"), { model: "m", unsettle: true });
  assert.equal(pinned(), true, "a new message keeps the pin");
  service.settleChat(id, true);
  assert.equal(pinned(), false);
  service.settleChat(id, false);
  assert.equal(pinned(), true);
  service.settleChat(id, true);
  service.pinChat(id, true);
  assert.equal(service.listChats()[0].settled, false, "pinning brings a settled chat back");
  await ask(service, "/api/chats/pin", { chatId: id, pinned: false });
  assert.equal(pinned(), false);
  await assert.rejects(ask(service, "/api/chats/pin", { chatId: id, pinned: "yes" }), /true or false/);
  await assert.rejects(ask(service, "/api/chats/pin", { chatId: id, pinned: true }, false), /allowed projects/);

  const { pinnedChats } = await load("sidebarLists.js");
  const lists = { "/a": [{ chatId: "x", pinned: true, pinnedAt: "2" }, { chatId: "z" }], "/b": [{ chatId: "y", pinned: true, pinnedAt: "1" }] };
  assert.deepEqual(pinnedChats([{ path: "/a" }, { path: "/b" }], lists).map(({ chat }) => chat.chatId), ["y", "x"]);
  const html = await sidebar(t, { chatsByRepo: { "/w/shop": [{ ...LOGIN, pinned: true, pinnedAt: "1" }] } });
  assert.equal(html.match(/Options for Fix the login/g).length, 1, "listed once");
  assert.ok(html.indexOf("Fix the login") < html.indexOf(">Projects"));
});

test("Undo brings a deleted chat back whole, and the audit trail keeps both", async (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  const id = store.createChat(say("Fix the login"), { model: "m" });
  store.createChat(say("Another"), { model: "m" });
  store.setChatPinned(id, true);
  const turn = path.join(store.storeDir, "turns", id, "one.json");
  fs.mkdirSync(path.dirname(turn), { recursive: true });
  fs.writeFileSync(turn, "{}");
  const service = openService(repo);
  const audit = new AuditStore(repo);
  service.recordAuditEntry({ source: "agent", chatId: id, action: "edit", path: "login.js" });
  const [chat, list] = [fs.readFileSync(store.chatFile(id), "utf8"), store.listChats()];
  const actions = () => audit.list({ limit: 50 }).map((entry) => entry.action).reverse();

  await ask(service, "/api/chats/delete", { chatId: id, undo: true });
  assert.equal(store.listChats().length, 1);
  assert.equal(store.loadChat(id), null);
  assert.ok(!fs.existsSync(turn));
  assert.deepEqual(actions(), ["edit", "chat_deleted"]);

  await ask(service, "/api/chats/restore", { chatId: id });
  assert.equal(fs.readFileSync(store.chatFile(id), "utf8"), chat);
  assert.deepEqual(store.listChats(), list);
  assert.ok(fs.existsSync(turn));
  assert.deepEqual(actions(), ["edit", "chat_deleted", "chat_restored"]);
  assert.equal(audit.verify().ok, true);
  assert.throws(() => service.restoreChat(id), /no longer/);
  await assert.rejects(ask(service, "/api/chats/restore", { chatId: id }, false), /allowed projects/);
});

test("a deleted chat is gone for good without undo, after a minute, when Cortex closes and at the next start", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  const service = openService(repo);
  const [phone, minute, close, crash] = ["a", "b", "c", "d"].map((text) => store.createChat(say(text), { model: "m" }));
  const kept = (id) => fs.existsSync(path.join(store.trashDir, id));
  await ask(service, "/api/chats/delete", { chatId: phone });
  assert.equal(kept(phone), false);
  service.deleteChat(minute, null, { keep: true });
  t.mock.timers.tick(59_000);
  assert.equal(kept(minute), true);
  t.mock.timers.tick(2_000);
  assert.equal(kept(minute), false);
  service.deleteChat(close, null, { keep: true });
  await service.stopAll();
  assert.equal(kept(close), false);
  store.deleteChat(crash, { keep: true });
  openService(repo, { recentRepoRoots: [repo] });
  assert.equal(kept(crash), false);
});

test("a chat id can't lead delete, undo or the trash out of the chats folder", (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  store.createChat(say("a"), { model: "m" });
  const target = path.join(repo, "package.json");
  fs.writeFileSync(target, "{}");
  for (const keep of [false, true]) assert.equal(store.deleteChat("../../package", { keep }), false);
  assert.equal(store.restoreChat("../../package"), false);
  store.emptyTrash("../../..");
  assert.ok(fs.existsSync(target));
});

test("the arrow in the top bar follows the chat's own title, however long the others are", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "..", "web", "src", "styles.css"), "utf8");
  assert.match(css.match(/^\.header-thread-select \{[^}]*\}/m)[0], /field-sizing: content;/);
});

test("Undo stands above Settings while something can be taken back", async (t) => {
  assert.doesNotMatch(await sidebar(t), /Undo/);
  assert.match(await sidebar(t, { undoNotice: { text: "Chat deleted" } }), /role="status"[^]*Chat deleted[^]*Undo[^]*Settings/);
});

test("search finds what was said, newest first, only in the given projects and never in deleted chats", async (t) => {
  const [one, two, other] = [folder(t), folder(t), folder(t)];
  const make = (repo, title, text) => new ProjectChatStore(repo).createChat([...say(title), { role: "assistant", content: text }], { model: "m" });
  const a = make(one, "Login", "The cookie was dropped because\nSameSite was missing.");
  make(other, "Secret", "The cookie was dropped.");
  const b = make(two, "Paging", "Nothing about biscuits.");
  const ids = async (query) => (await searchChats(query, [one, two])).map((chat) => chat.chatId);
  assert.deepEqual(await ids("because samesite"), [a]);
  assert.deepEqual(await ids("samesite cookie"), [a]);
  assert.deepEqual(await ids("BISCUITS"), [b]);
  assert.deepEqual(await ids("co"), [], "too short");
  assert.deepEqual(await ids("cookie biscuits"), [], "not in one message");
  assert.match((await searchChats("samesite", [one]))[0].snippet, /dropped because SameSite was missing/);
  fs.writeFileSync(path.join(projectDataDir(two, "chats"), `${b}.json`), "{ half");
  assert.deepEqual(await ids("biscuits"), [], "a damaged chat is passed over");
  new ProjectChatStore(one).deleteChat(a, { keep: true });
  assert.deepEqual(await ids("samesite"), []);
  assert.deepEqual(await searchChats("cookie", [other], { isCurrent: () => false }), []);

  assert.equal((await ask({}, "/api/chats/search", { query: "cookie", repoRoots: [other] })).data.chats.length, 1);
  assert.equal((await ask({}, "/api/chats/search", { query: "cookie", repoRoots: [other] }, false)).code, 403);
});

test("a chat deleted during a search isn't in the answer", async (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  const [first, second] = ["heron one", "heron two"].map((text) => store.createChat(say(text), { model: "m" }));
  let asked = 0;
  const isCurrent = () => {
    asked += 1;
    if (asked === 2) store.deleteChat(first, { keep: true }) && store.deleteChat(second, { keep: true });
    return true;
  };
  assert.deepEqual(await searchChats("heron", [repo], { isCurrent }), []);
  store.restoreChat(first);
  assert.deepEqual((await searchChats("heron", [repo])).map((chat) => Object.keys(chat).join()), ["chatId,repoRoot,title,snippet"]);
});

test("searching a large history leaves the backend free to answer", async (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  const said = [...say("Import the orders"), ...Array.from({ length: 40 }, (_, index) => ({ role: "assistant", content: `Step ${index}. ${"The importer reads each row. ".repeat(400)}` }))];
  for (let index = 0; index < 40; index += 1) store.createChat(said, { model: "m" });
  let turns = 0;
  const timer = setInterval(() => { turns += 1; }, 1);
  await searchChats("nowhere to be found", [repo]);
  clearInterval(timer);
  assert.ok(turns >= 5, `other work ran ${turns} times during the search`);
});

test("message matches lead when no name holds the words, and never repeat a chat", async () => {
  const { withMessageMatches } = await load("paletteCommands.js");
  const said = [{ chatId: "a", repoRoot: "/w/one", title: "A", snippet: "…heron…" }, { chatId: "b", repoRoot: "/w/one", title: "B", snippet: "…heron…" }];
  const opened = [];
  const byName = withMessageMatches([{ id: "chat:/w/one:a", title: "The heron" }], said, "heron", (...args) => opened.push(args));
  assert.deepEqual(byName.map((item) => item.title), ["The heron", "B"]);
  byName[1].run();
  assert.deepEqual(opened, [["b", "/w/one"]]);
  assert.deepEqual(withMessageMatches([{ id: "action:x", title: "Hide error note" }], said, "heron").map((item) => item.title), ["A", "B", "Hide error note"]);
});

test("a chat quiet for two weeks settles by itself, never one that is pinned, running or waiting", (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  const ids = ["quiet", "recent", "pinned", "running", "waiting"].map((text) => store.createChat(say(text), { model: "m" }));
  const age = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19);
  const [quiet, recent, pinned, running, waiting] = ids;
  store.setChatPinned(pinned, true);
  store.saveIndex(store.loadIndex().map((item) => ({ ...item, updated_at: age(item.chat_id === recent ? 13 : 15) })));
  const service = openService(repo, { autoSettleFrom: new Date(Date.now() - 20 * 86_400_000).toISOString() });
  service.requestRegistry.start(running);
  service.approvalRegistry.waitingChatIds = () => [waiting];
  const settled = () => service.listChats().filter((chat) => chat.settled).map((chat) => chat.title);
  assert.deepEqual(settled(), ["quiet"]);
  assert.match(service.listChats().find((chat) => chat.settled).settledAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  service.requestRegistry.finish(running);
  assert.deepEqual(settled().sort(), ["quiet", "running"]);

  service.settleChat(quiet, false);
  service.pinChat(pinned, false);
  assert.deepEqual(settled(), ["running"], "what the person brought back or unpinned stays");
  store.saveIndex(store.loadIndex().map((item) => ({ ...item, ...(item.touched_at ? { touched_at: age(15) } : {}) })));
  assert.ok(settled().includes("quiet"), "for two more weeks");
  store.saveChat(quiet, say("quiet"), { model: "m", unsettle: true });
  assert.ok(!settled().includes("quiet"), "a new message brings it back");
});

test("the two weeks are counted from the first start of this version", (t) => {
  const repo = folder(t);
  const store = new ProjectChatStore(repo);
  store.createChat(say("quiet since spring"), { model: "m" });
  const by = store.createChat(say("settled by hand"), { model: "m" });
  store.setChatSettled(by, true);
  store.saveIndex(store.loadIndex().map((item) => ({ ...item, updated_at: "2026-04-01T10:00:00" })));
  const settled = (days) => {
    const from = days === null ? "" : new Date(Date.now() - days * 86_400_000).toISOString();
    return openService(repo, { autoSettleFrom: from }).listChats().filter((chat) => chat.settled).map((chat) => [chat.title, chat.autoSettled]);
  };
  assert.deepEqual(settled(null), [["settled by hand", false]]);
  assert.deepEqual(settled(0), [["settled by hand", false]]);
  assert.deepEqual(settled(13), [["settled by hand", false]]);
  assert.deepEqual(settled(15).sort(), [["quiet since spring", true], ["settled by hand", false]]);
});

test("the first start is noted once, also with settings from an older version", () => {
  const { AppConfigStore } = require("../configStore");
  const config = new AppConfigStore(); // a folder of its own under test, see platform.js
  assert.ok(config.path.startsWith(os.tmpdir()));
  fs.mkdirSync(path.dirname(config.path), { recursive: true });
  fs.writeFileSync(config.path, JSON.stringify({ prompt_preset: "plan", mobile_token: "t", relay_hmac_secret: "s" }));
  const first = AppConfigStore.load().autoSettleFrom;
  assert.ok(Math.abs(Date.parse(first) - Date.now()) < 5000);
  assert.equal(JSON.parse(fs.readFileSync(config.path, "utf8")).auto_settle_from, first);
  assert.equal(AppConfigStore.load().autoSettleFrom, first);
});

test("the first chats that settle by themselves are announced, with a way to see them", async (t) => {
  const { default: SettledNotice } = await loadWeb(t, "/src/components/SettledNotice.jsx");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const chat = (chatId, more) => ({ chatId, title: chatId, settled: true, ...more });
  const say = (chatsByRepo) => renderToStaticMarkup(createElement(SettledNotice, { projects: [{ path: "/w/one" }, { path: "/w/two" }], chatsByRepo, onShow() {} }));
  const { autoSettled } = await loadWeb(t, "/src/app/chatGroups.js");
  const { normalizeProject } = await loadWeb(t, "/src/app/utils.js");
  const [one, two] = ["/w/one", "/w/two"].map(normalizeProject);
  assert.equal(say({ [one]: [chat("a", { autoSettled: false })] }), "", "not for what the person settled");
  const lists = { [one]: [chat("a", { autoSettled: true }), chat("b", { autoSettled: true })], [two]: [chat("c", { autoSettled: true })], [normalizeProject("/w/gone")]: [chat("d", { autoSettled: true })] };
  assert.deepEqual(autoSettled([{ path: "/w/one" }, { path: "/w/two" }], lists), { count: 3, paths: ["/w/one", "/w/two"] });
  const html = say(lists);
  assert.match(html, /3 chats that were quiet for 14 days are now under “Settled” in their projects\. Nothing was deleted/);
  assert.match(html, /Show them<.*OK</);
  globalThis.window = { localStorage: { getItem: () => "1" } };
  t.after(() => { delete globalThis.window; });
  assert.equal(say(lists), "", "said once");
});
