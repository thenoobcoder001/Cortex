"use strict";

// The first project of a new install is the folder Cortex starts in. Started
// from the Start menu that is the program's own folder, which an update
// replaces with everything in it. Work goes to a folder in Documents then.

const fs = require("node:fs");
const path = require("node:path");

function isInside(folder, parent) {
  const way = path.relative(parent, folder);
  return way === "" || (!way.startsWith("..") && !path.isAbsolute(way));
}

function belongsToSystem(folder, { exe, windows = process.env.SystemRoot }) {
  if (folder === path.parse(folder).root) return true; // macOS and Linux start apps in "/"
  return isInside(folder, path.dirname(exe)) || Boolean(windows && isInside(folder, windows));
}

function leaveProgramFolder({ app, cwd = process.cwd(), chdir = process.chdir, windows }) {
  if (!app.isPackaged || !belongsToSystem(cwd, { exe: app.getPath("exe"), windows })) return cwd;
  try {
    const folder = path.join(app.getPath("documents"), "Cortex");
    fs.mkdirSync(folder, { recursive: true });
    chdir(folder);
    return folder;
  } catch {
    return cwd;
  }
}

module.exports = { leaveProgramFolder };
