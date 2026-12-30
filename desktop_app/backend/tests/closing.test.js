"use strict";

// Closing Cortex, or losing it, while an agent works.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { AppConfigStore } = require("../configStore");
const { InterruptError } = require("../providers");
const { loadMain, loadWorker } = require("./support/fakeElectron");
const { auditTrail, makeService, runTurn, tempProject, until } = require("./support/sandbox");

const stopped = (signal) => new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));

test("a command is in the audit trail from the moment it starts", async (t) => {
  let seen = null;
  const service = makeService(tempProject(t), {
    work: async ({ onEvent }) => {
      onEvent("tool_call", { id: "1", name: "Bash", kind: "command", label: "long job", command: "long job" });
      seen = auditTrail(service).map((entry) => `${entry.action} ${entry.command}`);
      onEvent("tool_result", { id: "1", ok: true, exitCode: 0 });
      return "done";
    },
  });
  await runTurn(service);
  assert.deepEqual(seen, ["command_requested long job"]);
  assert.deepEqual(auditTrail(service).map((entry) => entry.action), ["command_requested", "run_command"]);
});

test("closing stops every agent and waits until its work is saved and audited", async (t) => {
  const service = makeService(tempProject(t), {
    work: async ({ repoRoot, signal, onEvent }) => {
      onEvent("tool_call", { id: "1", name: "Bash", kind: "command", label: "long job", command: "long job" });
      fs.writeFileSync(path.join(repoRoot, "half.txt"), "half\n");
      await stopped(signal);
      await new Promise((resolve) => setTimeout(resolve, 100));
      throw new InterruptError("Request interrupted.", "");
    },
  });
  const turn = runTurn(service);
  await until(() => auditTrail(service).length, "the command");
  await service.stopAll();
  const trail = auditTrail(service);
  assert.ok(trail.some((entry) => entry.action === "run_command" && entry.command === "long job"));
  assert.ok(trail.some((entry) => String(entry.path).endsWith("half.txt")));
  assert.deepEqual(service.config.activeRuns, []);
  await assert.rejects(runTurn(service), /closing/i, "nothing new starts");
  await turn;
});

// Works until it is told to stop, then takes a moment and leaves a file.
const slowToStop = async ({ repoRoot, signal }) => {
  await stopped(signal);
  await new Promise((resolve) => setTimeout(resolve, 200));
  fs.writeFileSync(path.join(repoRoot, "late.txt"), "late\n");
  throw new InterruptError("Request interrupted.", "Half");
};

test("closing right after Stop still waits for what the stopped agent did", async (t) => {
  let working = false;
  const service = makeService(tempProject(t), { work: (turn) => { working = true; return slowToStop(turn); } });
  const turn = runTurn(service);
  await until(() => working, "the agent");
  const [chatId] = service.requestRegistry.ids();
  service.interruptChat(chatId);
  await service.stopAll();
  assert.ok(auditTrail(service).some((entry) => String(entry.path).endsWith("late.txt")), "in the trail when closing goes on");
  assert.equal(service.chatStore.loadChat(chatId).messages.at(-1).content, "Half");
  await turn;
});

test("a message waiting for a stopped turn doesn't start an agent while Cortex closes", async (t) => {
  let starts = 0;
  const service = makeService(tempProject(t), { work: (turn) => { starts += 1; return slowToStop(turn); } });
  const turn = runTurn(service);
  await until(() => starts, "the agent");
  const [chatId] = service.requestRegistry.ids();
  service.interruptChat(chatId);
  const next = assert.rejects(runTurn(service, { chatId }), /closing/i);
  await service.stopAll();
  await next;
  await turn;
  assert.deepEqual([starts, service.requestRegistry.ids()], [1, []]);
});

test("after a crash the next start says in the audit trail which run was cut off", (t) => {
  const repoRoot = tempProject(t);
  const config = AppConfigStore.load();
  config.activeRuns = [{ chat_id: "chat-1", repo_root: repoRoot, model: "codex:gpt-5.4", last_user_message: "private text", started_at: "2026-12-28T10:00:00.000Z" }];
  config.save();
  const service = makeService(repoRoot);
  const entries = auditTrail(service);
  assert.deepEqual(entries.map((entry) => entry.action), ["run_cut_off"]);
  assert.equal(entries[0].chat_id ?? entries[0].chatId, "chat-1");
  assert.match(entries[0].detail, /2026-12-28T10:00/);
  assert.ok(!JSON.stringify(entries[0]).includes("private text"));
  makeService(repoRoot, { config: service.config });
  assert.equal(auditTrail(service).length, 1, "said once");
});

test("the worker closes in order when asked, and when the app is gone", async (t) => {
  for (const how of ["shutdown", "disconnect"]) {
    const done = [];
    const exit = t.mock.method(process, "exit", () => { done.push("exit"); });
    const send = loadWorker(t, {
      startBackendServer: async () => ({
        url: "http://127.0.0.1:9612",
        terminalService: { closeAll() {} },
        service: { stopAll: async () => { done.push("agents stopped"); }, approvalRegistry: {}, requestRegistry: { ids: () => ["chat-1"] } },
        close: async () => { done.push("server closed"); },
      }),
    });
    await send("start", { host: "127.0.0.1", port: 9612 });
    if (how === "shutdown") assert.equal((await send("shutdown")).ok, true);
    else process.listeners("disconnect").at(-1)();
    await until(() => done.includes("exit") || (how === "shutdown" && done.length === 2), how);
    assert.deepEqual(done.slice(0, 2), ["agents stopped", "server closed"], how);
    exit.mock.restore();
  }
});

test("Quit on the icon by the clock stops a working agent and records it", async (t) => {
  const service = makeService(tempProject(t), {
    work: async ({ signal, onEvent }) => {
      onEvent("tool_call", { id: "1", name: "Bash", kind: "command", label: "long job", command: "long job" });
      await stopped(signal);
      throw new InterruptError("Request interrupted.", "Half");
    },
  });
  const load = AppConfigStore.load.bind(AppConfigStore);
  t.mock.method(AppConfigStore, "load", () => Object.assign(load(), { keepInTray: true }));
  const main = loadMain(t, {
    onMessage: ({ type, payload }, reply) => {
      if (type === "shutdown") void service.stopAll().then(() => reply({ ok: true }));
      else reply({ url: `http://${payload.host}:9612` });
    },
  });
  main.app.becomeReady();
  const window = await until(() => main.app.windows[0], "the window");
  await main.invoke("desktop:get-config");
  const turn = runTurn(service);
  await until(() => auditTrail(service).length, "the command");
  const [chatId] = service.requestRegistry.ids();

  assert.equal(window.pressClose(), true, "closing the window keeps Cortex");
  const [icon] = await until(() => main.app.icons.length && main.app.icons, "the icon");
  await until(() => !window.isVisible(), "the window to go");
  assert.deepEqual(service.requestRegistry.ids(), [chatId], "the agent works on");

  icon.menu.find((item) => item.label === "Quit Cortex").click();
  assert.deepEqual([main.app.lastQuitPrevented, main.app.icons.length], [true, 0], "waits for the agent, without an icon");
  await until(() => main.app.quits === 2, "the end");
  await turn;
  assert.deepEqual(service.requestRegistry.ids(), []);
  assert.deepEqual(auditTrail(service).map((entry) => `${entry.action} ${entry.command}`), ["command_requested long job", "run_command long job"]);
  const reply = service.chatStore.loadChat(chatId).messages.at(-1);
  assert.deepEqual([reply.content, reply.incomplete], ["Half", true]);
});

test("quitting waits for the backend to stop its agents, but not for ever", async (t) => {
  let answer = null;
  const main = loadMain(t, {
    onMessage: ({ type, payload }, reply) => { if (type === "shutdown") answer = reply; else reply({ url: `http://${payload.host}:9612` }); },
  });
  main.app.becomeReady();
  await until(() => main.app.windows.length, "the window");
  main.app.quit();
  assert.equal(main.app.lastQuitPrevented, true, "not yet");
  // A window that is only hidden keeps a call going: microphone open, voice reading.
  assert.ok(main.app.windows[0].calls.includes("destroy"), "the window is gone at once, not hidden");
  main.app.emit("second-instance");
  main.app.emit("second-instance");
  assert.equal(main.app.relaunches, 1, "started again meanwhile: opens after this one is gone");
  assert.ok(!main.app.windows[0].calls.includes("show"));
  assert.equal(main.workers[0].killed, false);
  await until(() => answer, "the shutdown request");
  answer({ ok: true });
  await until(() => main.app.quits === 2, "the second quit");
  assert.equal(main.app.lastQuitPrevented, false);
  assert.equal(main.workers[0].killed, true);
});
