"use strict";

// What Cortex itself knows about a project, kept in the app's own folder. A
// project can come from anybody (a download, a clone, a shared drive), so what
// is written inside it can't vouch for itself.
//
// One small file per project and kind: known/<hash of the path>.<kind>.json
// holds { path, folder, data }. `folder` is the disk's own number for the
// folder: it stays when the folder is renamed or moved on the same disk, while
// a copy, or another folder put in the same place, has a different one.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const platform = require("./platform");
const { writeWhole } = require("./wholeFile");

const cache = new Map(); // file -> { stamp, entry }
const searched = new Set(); // folders already looked for under another path

function memoryDir() {
  return path.join(platform.getAppDataDir(), "known");
}

// The disk's own name for a folder. Windows never gives a folder's number out
// again. Linux does as soon as the folder is deleted, so the time it was made
// counts too; the number of the disk itself can change there and on macOS with
// a restart, and is only used where the disk doesn't know that time.
function folderNumber({ dev, ino, birthtimeNs }, isWin = platform.isWin) {
  if (!ino) return "";
  return isWin || !birthtimeNs ? `${dev}-${ino}` : `${ino}-${birthtimeNs}`;
}

function identify(repoRoot) {
  let real = path.resolve(repoRoot);
  let folder = "";
  try {
    real = fs.realpathSync.native(real);
    folder = folderNumber(fs.statSync(real, { bigint: true }));
  } catch { /* the folder is gone: by its path alone */ }
  const id = platform.isWin ? real.toLowerCase() : real;
  return { path: real, folder, key: crypto.createHash("sha256").update(id).digest("hex").slice(0, 24) };
}

function readFile(file) {
  let stamp;
  try {
    const { mtimeNs, size } = fs.statSync(file, { bigint: true });
    stamp = `${mtimeNs}:${size}`;
  } catch {
    return cache.get(file)?.entry || null; // could not be written: what this run knows
  }
  if (cache.get(file)?.stamp === stamp) return cache.get(file).entry;
  let entry = null;
  try {
    entry = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch { /* damaged: as if it were not there */ }
  if (!entry || typeof entry !== "object" || !entry.data || typeof entry.data !== "object") entry = null;
  cache.set(file, { stamp, entry });
  return entry;
}

// The folder under the path it had before it was renamed or moved.
function findMoved({ folder, key }, kind) {
  if (!folder || searched.has(`${key}.${kind}.${folder}`)) return null;
  searched.add(`${key}.${kind}.${folder}`);
  let names = [];
  try {
    names = fs.readdirSync(memoryDir()).filter((name) => name.endsWith(`.${kind}.json`));
  } catch { /* nothing remembered yet */ }
  for (const name of names) {
    const entry = readFile(path.join(memoryDir(), name));
    if (entry?.folder === folder) return entry;
  }
  return null;
}

// { data, replaced }: data is null for a project not seen before; `replaced`
// says that another folder stood in this place then.
function recall(repoRoot, kind) {
  const project = identify(repoRoot);
  const entry = readFile(path.join(memoryDir(), `${project.key}.${kind}.json`));
  if (entry && (!entry.folder || !project.folder || entry.folder === project.folder)) return { data: entry.data, replaced: false };
  const moved = findMoved(project, kind);
  if (moved) {
    remember(repoRoot, kind, moved.data);
    return { data: moved.data, replaced: false };
  }
  return { data: null, replaced: Boolean(entry) };
}

function remember(repoRoot, kind, data) {
  const project = identify(repoRoot);
  const file = path.join(memoryDir(), `${project.key}.${kind}.json`);
  const entry = { path: project.path, folder: project.folder, data };
  cache.set(file, { stamp: "", entry });
  try {
    fs.mkdirSync(memoryDir(), { recursive: true });
    writeWhole(file, JSON.stringify(entry));
    return true;
  } catch {
    return false; // known until Cortex closes
  }
}

module.exports = { folderNumber, identify, memoryDir, recall, remember };
