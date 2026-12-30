"use strict";

// Finds a project folder from its spoken name ("arduino simulator" ->
// arduino-simulator-frontend). Reads folder names only, never files.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_DEPTH = 3;
const MAX_FOLDERS = 6000;
const MAX_MATCHES = 4;
const CACHE_MS = 10 * 60_000;
const RECHECK_MS = 20_000;
const SKIPPED = new Set(["node_modules", "appdata", "application data", "dist", "build", "out", "target", "vendor", "venv", "__pycache__",
  "windows", "programdata", "music", "pictures", "videos", "saved games", "contacts", "searches", "links", "favorites"]);
const MARKERS = [".git", "package.json", "pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "pubspec.yaml", "build.gradle"];

const wordsOf = (name) => String(name || "")
  .replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

async function collectFolders(starts) {
  const found = new Map();
  let level = starts.map((folder) => path.resolve(folder));
  const seen = new Set(level.map((folder) => folder.toLowerCase()));
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth += 1) {
    const lists = await Promise.all(level.map(async (folder) => {
      try {
        return (await fs.promises.readdir(folder, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && !/^[.$]/.test(entry.name) && !SKIPPED.has(entry.name.toLowerCase()))
          .map((entry) => path.join(folder, entry.name));
      } catch {
        return [];
      }
    }));
    level = [];
    for (const folder of lists.flat()) {
      if (found.size >= MAX_FOLDERS) return [...found.values()];
      found.set(folder.toLowerCase(), folder);
      if (!seen.has(folder.toLowerCase())) {
        seen.add(folder.toLowerCase());
        level.push(folder);
      }
    }
  }
  return [...found.values()];
}

// 3: the same name, 2: starts with it, 1: has all its words. 0: no.
function score(folder, wanted) {
  const words = wordsOf(path.basename(folder));
  const joined = words.join("");
  const target = wanted.join("");
  if (!target) return 0;
  if (joined === target) return 3;
  if (target.length < 4) return 0;
  // Whole words only: "react" is not "reaction".
  let start = "";
  for (const word of words) {
    start += word;
    if (start === target) return 2;
  }
  return wanted.every((word) => words.includes(word)) ? 1 : 0;
}

const isProject = (folder) => MARKERS.some((marker) => fs.existsSync(path.join(folder, marker)));

class ProjectFinder {
  constructor({ home = os.homedir() } = {}) {
    this.home = home;
    this.cache = null;
  }

  async _folders(recent) {
    const near = recent.map((folder) => path.dirname(folder))
      .filter((folder) => !folder.toLowerCase().includes(`${path.sep}appdata${path.sep}`));
    const starts = [...new Set([this.home, ...near])];
    const key = starts.join("|");
    if (this.cache?.key !== key || Date.now() - this.cache.at > CACHE_MS) {
      // Asked twice at once, it looks once.
      const cache = { key, at: Date.now(), folders: collectFolders(starts) };
      this.cache = cache;
      cache.folders.catch(() => { if (this.cache === cache) this.cache = null; });
    }
    return this.cache.folders;
  }

  // Looking through the disk can take many seconds the first time, so a call
  // starts it before anyone asks.
  prepare(recent = []) {
    return this._folders(recent).then(() => {}, () => {});
  }

  // -> [{ name, matches: [{ name, path, parent }] }], the best kind of match only.
  async find(names, recent = []) {
    const searchedAt = this.cache?.at;
    const found = this._match(names, await this._folders(recent));
    // It may be a folder made since the last look.
    if (found.every((item) => item.matches.length) || this.cache?.at !== searchedAt || Date.now() - searchedAt < RECHECK_MS) return found;
    this.cache = null;
    return this._match(names, await this._folders(recent));
  }

  _match(names, folders) {
    return names.map((name) => {
      const wanted = wordsOf(name);
      const scored = folders.map((folder) => ({ folder, score: score(folder, wanted) })).filter((item) => item.score);
      const best = Math.max(0, ...scored.map((item) => item.score));
      let matches = scored.filter((item) => item.score === best).map((item) => item.folder);
      const projects = matches.filter(isProject);
      if (projects.length) matches = projects;
      // A folder inside another match is part of it.
      matches = matches.filter((folder) => !matches.some((other) => other !== folder && folder.startsWith(other + path.sep)));
      matches.sort((a, b) => a.length - b.length || a.localeCompare(b));
      return {
        name,
        matches: matches.slice(0, MAX_MATCHES)
          .map((folder) => ({ name: path.basename(folder), path: folder, parent: path.basename(path.dirname(folder)) })),
      };
    });
  }
}

// The one the app uses, so that a call can get it ready.
const projectFinder = new ProjectFinder();

module.exports = { ProjectFinder, projectFinder, isProject };
