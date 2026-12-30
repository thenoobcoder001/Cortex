"use strict";

// What an agent started must end when Cortex does, also when Cortex crashes or
// is ended in Task Manager and none of its code runs any more.
//
// Windows ends the agent itself then (Node sees to that), but not the commands
// the agent started. So every agent gets a job object: whatever it starts, at
// any depth, belongs to the job, and Windows ends all of it when the last
// handle to the job closes. Only this process has one, and a process that
// dies has its handles closed. Nothing is ever ended by its process number.
//
// Outside the job, on purpose:
// - The terminal panel and the Android emulator: they are not started here.
// - What an agent leaves running when it ends, such as a dev server or an
//   editor. It is let go at that moment and outlives Cortex, as before.
//
// Windows only, and through koffi, which the speech engine brings along.
// Without it agents run as before, minus the clean-up after a crash, and the
// audit trail says so.

const { spawn } = require("node:child_process");
const platform = require("./platform");

const EXTENDED_LIMITS = 9; // JobObjectExtendedLimitInformation
const LIMITS_BYTES = process.arch === "ia32" ? 112 : 144;
const LIMIT_FLAGS_AT = 16;
const KILL_ON_CLOSE = 0x2000;
// Children start outside the job. Not while the agent runs: Git Bash moves
// every command out of a job that merely allows it.
const LET_GO = 0x0800 | 0x1000;
const ACCOUNTING = 1; // JobObjectBasicAccountingInformation
const ACCOUNTING_BYTES = 48;
const ACTIVE_PROCESSES_AT = 40;
// PROCESS_TERMINATE | PROCESS_SET_QUOTA to put it in a job, and
// PROCESS_QUERY_LIMITED_INFORMATION to ask which job it is in.
const PROCESS_QUERY = 0x1000;
const PROCESS_ACCESS = 0x0001 | 0x0100 | PROCESS_QUERY;
const HIGHEST_HANDLE = 65536;

let api; // undefined: not tried yet, null: not available
let apiError = "";
let nodeJobOpened = false;
let onProblem = null; // ({ detail, repoRoot }) -> audit
let onLeftRunning = null; // an agent ended, something it started goes on
const told = new Set(); // project folders whose audit trail has it already

function windowsApi() {
  if (api !== undefined) return api;
  api = null;
  if (!platform.isWin) return api;
  try {
    const kernel32 = require("koffi").load("kernel32.dll");
    api = {
      createJob: kernel32.func("intptr_t __stdcall CreateJobObjectW(void *security, void *name)"),
      setInfo: kernel32.func("int __stdcall SetInformationJobObject(intptr_t job, int kind, void *info, uint32_t size)"),
      getInfo: kernel32.func("int __stdcall QueryInformationJobObject(intptr_t job, int kind, void *info, uint32_t size, void *written)"),
      openProcess: kernel32.func("intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)"),
      assign: kernel32.func("int __stdcall AssignProcessToJobObject(intptr_t job, intptr_t process)"),
      isInJob: kernel32.func("int __stdcall IsProcessInJob(intptr_t process, intptr_t job, _Out_ int *result)"),
      close: kernel32.func("int __stdcall CloseHandle(intptr_t handle)"),
    };
  } catch (error) {
    apiError = String(error?.message || error).split("\n")[0];
  }
  return api;
}

function problem(what, repoRoot = "") {
  const detail = `If Cortex crashes now, commands an agent is running will go on without it. ${what}`;
  console.warn("agentJob:", detail);
  if (!onProblem || told.has(repoRoot)) return;
  told.add(repoRoot);
  try { onProblem({ detail, repoRoot }); } catch { /* the agent matters more */ }
}

function setFlags(win, job, change) {
  const limits = Buffer.alloc(LIMITS_BYTES);
  if (!win.getInfo(job, EXTENDED_LIMITS, limits, limits.length, null)) return false;
  limits.writeUInt32LE(change(limits.readUInt32LE(LIMIT_FLAGS_AT)) >>> 0, LIMIT_FLAGS_AT);
  return win.setInfo(job, EXTENDED_LIMITS, limits, limits.length) !== 0;
}

function anyoneIn(win, job) {
  const info = Buffer.alloc(ACCOUNTING_BYTES);
  return !win.getInfo(job, ACCOUNTING, info, info.length, null) || info.readUInt32LE(ACTIVE_PROCESSES_AT) > 0;
}

// Node keeps a job of its own for what it spawns, so that its children end with
// it. Those jobs nest: an agent, and so all that is in its job, is also in the
// job of this process and in that of the app's main process, and would still
// end when Cortex is closed. Node does not hand out its job. It is found by
// asking, of this process's own handles only, which is a job with `child` in it.
function openNodeJob(win, child) {
  if (nodeJobOpened) return true;
  const result = [0];
  for (let handle = 4; handle < HIGHEST_HANDLE; handle += 4) {
    result[0] = 0;
    if (win.isInJob(child, handle, result) && result[0]) {
      nodeJobOpened = setFlags(win, handle, (flags) => flags & ~KILL_ON_CLOSE);
      break;
    }
  }
  return nodeJobOpened;
}

/**
 * For the main process, once an agent has left something running: from now on
 * its child processes don't end with it by themselves. The backend, the only
 * one, ends itself when it loses the main process, and the agents end with it.
 */
function letChildrenStay(worker) {
  const win = worker?.pid && worker.exitCode === null ? windowsApi() : null;
  const child = win ? win.openProcess(PROCESS_QUERY, 0, worker.pid) : 0;
  if (!child) return false;
  const opened = openNodeJob(win, child);
  win.close(child);
  return opened;
}

function letGo(win, job, agent) {
  if (anyoneIn(win, job)) {
    // If the limit cannot be lifted, the job stays open: closing it would end
    // what is still running.
    if (!setFlags(win, job, () => LET_GO)) return;
    win.close(job);
    if (!openNodeJob(win, agent)) console.warn("agentJob: what an agent left running will end with Cortex");
    onLeftRunning?.();
  } else {
    win.close(job);
  }
  win.close(agent);
}

/**
 * spawn() for an agent: when this process ends, however it ends, the agent and
 * everything it started end too.
 */
function spawnAgent(file, args, options) {
  // All that takes time comes first: what the agent starts before it is in the
  // job stays outside. This leaves it well under a millisecond.
  const win = windowsApi();
  const job = win ? win.createJob(null, null) : 0;
  const ready = job && setFlags(win, job, () => KILL_ON_CLOSE);
  let child;
  try {
    child = spawn(file, args, options);
  } catch (error) {
    if (job) win.close(job);
    throw error;
  }
  if (!job) {
    if (platform.isWin && child.pid) problem(apiError ? `Windows' job functions could not be loaded: ${apiError}` : "Windows gave no job object.", options?.cwd);
    return child;
  }
  // Same tick as spawn(): Node still holds the process, so its number cannot
  // belong to another one yet.
  const agent = child.pid ? win.openProcess(PROCESS_ACCESS, 0, child.pid) : 0;
  if (ready && agent && win.assign(job, agent)) {
    child.once("exit", () => letGo(win, job, agent));
  } else {
    if (child.pid) problem("Windows did not let the agent into its job object.", options?.cwd);
    if (agent) win.close(agent);
    win.close(job);
  }
  return child;
}

module.exports = {
  spawnAgent,
  letChildrenStay,
  windowsApi,
  setProblemHandler: (handler) => { onProblem = handler; },
  setLeftRunningHandler: (handler) => { onLeftRunning = handler; },
};
