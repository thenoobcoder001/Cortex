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
const { projectFinder } = require("../projectFinder");
const { listImportable } = require("../projectImport");
const { addProjectNote, projectNotes, removeLastNote, setProjectNotes } = require("../projectContext");
const { takeOverProjects } = require("../knownChats");
const { NOT_SAVED, rememberPhonePick } = require("../phoneAccess");
const { SKIPPED_FOLDERS, addFromPhone, phoneMayAdd, phoneProjectsTold, startingPoints } = require("../phoneFolders");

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

// What a phone may add (phoneFolders.js): the folders to start from without
// `target`, else the ones in it.
function foldersForPhone(saved, target) {
  const addable = (listing) => listing.folders.filter((folder) => phoneMayAdd(saved, folder.path));
  if (target) {
    const listing = listFolders(target);
    return { ...listing, parent: phoneMayAdd(saved, listing.parent) ? listing.parent : "", folders: addable(listing) };
  }
  const roots = startingPoints(saved).filter(folderExists).flatMap((parent) => addable(listFolders(parent)));
  return { roots: roots.filter((root, index) => roots.findIndex((other) => other.path === root.path) === index) };
}

async function handle(ctx) {
  const { method, pathname, body, reply, service, isLocal } = ctx;

  // Folder picker for adding a project from the phone, so nobody has to type
  // a Windows path on a touch keyboard.
  //   GET /api/folders          -> { roots: [{ name, path }] }
  //   GET /api/folders?path=... -> { path, name, parent, folders: [{ name, path, isProject }] }
  // Folder names only, and for a phone only what it may add.
  if (method === "GET" && pathname === "/api/folders") {
    const target = String(ctx.url?.searchParams?.get("path") || "").trim();
    const saved = service.config?.recentRepoRoots || [];
    if (!target && isLocal) {
      reply(200, { roots: folderRoots(saved) });
      return true;
    }
    if (target && !isLocal && !phoneMayAdd(saved, target)) {
      reply(403, { detail: NOT_SAVED });
      return true;
    }
    try {
      reply(200, isLocal ? listFolders(target) : foldersForPhone(saved, target));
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
    // ?include=resources adds each agent's own memory. The window asks for it
    // while its resource panel is on; phones (lite) always get it.
    if (include.includes("changes")) await service.baselines?.get(service.repoRoot);
    const resources = isLite || !isLocal || include.includes("resources");
    const snapshot = service.snapshot({
      lite: isLite,
      includeChanges: include.includes("changes"),
      agentMemory: resources,
    });
    // Without them an unchanged status is the same text every time, which lets
    // the window skip it.
    if (!resources) snapshot.resources = null;
    reply(200, snapshot);
    return true;
  }

  if (method === "POST" && pathname === "/api/config") {
    if (!isLocal) {
      // A phone opens or adds a project and picks a model for itself. The
      // settings, the desktop's own model among them, are for the desktop.
      rememberPhonePick(service, ctx.phone, body);
      if (ctx.folderToAdd) addFromPhone(service, ctx.folderToAdd, ctx.phone);
      // It never needs changes/files/messages — skip the expensive diff.
      reply(200, service.updateConfig({ repoRoot: body.repoRoot || null }, { lite: true }));
      return true;
    }
    reply(200, service.updateConfig(body));
    return true;
  }

  // Deleting chats of whole projects or the settings is for the desktop only:
  // the dialog that names the projects is there.
  if (method === "POST" && (pathname === "/api/config/delete" || pathname === "/api/cache/clear") && !isLocal) {
    reply(403, { detail: "Only the desktop app can delete chats and settings." });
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

  // The projects in the sidebar, handed over once after an update so that their
  // chats keep their permission mode (knownChats.js).
  if (method === "POST" && pathname === "/api/projects/known") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can do this." });
      return true;
    }
    reply(200, { taken: takeOverProjects((Array.isArray(body.paths) ? body.paths : []).filter(folderExists)) });
    return true;
  }

  // The window has said which projects a phone added.
  if (method === "POST" && pathname === "/api/projects/told") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can do this." });
      return true;
    }
    phoneProjectsTold(service, Array.isArray(body.paths) ? body.paths : []);
    reply(200, {});
    return true;
  }

  // Folders T3 Code and Claude Code know, for Settings > Workspace.
  if (method === "POST" && pathname === "/api/projects/importable") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can import projects." });
      return true;
    }
    reply(200, listImportable());
    return true;
  }

  // Project folders by spoken name, for "add the X project" on a voice call.
  //   POST /api/projects/find { names: [...] } -> { found: [{ name, matches }] }
  if (method === "POST" && pathname === "/api/projects/find") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can look for project folders." });
      return true;
    }
    const names = (Array.isArray(body.names) ? body.names : []).slice(0, 20).map((name) => String(name).slice(0, 200));
    reply(200, { found: await projectFinder.find(names, service.config?.recentRepoRoots || []) });
    return true;
  }

  // Notes every agent gets in this project. Desktop only, like the assistant
  // memory: they reach agents that run with full access.
  //   POST /api/projects/notes { repoRoot, text? | add? | removeLast? } -> { notes, removed? }
  if (method === "POST" && pathname === "/api/projects/notes") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can use project notes." });
      return true;
    }
    const repoRoot = String(body.repoRoot || "");
    if (!folderExists(repoRoot)) {
      reply(400, { detail: "Project folder not found." });
      return true;
    }
    try {
      const removed = body.removeLast === true ? removeLastNote(service.config, repoRoot) : undefined;
      if (typeof body.text === "string") setProjectNotes(service.config, repoRoot, body.text);
      if (typeof body.add === "string") addProjectNote(service.config, repoRoot, body.add);
      reply(200, { notes: projectNotes(service.config, repoRoot), removed });
    } catch (error) {
      reply(400, { detail: String(error?.message || error) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/providers/test") {
    reply(200, await service.testProviderConnection(isLocal ? body : { providerId: body.providerId }));
    return true;
  }

  return false;
}

module.exports = { handle, folderExists, folderRoots, listFolders };
