"use strict";

const fs = require("node:fs");
const path = require("node:path");

function folderExists(target) {
  if (!target || !path.isAbsolute(target)) return false;
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

const os = require("node:os");

// Folders that are never worth offering as a project.
const SKIPPED_FOLDERS = new Set(["node_modules", "$recycle.bin", "system volume information", "windows", "programdata"]);
const MAX_FOLDERS = 400;

// Where browsing starts: the home folder, the projects already in use, and
// (on Windows) each drive.
function folderRoots(recentRepoRoots = []) {
  const roots = [];
  const add = (target, name) => {
    if (target && folderExists(target) && !roots.some((root) => root.path === target)) {
      roots.push({ name: name || path.basename(target) || target, path: target });
    }
  };
  add(os.homedir(), "Home");
  for (const repoRoot of recentRepoRoots) add(String(repoRoot || ""));
  if (process.platform === "win32") {
    for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") add(`${letter}:${path.sep}`, `${letter}:`);
  } else {
    add("/", "/");
  }
  return roots;
}

// The sub-folders of one folder: names only, never files, and nothing hidden.
// `isProject` marks folders that look like a code project.
function listFolders(target) {
  if (!folderExists(target)) throw new Error("Folder not found.");
  const resolved = path.resolve(target);
  let entries = [];
  try {
    entries = fs.readdirSync(resolved, { withFileTypes: true });
  } catch {
    throw new Error("This folder cannot be opened.");
  }
  const folders = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".") && !entry.name.startsWith("$") && !SKIPPED_FOLDERS.has(entry.name.toLowerCase()))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .slice(0, MAX_FOLDERS)
    .map((name) => {
      const full = path.join(resolved, name);
      const isProject = [".git", "package.json", "pyproject.toml", "Cargo.toml", "go.mod"].some((marker) => fs.existsSync(path.join(full, marker)));
      return { name, path: full, isProject };
    });
  const parent = path.dirname(resolved);
  return { path: resolved, name: path.basename(resolved) || resolved, parent: parent === resolved ? "" : parent, folders };
}

async function handle(ctx) {
  const { method, pathname, body, reply, service, isLocal } = ctx;

  // Folder picker for adding a project from the phone, so nobody has to type
  // a Windows path on a touch keyboard.
  //   GET /api/folders          -> { roots: [{ name, path }] }
  //   GET /api/folders?path=... -> { path, name, parent, folders: [{ name, path, isProject }] }
  // Folder names only. A paired phone can already open any folder by typing
  // its path, so this shows nothing it could not reach before.
  if (method === "GET" && pathname === "/api/folders") {
    const target = String(ctx.url?.searchParams?.get("path") || "").trim();
    if (!target) {
      reply(200, { roots: folderRoots(service.config?.recentRepoRoots || []) });
      return true;
    }
    try {
      reply(200, listFolders(target));
    } catch (error) {
      reply(404, { detail: String(error?.message || error) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/status") {
    const params = ctx.url?.searchParams;
    const isLite = params?.get("lite") === "true";
    // lite=true skips expensive workspaceChanges/files/messages computation entirely.
    // The workspace diff (`changes`, `activeChatChanges`) is opt-in with
    // ?include=changes: no current client reads it from this poll.
    const include = String(params?.get("include") || "").split(",").map((s) => s.trim());
    reply(200, service.snapshot({ lite: isLite, includeChanges: include.includes("changes") }));
    return true;
  }

  if (method === "POST" && pathname === "/api/config") {
    let configBody = body;
    if (!isLocal) {
      // Remote callers may only change safe fields.
      // API keys, memory, safety mode, and remote access toggle are desktop-only.
      const { model, promptPreset, contextCarryMessages, repoRoot } = body;
      configBody = { model, promptPreset, contextCarryMessages, repoRoot };
    }
    // Remote callers (mobile) never need changes/files/messages — skip the expensive diff.
    reply(200, service.updateConfig(configBody, { lite: !isLocal }));
    return true;
  }

  if (method === "POST" && pathname === "/api/config/delete") {
    reply(200, service.deleteSettingsFile());
    return true;
  }

  if (method === "POST" && pathname === "/api/cache/clear") {
    reply(200, service.clearLocalData(Array.isArray(body.repoRoots) ? body.repoRoots : []));
    return true;
  }

  // Which saved project folders still exist, for the sidebar. Desktop only:
  // remote callers have no business probing the disk.
  //   POST /api/projects/exists { paths: [...] } -> { exists: { path: bool } }
  if (method === "POST" && pathname === "/api/projects/exists") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can check project folders." });
      return true;
    }
    const paths = Array.isArray(body.paths) ? body.paths.slice(0, 200).map(String) : [];
    reply(200, { exists: Object.fromEntries(paths.map((target) => [target, folderExists(target)])) });
    return true;
  }

  if (method === "POST" && pathname === "/api/providers/test") {
    reply(200, await service.testProviderConnection(body));
    return true;
  }

  return false;
}

module.exports = { handle, folderExists, folderRoots, listFolders };
