"use strict";

const fs = require("node:fs");
const path = require("node:path");

// Saved records name files of the project. A downloaded project can bring its
// own records, and a folder can have been replaced by a link since, so a name
// is only used once it is clear where it really leads.

// Never written, deleted or read because a record says so.
const OFF_LIMITS = new Set([".git", ".cortex"]);
// Names Windows reads as something else: a drive, a stream, or the same name
// without its last dot or space.
const ODD_ON_WINDOWS = /[<>:"|?*\u0000-\u001f]|[. ]$/;

function lstat(target) {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

// Where a path really leads, links followed. What doesn't exist yet counts
// from its nearest folder that does. Throws for a link that leads nowhere.
function realLocation(target) {
  let existing = target;
  while (!lstat(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  return path.join(fs.realpathSync.native(existing), path.relative(existing, target));
}

const parts = (name) => name.split(process.platform === "win32" ? /[\\/]/ : "/");
const isOffLimits = (names) => names.some((name) => OFF_LIMITS.has(name.toLowerCase()));

// { full } for a file of the project, or { refused } with the reason.
function projectFile(root, name) {
  const names = typeof name === "string" ? parts(name) : [];
  if (!names.length || names.some((part) => !part || part === "." || part === ".." || part.includes("\u0000") || (process.platform === "win32" && ODD_ON_WINDOWS.test(part)))) {
    return { refused: "it is not a file of this project" };
  }
  if (isOffLimits(names)) return { refused: "it belongs to git or to Cortex itself" };
  const full = path.join(path.resolve(root), ...names);
  try {
    if (lstat(full)?.isSymbolicLink()) return { refused: "it is a link now" };
    const inside = path.relative(fs.realpathSync.native(root), realLocation(full));
    if (!inside || path.isAbsolute(inside) || parts(inside)[0] === "..") return { refused: "it leads outside this project" };
    if (isOffLimits(parts(inside))) return { refused: "it belongs to git or to Cortex itself" };
  } catch {
    return { refused: "Cortex can't tell where it leads" };
  }
  return { full };
}

// Whether a folder of Cortex's own in the project is really there, and not a
// link to another place.
function isOwnFolder(root, folder) {
  try {
    return path.relative(realLocation(folder), path.join(fs.realpathSync.native(root), path.relative(path.resolve(root), folder))) === "";
  } catch {
    return false;
  }
}

module.exports = { isOwnFolder, projectFile };
