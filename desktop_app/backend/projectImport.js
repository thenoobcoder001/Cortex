"use strict";

// The project folders T3 Code and Claude Code already know, so they can be
// added to Cortex in one go. Only folder paths are read; nothing is changed.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isProject } = require("./projectFinder");

const SOURCES = { t3code: "T3 Code", claude: "Claude Code" };

function t3Folders(home) {
  // T3 Code's current database first, then the one older versions used.
  const file = ["statev2.sqlite", "state.sqlite"]
    .map((name) => path.join(home, ".t3", "userdata", name))
    .find((candidate) => fs.existsSync(candidate));
  if (!file) return null;
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const columns = db.prepare("PRAGMA table_info(projection_projects)").all().map((column) => column.name);
    const unused = ["deleted_at", "archived_at"].filter((name) => columns.includes(name)).map((name) => `${name} IS NULL`);
    return db.prepare(`SELECT workspace_root AS folder FROM projection_projects${unused.length ? ` WHERE ${unused.join(" AND ")}` : ""}`)
      .all().map((row) => row.folder);
  } finally {
    db.close();
  }
}

function claudeFolders(home) {
  const file = path.join(home, ".claude.json");
  if (!fs.existsSync(file)) return null;
  return Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).projects || {});
}

function usable(folder, home) {
  const resolved = path.resolve(folder);
  // T3 Code keeps throwaway folders and worktrees of its own.
  if (resolved.toLowerCase().startsWith(path.join(home, ".t3").toLowerCase() + path.sep)) return "";
  if (resolved === path.parse(resolved).root || resolved.toLowerCase() === path.resolve(home).toLowerCase()) return "";
  try {
    return fs.statSync(resolved).isDirectory() ? resolved : "";
  } catch {
    return "";
  }
}

// -> { folders: [{ path, name, sources, isProject }], sources: [{ id, name, found, error }] }
function listImportable({ home = os.homedir() } = {}) {
  const folders = new Map();
  const sources = Object.entries({ t3code: t3Folders, claude: claudeFolders }).map(([id, read]) => {
    let list = null;
    try {
      list = read(home);
    } catch (error) {
      return { id, name: SOURCES[id], found: true, error: String(error?.message || error) };
    }
    for (const folder of list || []) {
      const resolved = typeof folder === "string" && path.isAbsolute(folder) ? usable(folder, home) : "";
      if (!resolved) continue;
      // Windows spells the same folder c:/x and C:\X.
      const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      const drive = resolved.replace(/^[a-z]:/, (letter) => letter.toUpperCase());
      const entry = folders.get(key) || { path: drive, name: path.basename(resolved), sources: [], isProject: isProject(resolved) };
      if (!entry.sources.includes(id)) entry.sources.push(id);
      folders.set(key, entry);
    }
    return { id, name: SOURCES[id], found: list !== null, error: "" };
  });
  return { folders: [...folders.values()].sort((a, b) => a.path.localeCompare(b.path)), sources };
}

module.exports = { listImportable };
