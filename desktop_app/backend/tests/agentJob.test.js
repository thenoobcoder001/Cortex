"use strict";

// A stand-in backend starts a stand-in agent with the app's own code; the agent
// starts a program that would outlive both. The program holds a connection to
// this test, so its end is seen without looking up any process number.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const windowsOnly = { skip: process.platform !== "win32", timeout: 60000 };
const providers = path.join(__dirname, "..", "providers.js");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PROGRAM = `const socket = require("node:net").connect(process.argv[2]); socket.on("close", () => process.exit()); socket.on("error", () => process.exit());`;
// `detached`: Node ends its other children itself, Claude and Codex do not.
const AGENT = `const { spawn } = require("node:child_process");
spawn(process.execPath, [require("node:path").join(__dirname, "program.js"), process.argv[2]], { detached: true, stdio: "ignore" }).unref();
if (process.argv[3] === "stays") setInterval(() => {}, 1000); else setTimeout(() => process.exit(0), 1000);`;
const agentJob = path.join(__dirname, "..", "agentJob.js");
// As electron/main.js and electron/backend-worker.js do it.
const MAIN = `const backend = require("node:child_process").fork(require("node:path").join(__dirname, "backend.js"), process.argv.slice(2));
backend.on("message", (message) => { if (message === "left running") require(${JSON.stringify(agentJob)}).letChildrenStay(backend); else process.send(message); });
process.on("message", () => backend.kill());`;
const BACKEND = `const { spawnCommand } = require(${JSON.stringify(providers)});
require(${JSON.stringify(agentJob)}).setLeftRunningHandler(() => process.send("left running"));
process.on("disconnect", () => process.exit());
const agent = spawnCommand(process.argv[2], process.argv.slice(3), { stdio: "ignore" });
agent.on("exit", () => setTimeout(() => process.send("agent ended"), 200));
setInterval(() => {}, 1000);`;

async function start(t, mode, { shim = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-job-"));
  const pipe = `\\\\.\\pipe\\${path.basename(dir)}`;
  for (const [name, code] of [["program.js", PROGRAM], ["agent.js", AGENT], ["backend.js", BACKEND], ["main.js", MAIN]]) fs.writeFileSync(path.join(dir, name), code);
  fs.writeFileSync(path.join(dir, "agent.cmd"), `@"${process.execPath}" "%~dp0agent.js" %*\r\n`);
  const server = net.createServer();
  const connected = new Promise((resolve) => server.once("connection", resolve));
  await new Promise((resolve) => server.listen(pipe, resolve));
  const agent = shim ? [path.join(dir, "agent.cmd")] : [process.execPath, path.join(dir, "agent.js")];
  const main = spawn(process.execPath, [path.join(dir, "main.js"), ...agent, pipe, mode], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  let program = null;
  t.after(async () => {
    program?.destroy(); // the program ends itself when its connection does
    if (main.exitCode === null) main.kill();
    server.close();
    await wait(300);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  program = await connected;
  program.on("error", () => {});
  const ended = new Promise((resolve) => program.once("close", resolve));
  return { main, endedWithin: (ms) => Promise.race([ended.then(() => true), wait(ms).then(() => false)]) };
}

for (const shim of [false, true]) {
  for (const whole of [false, true]) {
    test(`what a working agent started ends when ${whole ? "Cortex" : "only the backend"} is killed (${shim ? ".cmd shim" : ".exe"})`, windowsOnly, async (t) => {
      const { main, endedWithin } = await start(t, "stays", { shim });
      assert.equal(await endedWithin(1000), false, "runs while the agent works");
      if (whole) main.kill(); else main.send("kill the backend");
      assert.equal(await endedWithin(3000), true, "ends with it");
    });
  }
}

for (const whole of [false, true]) {
  test(`what an agent leaves running when it ends by itself outlives ${whole ? "Cortex" : "the backend"}`, windowsOnly, async (t) => {
    const { main, endedWithin } = await start(t, "ends");
    await new Promise((resolve) => main.once("message", resolve));
    assert.equal(await endedWithin(500), false, "outlives the agent");
    if (whole) main.kill(); else main.send("kill the backend");
    assert.equal(await endedWithin(2000), false);
  });
}

test("Windows' job functions can be reached", windowsOnly, () => {
  const { windowsApi } = require("../agentJob");
  assert.ok(windowsApi(), "koffi is missing: nothing would end after a crash");
});

test("an agent that cannot start fails as with spawn()", async () => {
  const { spawnAgent } = require("../agentJob");
  const missing = spawnAgent("cortex-no-such-program", [], { stdio: "ignore" });
  const error = await new Promise((resolve) => missing.once("error", resolve));
  assert.equal(error.code, "ENOENT");
  assert.throws(() => spawnAgent("", [], {}), /ERR_INVALID_ARG_VALUE|cannot be empty/);
});

test("without the job functions the agent runs all the same, and the audit trail says it once", windowsOnly, async () => {
  const file = require.resolve("../agentJob");
  const { DesktopSessionService } = require("../sessionService");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cortex-nojob-"));
  const koffi = require.resolve("koffi");
  const before = require.cache[koffi];
  delete require.cache[file];
  require.cache[koffi] = { id: koffi, loaded: true, exports: { load: () => { throw new Error("cannot open shared object"); } } };
  try {
    const { spawnAgent, setProblemHandler } = require("../agentJob");
    const entries = [];
    setProblemHandler(({ detail, repoRoot }) => entries.push(DesktopSessionService.prototype.recordAuditEntry.call({ repoRoot: "" }, { source: "cortex", action: "crash_cleanup_off", success: false, detail }, repoRoot)));
    for (let run = 0; run < 2; run += 1) {
      const agent = spawnAgent(process.execPath, ["-e", "process.exit(7)"], { cwd: repo, stdio: "ignore" });
      assert.equal(await new Promise((resolve) => agent.once("exit", resolve)), 7);
    }
    assert.equal(entries.length, 1);
    const trail = fs.readFileSync(path.join(require("../projectData").projectDataDir(repo, "audit"), "audit.jsonl"), "utf8").trim().split("\n");
    assert.equal(trail.length, 1);
    assert.match(trail[0], /will go on without it.*cannot open shared object/);
  } finally {
    delete require.cache[file];
    if (before) require.cache[koffi] = before; else delete require.cache[koffi];
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
