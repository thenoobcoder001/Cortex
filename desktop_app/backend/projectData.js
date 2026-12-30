"use strict";

// Where Cortex keeps what belongs to a project: its chats, undo copies, plans
// and audit trail. In the app's own folder, one folder per project, so nothing
// of Cortex shows up between a person's files or in their Git changes:
//
//   projects/<name of the project>-<hash>/{chats,plans,audit}
//
// Older versions kept all of this in <project>/.cortex. It is moved here the
// first time the project is used. What is committed to Git there is copied
// instead, so nobody finds deleted files in their next commit.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const platform = require("./platform");
const { identify } = require("./projectMemory");

const OLD_FOLDER = ".cortex";
const PARTS = ["chats", "plans", "audit"];

const looked = new Set(); // projects whose old folder was looked at in this run
const staysOld = new Set(); // parts that could not be moved: used where they are until the next start

const projectsDir = () => path.join(platform.getAppDataDir(), "projects");

const names = new Map(); // where the data of a project was found or will be

// Found by the disk's own number of the project's folder. So a project that is
// renamed or moved on its disk keeps its data, and another folder put in its
// place starts with none.
function folderOf({ path: real, folder, key }) {
  const id = crypto.createHash("sha256").update(folder || key).digest("hex").slice(0, 16);
  const all = projectsDir();
  const at = path.join(all, id);
  if (!names.has(at)) {
    let there = [];
    try {
      there = fs.readdirSync(all);
    } catch { /* the first project */ }
    const name = path.basename(real).replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
    names.set(at, there.find((entry) => entry.endsWith(`-${id}`)) || `${name}-${id}`);
  }
  return path.join(all, names.get(at));
}

const isRealFolder = (folder) => {
  try {
    return fs.lstatSync(folder).isDirectory();
  } catch {
    return false;
  }
};

const committed = new Set(); // what Git was found to keep, so it is asked once

// Whether Git keeps any of this. Unsure counts as yes: then it is left there.
function inGit(root, name) {
  const id = path.join(root, name);
  if (committed.has(id)) return true;
  // Here, because git.js needs the providers, and those need this file.
  if (require("./git").trackedFiles(root, name)?.length === 0) return false;
  committed.add(id);
  return true;
}

function sameFiles(from, to) {
  return fs.readdirSync(from, { withFileTypes: true }).every((entry) => {
    const [a, b] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) return isRealFolder(b) && sameFiles(a, b);
    return !entry.isFile() || fs.readFileSync(a).equals(fs.readFileSync(b));
  });
}

// Whole or not at all: under its real name only once every file is there.
function copyWhole(from, to) {
  const half = `${to}.${process.pid}.part`;
  try {
    fs.rmSync(half, { recursive: true, force: true });
    // Links are left out: they lead to files that are not Cortex's.
    fs.cpSync(from, half, { recursive: true, preserveTimestamps: true, filter: (file) => !fs.lstatSync(file).isSymbolicLink() });
    if (!sameFiles(from, half)) throw new Error("The copy is not complete.");
    fs.renameSync(half, to);
  } catch (error) {
    fs.rmSync(half, { recursive: true, force: true });
    throw error;
  }
}

function movePart(from, to, keepOld) {
  if (!isRealFolder(from) || fs.existsSync(to)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (!keepOld) {
    try {
      fs.renameSync(from, to);
      return;
    } catch {
      if (fs.existsSync(to) || !isRealFolder(from)) return; // another Cortex was first
    }
  }
  copyWhole(from, to); // on another disk, or a program holds one of the files
  if (!keepOld) {
    try {
      fs.rmSync(from, { recursive: true, force: true });
    } catch { /* in use: a copy stays behind, and is not read again */ }
  }
}

// Tests start real backends, some on the folder they run in. Their app folder is
// thrown away, so a real project must never be emptied into it.
function mayChange(root) {
  if (!process.env.NODE_TEST_CONTEXT) return true;
  const inside = path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(root));
  return Boolean(inside) && !inside.startsWith("..") && !path.isAbsolute(inside);
}

function takeOver(root, dir, key) {
  const old = path.join(root, OLD_FOLDER);
  if (!isRealFolder(old) || !mayChange(root)) return;
  const waiting = PARTS.filter((part) => isRealFolder(path.join(old, part)) && !fs.existsSync(path.join(dir, part)));
  const keepOld = waiting.length > 0 && inGit(root, OLD_FOLDER);
  for (const part of waiting) {
    try {
      movePart(path.join(old, part), path.join(dir, part), keepOld);
    } catch (error) {
      console.warn(`Cortex's ${part} stay in ${old} for now: ${error.message}`);
      staysOld.add(`${key}|${part}`);
    }
  }
  removeIfEmpty(old);
}

function removeIfEmpty(folder) {
  try {
    fs.rmdirSync(folder);
  } catch { /* something else is in it */ }
}

// The folder for one of PARTS. It may not exist yet.
function projectDataDir(repoRoot, part) {
  const root = path.resolve(repoRoot);
  const project = identify(root);
  const dir = folderOf(project);
  const seen = `${project.key}|${dir}`;
  if (!looked.has(seen)) {
    looked.add(seen);
    takeOver(root, dir, project.key);
  }
  return path.join(staysOld.has(`${project.key}|${part}`) ? path.join(root, OLD_FOLDER) : dir, part);
}

// Deletes what Cortex keeps for a project (chats, undo copies, plans) except
// the audit trail. False when there was nothing to delete.
function deleteProjectData(repoRoot) {
  const old = path.join(path.resolve(repoRoot), OLD_FOLDER);
  let names = [];
  try {
    if (isRealFolder(old) && mayChange(repoRoot)) names = fs.readdirSync(old).filter((name) => name !== "audit");
  } catch { /* no reading it: nothing to delete there */ }
  const targets = [projectDataDir(repoRoot, "chats"), projectDataDir(repoRoot, "plans"), ...names.map((name) => path.join(old, name))];
  const there = targets.filter((target) => fs.existsSync(target));
  for (const target of there) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // Ignore individual cleanup failures and continue.
    }
  }
  return there.length > 0;
}

module.exports = { OLD_FOLDER, deleteProjectData, inGit, mayChange, projectDataDir, removeIfEmpty };
