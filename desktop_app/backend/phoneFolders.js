"use strict";

// Adding a project from a paired phone. It may add what lies beside a project
// that was added on the desktop, or deeper in that same parent folder:
// C:/work/shop opens C:/work/*, not C:/work itself. A project the phone added
// is remembered as such (projectMemory.js) and never opens anything further.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { stricter } = require("./knownChats");
const platform = require("./platform");
const { recall, remember } = require("./projectMemory");

const PHONE_PROJECT_NOTE = "This project was added from your phone, so its new chats start in Supervised. Pick another mode if you trust it.";
const MODE = "supervised";

// Folders that are never worth offering as a project.
const SKIPPED_FOLDERS = new Set(["node_modules", "$recycle.bin", "system volume information", "windows", "programdata"]);
// On top of those, never for a phone.
const SYSTEM_FOLDERS = new Set([...SKIPPED_FOLDERS, "program files", "program files (x86)", "windows.old", "perflogs", "recovery"]);

const same = (a, b) => (platform.isWin ? a.toLowerCase() === b.toLowerCase() : a === b);

// The folder names between `from` and `to`, or null when `to` is not below it.
function stepsBelow(from, to) {
  const relative = path.relative(from, to);
  if (!relative || path.isAbsolute(relative)) return null;
  const steps = relative.split(path.sep);
  return steps[0] === ".." ? null : steps;
}

const contains = (folder, target) => same(folder, target) || Boolean(stepsBelow(folder, target));

function realPath(target) {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return path.resolve(target);
  }
}

// Hidden or marked as the system's own in Windows. Through koffi, as in
// agentJob.js; without it the names below have to do.
let readAttributes;
function isHidden(folder) {
  if (!platform.isWin) return false;
  if (readAttributes === undefined) {
    try {
      readAttributes = require("koffi").load("kernel32.dll").func("uint32_t __stdcall GetFileAttributesW(str16 path)");
    } catch {
      readAttributes = null;
    }
  }
  // Can't be read: 0xffffffff, which has both marks set.
  return Boolean(readAttributes && readAttributes(folder) & (0x2 | 0x4));
}

function isPlainFolder(folder) {
  const name = path.basename(folder).toLowerCase();
  if (/^[.$]/.test(name) || name === "appdata" || SYSTEM_FOLDERS.has(name)) return false;
  // A link is no folder to lstat.
  return Boolean(fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) && !isHidden(folder);
}

// The home folder and what holds it, other people's folders, programs' own
// data, and anything below a hidden or system folder.
function isProtected(real) {
  const home = realPath(os.homedir());
  const people = path.dirname(home);
  if (contains(real, home)) return true;
  if (people !== path.dirname(people) && contains(people, real) && !contains(home, real)) return true;
  if ([path.join(home, "AppData"), realPath(platform.getAppDataDir())].some((folder) => contains(folder, real) || contains(real, folder))) return true;
  return real.split(path.sep).some((name) => name.startsWith(".") || SYSTEM_FOLDERS.has(name.toLowerCase()));
}

const addedByPhone = (repoRoot) => {
  const { data, replaced } = recall(repoRoot, "phone");
  return data || (replaced ? {} : null);
};

// The parent folders of the projects added on the desktop.
function startingPoints(saved) {
  const parents = saved.map(String).filter((root) => !addedByPhone(root)).map((root) => path.dirname(path.resolve(root)));
  return [...new Set(parents)].filter((parent) => platform.isWin || parent !== "/");
}

function phoneMayAdd(saved, target) {
  if (typeof target !== "string" || !path.isAbsolute(target)) return false;
  const folder = path.resolve(target);
  return startingPoints(saved).some((parent) => {
    // By name first: nothing outside is even looked at.
    const steps = stepsBelow(parent, folder);
    if (!steps || !steps.every((_step, index) => isPlainFolder(path.join(parent, ...steps.slice(0, index + 1))))) return false;
    const real = realPath(folder);
    return same(real, path.join(realPath(parent), ...steps)) && !isProtected(real);
  });
}

// The saved project that is this folder, however it is written.
function savedAs(saved, target) {
  const real = realPath(String(target));
  return saved.find((root) => same(realPath(root), real)) || "";
}

// ── What the desktop says and does about them ────────────────────────────

const untold = new WeakMap(); // service -> folders the desktop hasn't mentioned

function phoneProjectsToTell(service) {
  if (!untold.has(service)) {
    untold.set(service, (service.config?.recentRepoRoots || []).filter((root) => addedByPhone(root)?.told === false));
  }
  return untold.get(service).map((root) => ({ name: path.basename(root), path: root }));
}

function phoneProjectsTold(service, folders) {
  phoneProjectsToTell(service);
  for (const root of untold.get(service).filter((entry) => folders.includes(entry))) {
    remember(root, "phone", { ...addedByPhone(root), told: true });
  }
  untold.set(service, untold.get(service).filter((entry) => !folders.includes(entry)));
}

function addFromPhone(service, folder, phone) {
  const root = path.resolve(folder);
  phoneProjectsToTell(service);
  // First, so that it can never pass for one the desktop added.
  if (!remember(root, "phone", { by: phone, at: Date.now(), told: false })) throw new Error("Cortex can't write in its own folder, so nothing was added.");
  service.setRepoRoot(root);
  service.recordAuditEntry({ source: "user", action: "project_added", detail: `${root}; by ${phone}` }, root);
  untold.get(service).push(root);
}

// The mode new chats start in: Supervised at most in a phone's project, until
// a looser one is picked for it on the desktop.
function modeForNewChats(repoRoot, standard) {
  const added = addedByPhone(repoRoot);
  return added && !added.trusted ? stricter(standard, MODE) : standard;
}

function modePickedOnDesktop(repoRoot, mode) {
  const added = addedByPhone(repoRoot);
  if (added && !added.trusted && stricter(mode, MODE) !== mode) remember(repoRoot, "phone", { ...added, trusted: true });
}

module.exports = {
  PHONE_PROJECT_NOTE, SKIPPED_FOLDERS, addFromPhone, modeForNewChats, modePickedOnDesktop, phoneMayAdd, phoneProjectsToTell, phoneProjectsTold, savedAs, startingPoints,
};
