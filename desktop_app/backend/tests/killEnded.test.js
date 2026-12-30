"use strict";

// Once a process has ended, Windows may give its number to another program.
// Cortex must not end that one in its place.

const test = require("node:test");
const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const { once } = require("node:events");

// The commands Cortex would run to end a process.
function watchKills(t) {
  const asked = [];
  t.mock.method(childProcess, "spawnSync", (command, args) => { asked.push([command, ...args].join(" ")); return { status: 0 }; });
  for (const file of ["../platform", "../terminalService"]) delete require.cache[require.resolve(file)];
  t.after(() => { for (const file of ["../platform", "../terminalService"]) delete require.cache[require.resolve(file)]; });
  const platform = require("../platform");
  platform.isWin = true;
  return { asked, platform };
}

test("a process that has ended is not ended again by its number", async (t) => {
  const { asked, platform } = watchKills(t);
  const ended = childProcess.spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(ended, "exit");
  platform.killProcessTree(ended);
  assert.deepEqual(asked, []);

  const running = childProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => running.kill());
  platform.killProcessTree(running);
  assert.deepEqual(asked, [`taskkill /pid ${running.pid} /T /F`]);
});

test("closing a terminal whose shell has ended leaves its old number alone", (t) => {
  const { asked } = watchKills(t);
  const { TerminalService } = require("../terminalService");
  const service = new TerminalService();
  const session = (status, pid) => ({ status, child: { pid, kill() {} }, history: "", sizes: [], total: 0 });
  service.sessions.set(service.key("ended"), session("exited", 4001));
  service.sessions.set(service.key("open"), session("running", 4002));
  service.close("ended");
  service.close("open");
  assert.deepEqual(asked, ["taskkill /pid 4002 /T /F"]);
});
