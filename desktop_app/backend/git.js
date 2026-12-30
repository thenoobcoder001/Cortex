"use strict";

// The only place where Cortex itself runs git. A project can come from
// anybody, and its .git/config and .gitattributes can name programs that git
// starts while it reads (a file monitor, filters, diff tools, hooks). They are
// for the person to run, never for looking at a project.

const { execFile, spawnSync } = require("node:child_process");
const { which } = require("./providers");

const NEVER_RUN = {
  "safe.directory": "*",
  "core.fsmonitor": "false",
  "core.hooksPath": "/dev/null",
  "diff.external": "",
};

const NO_NETWORK = {
  GIT_ALLOW_PROTOCOL: "", // no way to fetch is allowed, whatever the config says
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
};

// Settings as environment variables: with `-c name=value` a "=" in the name of
// a filter would split it in the wrong place.
function asEnv(settings) {
  const env = { GIT_CONFIG_COUNT: String(Object.keys(settings).length) };
  Object.entries(settings).forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

function run(args, cwd, settings) {
  // By its full path: for a bare name Windows looks in the project folder first.
  const git = which("git");
  if (!git) return Promise.reject(new Error("Git is not installed."));
  return new Promise((resolve, reject) => {
    // execFile, not exec: no shell sits between us and git, so nothing in the
    // arguments can be read as shell syntax.
    execFile(git, ["--no-pager", "--no-optional-locks", ...args], {
      cwd, encoding: "utf8", timeout: 10000, windowsHide: true, env: { ...process.env, ...NO_NETWORK, ...asEnv(settings) },
    }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error(stderr || error.message || String(error)), { code: error.code }));
      else resolve(stdout || "");
    });
  });
}

// Filters the project defines itself are switched off; one the person has set
// up (Git LFS) keeps the person's own programs.
async function filterSettings(repoRoot) {
  let listed = "";
  try {
    listed = await run(["config", "-z", "--show-scope", "--get-regexp", "^filter\\."], repoRoot, NEVER_RUN);
  } catch (error) {
    if (error.code !== 1) throw error; // 1: there are none
  }
  const own = {};
  const settings = {};
  const parts = listed.split("\0");
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [key, value = "true"] = parts[at + 1].split(/\n([\s\S]*)/);
    if (["system", "global"].includes(parts[at])) {
      own[key] = value;
      continue;
    }
    settings[key] = "";
    settings[`${key.slice(0, key.lastIndexOf("."))}.required`] = "false"; // else git stops at one that is off
  }
  for (const key of Object.keys(settings)) if (own[key]) settings[key] = own[key];
  return settings;
}

// Runs git commands that only read, one after the other's setup: returns a
// function that takes the arguments of one command.
async function readOnlyGit(repoRoot) {
  const settings = { ...NEVER_RUN, ...await filterSettings(repoRoot) };
  return (args) => run(args, repoRoot, settings);
}

// The files under `name` that Git keeps: [] when there are none, no Git or no
// repository, null when Git could not say. Waits for the answer.
function trackedFiles(repoRoot, name) {
  const git = which("git");
  if (!git) return [];
  const { status, stdout, stderr } = spawnSync(git, ["--no-pager", "--no-optional-locks", "ls-files", "-z", "--", name], {
    cwd: repoRoot, encoding: "utf8", timeout: 10000, windowsHide: true, env: { ...process.env, LC_ALL: "C", ...NO_NETWORK, ...asEnv(NEVER_RUN) },
  });
  if (status === 0) return stdout.split("\0").filter(Boolean);
  return /not a git repository/i.test(stderr || "") ? [] : null;
}

const noDiffPrograms = ["--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=dirty"];

module.exports = { noDiffPrograms, readOnlyGit, trackedFiles };
