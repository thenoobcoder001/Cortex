"use strict";

// What an agent did stays in the audit trail and the chat however it ends.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { projectDataDir } = require("../projectData");
const { ProjectChatStore } = require("../chatStore");
const { InterruptError } = require("../providers");
const { auditTrail, makeService, runTurn, tempProject, until } = require("./support/sandbox");

const stopped = (signal) => new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
const actions = (service) => auditTrail(service).map((entry) => `${entry.action} ${entry.command || entry.path}`.trim());

// Runs one command, writes one file, says something, then ends as told.
const agentThat = (end) => async ({ repoRoot, signal, onEvent }) => {
  onEvent("tool_call", { id: "1", name: "Bash", kind: "command", label: "npm test", command: "npm test" });
  onEvent("tool_result", { id: "1", ok: true, exitCode: 0 });
  fs.writeFileSync(path.join(repoRoot, "made.txt"), "by the agent\n");
  return end(signal);
};

const endings = {
  "an error": async () => { throw new Error("the CLI crashed"); },
  "a usage limit": async () => { throw new Error("claude CLI failed: You've hit your usage limit"); },
  Stop: async (signal) => { await stopped(signal); throw new InterruptError("Request interrupted.", "Half an"); },
};

for (const [name, end] of Object.entries(endings)) {
  test(`${name}: commands and file changes are audited and kept with the chat`, async (t) => {
    const service = makeService(tempProject(t), { work: agentThat(end) });
    let chatId = "";
    const events = await runTurn(service, {}, (event) => {
      chatId ||= event.chatId;
      if (name === "Stop" && event.type === "tool_result") setTimeout(() => service.interruptChat(chatId), 50);
    });
    assert.equal(events.at(-1).type, name === "Stop" ? "interrupted" : "error");
    const trail = actions(service);
    assert.ok(trail.some((line) => line === "run_command npm test"), `command in ${trail}`);
    assert.ok(trail.some((line) => line.endsWith("made.txt")), `file change in ${trail}`);

    const reply = new ProjectChatStore(service.repoRoot).loadChat(chatId).messages.at(-1);
    assert.equal(reply.role, "assistant", "the steps so far are kept");
    assert.equal(reply.incomplete, true);
    assert.equal(reply.activity.length ?? reply.activity.steps?.length ?? 1, 1);
    assert.ok(reply.turnChanges, "with the diff");
    assert.equal(service.requestRegistry.has(chatId), false);
  });
}

test("every command is audited, also after the 300 steps the reply shows", async (t) => {
  const service = makeService(tempProject(t), {
    work: async ({ onEvent }) => {
      for (let at = 1; at <= 310; at += 1) {
        onEvent("tool_call", { id: String(at), name: "Bash", kind: "command", label: `step ${at}`, command: `step ${at}` });
        onEvent("tool_result", { id: String(at), ok: true, exitCode: 0 });
      }
      onEvent("tool_call", { id: "last", name: "Bash", kind: "command", label: "never ends", command: "never ends" });
      return "done";
    },
  });
  await runTurn(service);
  const commands = auditTrail(service).filter((entry) => entry.action === "run_command").map((entry) => entry.command);
  assert.equal(commands.length, 311);
  assert.equal(commands.at(-1), "never ends");
});

test("a chat deleted while it runs stays deleted; what it did is still audited", async (t) => {
  const service = makeService(tempProject(t), { work: agentThat(endings.Stop) });
  let chatId = "";
  await runTurn(service, {}, (event) => {
    chatId ||= event.chatId;
    if (event.type === "tool_result") setTimeout(() => service.deleteChat(chatId), 50);
  });
  assert.equal(new ProjectChatStore(service.repoRoot).loadChat(chatId), null);
  assert.ok(actions(service).some((line) => line.endsWith("made.txt")));
});

test("Stop before the agent started blames nobody else's change on it", async (t) => {
  let starts = 0;
  const service = makeService(tempProject(t), { work: async () => { starts += 1; return "done"; } });
  const scan = service.scanRepoState.bind(service);
  let scans = 0;
  service.scanRepoState = async (...args) => {
    const state = await scan(...args);
    scans += 1;
    if (scans === 1) fs.writeFileSync(path.join(service.repoRoot, "typed-by-user.txt"), "mine\n");
    return state;
  };
  let chatId = "";
  await runTurn(service, {}, (event) => {
    if (event.type === "user_message") { chatId = event.chatId; setImmediate(() => service.interruptChat(chatId)); }
  });
  assert.equal(starts, 0);
  assert.deepEqual(actions(service), []);
  assert.ok(!service.chatStore.loadChat(chatId).messages.some((message) => message.turnChanges), "nothing to undo");
});

const copies = (service, chatId) => fs.existsSync(path.join(projectDataDir(service.repoRoot, "chats"), "turns", chatId));

test("a chat deleted while its finished answer is recorded stays deleted, with its undo copies", async (t) => {
  const service = makeService(tempProject(t), { work: agentThat(async () => "done") });
  const scan = service.scanRepoState.bind(service);
  service.onTurnEnd = () => assert.fail("no notice about a deleted chat: there is nothing to open");
  let chatId = "";
  let scans = 0;
  service.scanRepoState = async (...args) => {
    const state = await scan(...args);
    scans += 1;
    if (scans === 2) service.deleteChat(chatId);
    return state;
  };
  await runTurn(service, {}, (event) => { chatId ||= event.chatId; });
  assert.deepEqual([service.listChats().length, copies(service, chatId)], [0, false]);
  assert.ok(actions(service).some((line) => line.endsWith("made.txt")), "what it did is still audited");
});

test("a chat deleted straight after Stop stays deleted, with its undo copies", async (t) => {
  const service = makeService(tempProject(t), { work: agentThat(endings.Stop) });
  let chatId = "";
  await runTurn(service, {}, (event) => {
    chatId ||= event.chatId;
    if (event.type === "tool_result") setTimeout(() => { service.interruptChat(chatId); service.deleteChat(chatId); }, 50);
  });
  assert.deepEqual([service.listChats().length, copies(service, chatId)], [0, false]);
  assert.ok(actions(service).some((line) => line.endsWith("made.txt")));

  // A phone that still shows it can write in it again; that reply is kept.
  service.codexProvider.work = async () => "back";
  await runTurn(service, { chatId });
  assert.equal(service.chatStore.loadChat(chatId).messages.at(-1).content, "back");
});

test("a permission mode lowered while the agent works is still there when the turn ends", async (t) => {
  for (const end of [async () => "done", endings.Stop]) {
    let chatId = "";
    const service = makeService(tempProject(t), { work: async (turn) => {
      service.updateChatPreferences({ chatId, permissionMode: "read-only" });
      if (end === endings.Stop) setTimeout(() => service.interruptChat(chatId), 20);
      return end(turn.signal);
    } });
    await runTurn(service, {}, (event) => { chatId ||= event.chatId; });
    assert.equal(service.chatStore.loadChat(chatId).permission_mode, "read-only");
    assert.equal(service.listChats()[0].permissionMode, "read-only");
    assert.equal(actions(service).filter((line) => line.startsWith("permission_mode_changed")).length, 1);
  }
});

test("an error says what had been written, as it was saved, for a call to read", async (t) => {
  const service = makeService(tempProject(t), { work: async ({ onOutput }) => { onOutput("Half an answer"); throw new Error("the CLI crashed"); } });
  const last = (await runTurn(service)).at(-1);
  assert.equal(last.type, "error");
  assert.equal(last.partialText, "Half an answer");
  assert.equal(last.snapshot.messages.at(-1).content, "Half an answer");
});

// Undo gives back what the turn did up to its end, not just what was there
// when the chat was deleted.
for (const [name, end, last] of [["finished", async () => "done", "done"], ["stopped", endings.Stop, "Half an"]]) {
  test(`a chat brought back after its turn ${name} has the reply and its undo copies`, async (t) => {
    const service = makeService(tempProject(t), { work: agentThat(end) });
    const scan = service.scanRepoState.bind(service);
    let chatId = "";
    let scans = 0;
    service.scanRepoState = async (...args) => {
      const state = await scan(...args);
      scans += 1;
      if (name === "finished" && scans === 2) service.deleteChat(chatId, null, { keep: true });
      return state;
    };
    await runTurn(service, {}, (event) => {
      chatId ||= event.chatId;
      if (name === "stopped" && event.type === "tool_result") setTimeout(() => service.deleteChat(chatId, null, { keep: true }), 50);
    });
    assert.deepEqual([service.listChats().length, copies(service, chatId)], [0, false], "deleted until Undo");

    service.restoreChat(chatId);
    const reply = service.chatStore.loadChat(chatId).messages.at(-1);
    assert.equal(reply.content, last);
    assert.equal(service.listChats().length, 1);
    assert.equal(service.getTurnDiff({ chatId, turnId: reply.turnChanges.id }).files[0].path, "made.txt");
    assert.deepEqual(service.requestRegistry.ids(), []);

    // What happens in it from now on is saved as before.
    service.codexProvider.work = async ({ repoRoot }) => { fs.writeFileSync(path.join(repoRoot, "more.txt"), "more"); return "more"; };
    await runTurn(service, { chatId });
    const next = service.chatStore.loadChat(chatId).messages.at(-1);
    assert.equal(next.content, "more");
    assert.ok(service.getTurnDiff({ chatId, turnId: next.turnChanges.id }).files.length);
  });
}

test("Undo in the middle of a turn's ending, and after a phone wrote in the deleted chat", async (t) => {
  let finish = null;
  const service = makeService(tempProject(t), { work: async ({ signal }) => { await stopped(signal); await new Promise((resolve) => { finish = resolve; }); throw new InterruptError("Request interrupted.", "Half"); } });
  let chatId = "";
  const turn = runTurn(service, {}, (event) => { chatId ||= event.chatId; });
  await until(() => chatId && service.requestRegistry.has(chatId), "the turn");
  await new Promise((resolve) => setTimeout(resolve, 300));
  service.deleteChat(chatId, null, { keep: true });
  await until(() => finish, "the stop");
  service.restoreChat(chatId);
  finish();
  await turn;
  assert.equal(service.chatStore.loadChat(chatId).messages.at(-1).content, "Half", "saved by the turn itself");

  service.deleteChat(chatId, null, { keep: true });
  service.saveTurnEnd(chatId, () => assert.fail("an older ending over the phone's message"));
  service.codexProvider.work = async () => "to the phone";
  await runTurn(service, { chatId });
  service.restoreChat(chatId);
  assert.equal(service.chatStore.loadChat(chatId).messages.at(-1).content, "to the phone");
});
