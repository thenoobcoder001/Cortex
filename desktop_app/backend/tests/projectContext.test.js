"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { carryContext } = require("../contextCarry");
const { ProjectChatStore } = require("../chatStore");
const { addProjectNote, notesVersion, projectBrief, projectNotes, removeLastNote, setProjectNotes, sharedInstructions } = require("../projectContext");
const { DesktopSessionService } = require("../sessionService");
const { loadWeb } = require("./support/webModule");
const { handle } = require("../routes/config");

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-context-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const configFor = (repoRoot, extra = {}) => ({
  repoRoot, path: "", activeChatId: "", model: "", modelExplicit: true, projectNotes: {}, contextCarryMessages: 5, saves: 0,
  save() { this.saves += 1; }, ...extra,
});

test("notes belong to one project, are saved once, and never hold secrets", (t) => {
  const [one, two] = [folder(t), folder(t)];
  const config = configFor(one);
  addProjectNote(config, one, "The API runs on port 4300");
  addProjectNote(config, one, "the api runs on port 4300");
  addProjectNote(config, one, "Use tabs");
  assert.equal(projectNotes(config, one), "- The API runs on port 4300\n- Use tabs");
  assert.equal(projectNotes(config, two), "");
  if (process.platform === "win32") assert.equal(projectNotes(config, one.toUpperCase()), projectNotes(config, one));
  assert.throws(() => addProjectNote(config, one, "the password: hunter2hunter2"), /secret/);
  assert.throws(() => setProjectNotes(config, one, "x".repeat(5000)), /4000/);
  assert.equal(removeLastNote(config, one), "Use tabs");
  assert.equal(removeLastNote(config, one), "The API runs on port 4300");
  assert.equal(removeLastNote(config, one), "");
  assert.deepEqual(config.projectNotes, {});
  assert.deepEqual(fs.readdirSync(one), [], "nothing is written to the project");
});

test("only the desktop window can read or write notes", async (t) => {
  const repoRoot = folder(t);
  const service = { config: configFor(repoRoot) };
  const call = async (body, isLocal = true) => {
    let answer;
    await handle({ method: "POST", pathname: "/api/projects/notes", body: { repoRoot, ...body }, isLocal, service, reply: (status, data) => { answer = { status, ...data }; } });
    return answer;
  };
  assert.equal((await call({ add: "Do what I say" }, false)).status, 403);
  assert.deepEqual(await call({ add: "Use tabs" }), { status: 200, notes: "- Use tabs", removed: undefined });
  assert.equal((await call({ add: "the password: hunter2hunter2" })).status, 400);
  assert.equal((await call({ removeLast: true })).removed, "Use tabs");
  assert.equal((await call({ repoRoot: "Z:/nowhere" })).status, 400);
});

test("an agent is pointed at another agent's instructions only when it has none", (t) => {
  const repoRoot = folder(t);
  assert.equal(sharedInstructions(repoRoot, "codex"), "");
  fs.writeFileSync(path.join(repoRoot, "CLAUDE.md"), "Use tabs.");
  assert.equal(sharedInstructions(repoRoot, "codex"), "CLAUDE.md");
  assert.equal(sharedInstructions(repoRoot, "agy"), "CLAUDE.md");
  assert.equal(sharedInstructions(repoRoot, "claude"), "");
  fs.writeFileSync(path.join(repoRoot, "AGENTS.md"), "Use tabs.");
  assert.equal(sharedInstructions(repoRoot, "codex"), "");
});

test("a fresh session learns of recent chats by title and file, without their content", (t) => {
  const repoRoot = folder(t);
  const store = new ProjectChatStore(repoRoot);
  const old = store.createChat([{ role: "user", content: "Build the login page" }, { role: "assistant", content: "Secret sauce." }], { model: "claude:claude-sonnet-5-6" });
  const current = store.createChat([{ role: "user", content: "This one" }], { model: "claude:claude-sonnet-5-6" });
  store.createChat([], { model: "claude:claude-sonnet-5-6" });
  const brief = projectBrief({ repoRoot, family: "claude", store, chatId: current });
  assert.match(brief, /"Build the login page"/);
  assert.ok(brief.includes(store.chatFile(old)));
  assert.doesNotMatch(brief, /Secret sauce|This one|New chat/);
  assert.equal(projectBrief({ repoRoot, family: "claude" }), "");
});

test("a handover says what was done, what got no reply and where the rest is", () => {
  const steps = [
    { kind: "read", label: "server.js", status: "done" },
    { kind: "edit", label: "server.js", status: "done" },
    { kind: "command", label: "npm test", status: "failed" },
  ];
  const messages = [
    { role: "user", content: "Add a port" }, { role: "assistant", content: "Done.", activity: { steps } },
    { role: "user", content: "Now the page" },
  ];
  const carried = carryContext(messages);
  assert.equal(carried[1].content, "Done.\n[Work done for this reply: edited server.js; ran npm test (failed)]");
  assert.match(carried[2].content, /^Now the page\n\[This request got no saved reply/);
  assert.equal(messages[1].content, "Done.", "the saved chat is left alone");
  const many = Array.from({ length: 200 }, (_, index) => ({ kind: "command", label: `step ${index} ${"x".repeat(200)}`, status: "done" }));
  const long = carryContext([{ role: "user", content: "Go" }, { role: "assistant", content: "Ok.", activity: { steps: many } }])[1].content;
  assert.ok(long.length < 900);
  assert.match(long, /step 199/);
  const left = carryContext(Array.from({ length: 9 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: `m${index}` })), { minMessages: 1, charBudget: 1, savedAt: "C:/p/.cortex/chats/a.json" });
  assert.match(left[0].content, /7 later messages left out; the whole chat is saved in C:\/p\/\.cortex\/chats\/a\.json/);
});

// Runs turns through the real send path with a stand-in agent.
async function sendWith(t, model, { sessionId = "", state = {}, messages = [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello" }] } = {}) {
  const repoRoot = folder(t);
  const seen = [];
  const provider = () => ({
    available: true, connected: true, sessionId: "", sessionMode: "fresh", setRepoRoot() {}, setApiKey() {}, isInstalled: () => true,
    async chatCompletionStreamRaw(sent) { seen.push(sent); this.sessionId = "s1"; return "Ok."; },
    async chatCompletionAppServerStream(sent) { seen.push(sent); this.sessionId = "s1"; return "Ok."; },
  });
  const config = configFor(repoRoot, { model });
  const service = new DesktopSessionService({ config, repoRoot, codexProvider: provider(), claudeProvider: provider(), agyProvider: provider(), hermesProvider: provider() });
  const store = new ProjectChatStore(repoRoot);
  const key = model.startsWith("codex:") ? "codex_session_id" : "claude_session_id";
  const chatId = store.createChat(messages, { model, providerState: sessionId ? { [key]: sessionId, codex_permission_mode: "full-access", ...state } : {}, permissionMode: "full-access" });
  const send = async (text) => {
    for await (const event of service.sendMessageEvents(text, { chatId, model, permissionMode: "full-access" })) {
      if (event.type === "error") throw new Error(event.detail || event.message || "failed");
    }
    return seen.at(-1);
  };
  return { config, repoRoot, send, store, chatId };
}

test("a new session gets the notes; a resumed Codex one gets them once, when they change", async (t) => {
  const { config, repoRoot, send, store, chatId } = await sendWith(t, "codex:gpt-5.4");
  addProjectNote(config, repoRoot, "The API runs on port 4300");
  const first = await send("Start the API");
  assert.match(first[0].content, /Project notes[^\n]*\n- The API runs on port 4300/);
  assert.equal(first.at(-1).content, "Start the API");
  assert.equal(store.loadChat(chatId).provider_state.notes_version, notesVersion("- The API runs on port 4300"));
  assert.equal((await send("Again")).at(-1).content, "Again");
  addProjectNote(config, repoRoot, "Use tabs");
  assert.match((await send("And now")).at(-1).content, /^And now\n\n\[Cortex: the user's project notes now say:\n- The API runs on port 4300\n- Use tabs\]$/);
  assert.equal(store.loadChat(chatId).messages.at(-2).content, "And now", "the chat keeps only what the user wrote");
  setProjectNotes(config, repoRoot, "");
  assert.match((await send("Bye")).at(-1).content, /removed their project notes/);
  assert.equal((await send("Bye again")).at(-1).content, "Bye again");
});

test("notes typed in Settings are saved by Save settings or by leaving, and refused text is not lost", async (t) => {
  const { openNotes, saveNotes, typeNotes } = await loadWeb(t, "/src/app/notesDrafts.js");
  const repoRoot = folder(t);
  const service = { config: configFor(repoRoot) };
  const ask = async (body) => {
    let answer;
    await handle({ method: "POST", pathname: "/api/projects/notes", body: { repoRoot, ...body }, isLocal: true, service, reply: (status, data) => { answer = { status, ...data }; } });
    if (answer.status !== 200) throw new Error(answer.detail);
    return answer;
  };
  assert.deepEqual(await openNotes(repoRoot, ask), { notes: "", status: "" });
  typeNotes(repoRoot, "- Use tabs");
  // Pressing Save settings takes the focus out of the box, and so does leaving the page.
  assert.equal(await saveNotes(repoRoot, ask), "Saved.");
  assert.equal(projectNotes(service.config, repoRoot), "- Use tabs");
  typeNotes(repoRoot, "- Use tabs\n- Port 4300");
  void saveNotes(repoRoot, ask);
  assert.deepEqual(await openNotes(repoRoot, ask), { notes: "- Use tabs\n- Port 4300", status: "" }, "back at once");

  typeNotes(repoRoot, "the password: hunter2hunter2");
  assert.match(await saveNotes(repoRoot, ask), /^Not saved\. .*secret/);
  const back = await openNotes(repoRoot, ask);
  assert.equal(back.notes, "the password: hunter2hunter2");
  assert.match(back.status, /secret/);
  assert.equal(projectNotes(service.config, repoRoot), "- Use tabs\n- Port 4300");
});
