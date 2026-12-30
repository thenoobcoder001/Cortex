"use strict";

// Says when a project's own git settings make git start a program, or lead it
// somewhere Cortex can't check. A project can come from anybody, and its
// .git/config can name a file monitor, filters or diff tools that git starts
// for a plain "git status". The files are read here, git is never started. The
// person's own settings (~/.gitconfig) are theirs and don't count.
//
// What isn't understood counts as "can't be checked". A setting counts also
// where git would not use it this time (another branch, a later line).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const WINDOWS = process.platform === "win32";
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_INCLUDES = 10; // as in git

class Unclear extends Error {}

// ── Files ──────────────────────────────────────────────────────────────────

const cache = new Map(); // file -> { stamp, value }

function statOf(file) {
  try {
    return fs.statSync(file, { bigint: true });
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return null;
    throw new Unclear(file);
  }
}

// Clocks of disks are coarse: a file can change twice and show one time.
const SETTLED_MS = 2000;

// What `parse` makes of a file; null when there is none. Read again only when
// the file has changed, or did so a moment ago.
function readFile(file, parse) {
  const stat = statOf(file);
  if (!stat) return null;
  if (!stat.isFile()) throw new Unclear(file);
  const stamp = [stat.mtimeNs, stat.ctimeNs, stat.size, stat.ino].join(" ");
  const changed = Math.max(Number(stat.mtimeNs / 1000000n), Number(stat.ctimeNs / 1000000n));
  if (cache.get(file)?.stamp !== stamp || cache.get(file).readAt - changed < SETTLED_MS) {
    if (cache.size > 500) cache.clear();
    const readAt = Date.now();
    let value;
    try {
      value = parse(fs.readFileSync(file));
    } catch {
      throw new Unclear(file);
    }
    cache.set(file, { stamp, value, readAt });
  }
  return cache.get(file).value;
}

// A path as git reads it. Not followed: another computer (looking is already
// contacting it), and names that Windows or git take for something else.
function resolveFrom(folder, value) {
  const home = /^~(?=[\\/]|$)/.test(value) ? process.env.HOME || os.homedir() : "";
  const text = home ? `./${value.slice(1)}` : value;
  // On Windows: "/x" is in git's own folder, "x." and "x " are "x", "a:b" is
  // another drive or a second name of a file.
  const odd = WINDOWS
    ? /^[\\/]|:|(?:^|[\\/])(?!\.{1,2}(?:[\\/]|$))[^\\/]*[. ](?:[\\/]|$)/.test(text.replace(/^[a-z]:(?=[\\/])/i, "."))
    : /^\/\//.test(text);
  if (odd || /^~|^%\(|\0/.test(text)) throw new Unclear(value);
  return path.resolve(home || folder, text);
}

// ── Settings ───────────────────────────────────────────────────────────────

const ESCAPES = { t: "\t", b: "\b", n: "\n", "\\": "\\", "\"": "\"" };

// A git config file as [{ section, sub, key, value }]; `sub` is null without
// one, `value` is null for a key without "=".
function parseConfig(buffer) {
  if (buffer.length > MAX_CONFIG_BYTES) throw new Error("too big");
  const text = buffer.toString("utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (text.includes("\uFFFD")) throw new Error("not UTF-8");
  const entries = [];
  let at = 0;
  const take = (pattern) => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match) at = pattern.lastIndex;
    return match;
  };
  const takeValue = () => {
    let value = "";
    let end = 0; // spaces after it are dropped
    let quoted = false;
    for (;;) {
      let char = text[at++];
      if (char === undefined || char === "\n") {
        if (quoted) throw new Error("open quote");
        return value.slice(0, end);
      }
      if (!quoted && /[ \t\r]/.test(char)) {
        if (value) value += char;
        continue;
      }
      if (!quoted && (char === "#" || char === ";")) {
        take(/[^\n]*\n?/y);
        return value.slice(0, end);
      }
      if (char === "\"") {
        quoted = !quoted;
        continue;
      }
      if (char === "\\") {
        char = text[at++];
        if (char === "\n") continue;
        if (!Object.hasOwn(ESCAPES, char ?? "")) throw new Error("bad escape");
        char = ESCAPES[char];
      }
      value += char;
      end = value.length;
    }
  };
  let section = null;
  let sub = null;
  for (;;) {
    take(/(?:[ \t\r\n]+|[#;][^\n]*)*/y);
    if (at >= text.length) return entries;
    const header = take(/\[([a-z0-9.-]+)(?:[ \t\r]+"((?:[^"\\\n]|\\[^\n])*)")?\]/iy);
    if (header) {
      const [first, ...rest] = header[1].toLowerCase().split(".");
      if (header[2] !== undefined) rest.push(header[2].replace(/\\(.)/g, "$1"));
      section = first;
      sub = rest.length ? rest.join(".") : null;
      continue;
    }
    const key = take(/([a-z][a-z0-9-]*)[ \t]*(=|(?=\n)|$)/iy);
    if (!key || section === null) throw new Error("not a config file");
    entries.push({ section, sub, key: key[1].toLowerCase(), value: key[2] ? takeValue() : null });
  }
}

// The settings in a file and in those it includes, whatever the condition.
function settingsIn(file, depth = 0) {
  if (depth > MAX_INCLUDES) throw new Unclear(file);
  const entries = readFile(file, parseConfig) || [];
  const included = entries.filter(({ section, key, value }) => (section === "include" || section === "includeif") && key === "path" && value);
  return [...entries, ...included.flatMap(({ value }) => settingsIn(resolveFrom(path.dirname(file), value), depth + 1))];
}

const NOTHING = /^$/;
const LFS = /^(?:git-lfs (?:(?:clean|smudge)(?: --skip)? -- %f|filter-process(?: --skip)?))?$/;
// The settings that name a program git starts while it reads, and the values
// that name none, or only git's own and well-known ones. Those for the network
// are here because a read fetches what a partial clone lacks.
const PROGRAMS = {
  "core.fsmonitor": /^(?:true|false|yes|no|on|off|\d*)$/i,
  "core.pager": /^(?:cat|less)?$/,
  "core.sshcommand": /^(?:ssh(?: -i (?:[\w~:\\/.-]+|"[\w~:\\/. -]+")| -o IdentitiesOnly=yes| -F \/dev\/null)*)?$/,
  "core.askpass": NOTHING,
  "core.gitproxy": NOTHING,
  "core.alternaterefscommand": NOTHING,
  "credential.helper": /^(?:[a-z][\w-]*)?$/i, // git-credential-<name>, installed by the person
  "credential.*.helper": /^(?:[a-z][\w-]*)?$/i,
  "diff.external": NOTHING,
  "diff.*.command": NOTHING,
  "diff.*.textconv": NOTHING,
  "filter.*.clean": LFS,
  "filter.*.smudge": LFS,
  "filter.*.process": LFS,
  "lfs.*.clean": NOTHING,
  "lfs.*.smudge": NOTHING,
  "lfs.*.path": NOTHING,
  "gpg.program": NOTHING,
  "gpg.*.program": NOTHING,
  "remote.*.uploadpack": /^(?:git-upload-pack)?$/,
  "remote.*.vcs": /^(?!ext$)/,
  "remote.*.url": /^(?!ext::)/,
  "protocol.allow": /^(?:never|user)$/,
  "protocol.ext.allow": /^never$/,
};

const valueOf = (entries, wanted, name) => entries.findLast(({ section, sub, key }) => section === wanted && sub === null && key === name)?.value || "";

function programIn(entries, person) {
  const remerges = /^(?:remerge|r)$/.test(valueOf([...person, ...entries], "log", "diffmerges"));
  for (const { section, sub, key, value } of entries) {
    if (value === null) continue;
    const name = [section, ...(sub === null ? [] : [section === "protocol" ? sub.toLowerCase() : "*"]), key].join(".");
    if (Object.hasOwn(PROGRAMS, name) && !PROGRAMS[name].test(value)) return value;
    if (section === "pager" && !/^(?:true|false|yes|no|on|off|cat|less|\d*)$/i.test(value)) return value;
    if (section === "url" && /^ext::/.test(sub)) return sub;
    if (section === "merge" && key === "driver" && remerges && value && value !== "true") return value;
    if (section === "hook" && key === "command" && value) {
      const events = entries.filter((entry) => entry.section === "hook" && entry.sub === sub && entry.key === "event");
      if (!events.length || events.some((entry) => entry.value === "post-index-change")) return value;
    }
  }
  return "";
}

// ── Repositories ───────────────────────────────────────────────────────────

function firstLine(buffer) {
  if (buffer.length > 4096) throw new Error("too long");
  return buffer.toString("utf8").replace(/[\r\n]+$/, "");
}

const isFolder = (file) => Boolean(statOf(file)?.isDirectory());

function isGitFolder(folder) {
  const head = path.join(folder, "HEAD");
  const stat = fs.lstatSync(head, { throwIfNoEntry: false });
  if (!stat || (!stat.isSymbolicLink() && !(stat.isFile() && stat.size <= 4096n && /^(?:ref:\s*refs\/|[0-9a-f]{40})/i.test(readFile(head, firstLine))))) return false;
  const common = commonFolder(folder);
  return isFolder(path.join(common, "objects")) && isFolder(path.join(common, "refs"));
}

// Where a linked worktree keeps what it shares with the others.
function commonFolder(gitDir) {
  const shared = readFile(path.join(gitDir, "commondir"), firstLine);
  return shared ? resolveFrom(gitDir, shared) : gitDir;
}

// The repository of a folder as { gitDir, worktree }, or null.
function repositoryAt(folder) {
  const dot = path.join(folder, ".git");
  const stat = statOf(dot);
  if (!stat) return null;
  if (stat.isDirectory()) return { gitDir: dot, worktree: folder };
  const [, target] = /^gitdir: (.+)$/s.exec(readFile(dot, firstLine)) || [];
  if (!target) throw new Unclear(dot);
  return { gitDir: resolveFrom(folder, target), worktree: folder };
}

// What git may use in a folder: the first repository on the way up, and
// anything before it that only looks like one. A folder can also be a
// repository itself, without ".git".
function repositoriesFor(place) {
  const found = [];
  for (let folder = place; ; folder = path.dirname(folder)) {
    const here = [repositoryAt(folder), isGitFolder(folder) && { gitDir: folder, worktree: folder }].filter(Boolean);
    found.push(...here);
    if (here.some(({ gitDir }) => isGitFolder(gitDir)) || path.dirname(folder) === folder) return found;
  }
}

// The submodules in git's index: a list of paths. Throws when the index isn't
// understood. `base` is the shared part of a split index.
function parseIndex(buffer, hashBytes) {
  const paths = [];
  const version = buffer.readUInt32BE(4);
  if (buffer.toString("latin1", 0, 4) !== "DIRC" || version < 2 || version > 4) throw new Error("not an index");
  let at = 12;
  const previous = Buffer.alloc(65536); // version 4 has only what differs from the name before
  let length = 0;
  for (let left = buffer.readUInt32BE(8); left > 0; left -= 1) {
    const mode = buffer.readUInt32BE(at + 24);
    if (![0o100000, 0o120000, 0o160000, 0o040000].includes(mode & 0o170000)) throw new Error("not an entry");
    let name = at + 42 + hashBytes;
    if (buffer.readUInt16BE(name - 2) & 0x4000) name += 2;
    let keep = 0;
    if (version === 4) {
      let byte = buffer.readUInt8(name++);
      let drop = byte & 127;
      while (byte & 128) {
        byte = buffer.readUInt8(name++);
        drop = ((drop + 1) * 128) + (byte & 127);
      }
      keep = length - drop;
      if (keep < 0) throw new Error("not a name");
    }
    const end = buffer.indexOf(0, name);
    if (end < 0) throw new Error("no end");
    if (version === 4) {
      length = keep + end - name;
      if (length > previous.length) throw new Error("too long");
      buffer.copy(previous, keep, name, end);
    }
    if ((mode & 0o170000) === 0o160000) {
      const full = (version === 4 ? previous.subarray(0, length) : buffer.subarray(name, end)).toString("utf8");
      if (!full || full.includes("\uFFFD")) throw new Error("no name");
      paths.push(full);
    }
    at = version === 4 ? end + 1 : at + ((end - at + 8) & ~7);
  }
  let base = "";
  while (at + 8 <= buffer.length - hashBytes) {
    if (buffer.toString("latin1", at, at + 4) === "link") base = buffer.toString("hex", at + 8, at + 8 + hashBytes);
    at += 8 + buffer.readUInt32BE(at + 4);
  }
  return { paths, base: /[^0]/.test(base) ? base : "" };
}

function submodules(gitDir, hashBytes) {
  const parse = (buffer) => parseIndex(buffer, hashBytes);
  const index = readFile(path.join(gitDir, "index"), parse);
  if (!index) return [];
  const shared = index.base ? readFile(path.join(gitDir, `sharedindex.${index.base}`), parse) : null;
  return [...index.paths, ...(shared?.paths || [])];
}

// ── The answer ─────────────────────────────────────────────────────────────

const START = "this project's git settings start a program: ";
const shown = (text) => {
  const line = String(text).replace(/[\s\p{C}]+/gu, " ").trim();
  return line.length > 120 ? `${line.slice(0, 120)}...` : line;
};

function hookIn(folder) {
  return ["post-index-change", "post-index-change.exe"].map((name) => path.join(folder, name)).find((file) => statOf(file));
}

function checkRepository({ gitDir, worktree }, context) {
  const key = `${gitDir}\n${worktree}`;
  if (context.seen.has(key)) return "";
  context.seen.add(key);
  const common = commonFolder(gitDir);
  const entries = [...settingsIn(path.join(common, "config")), ...settingsIn(path.join(gitDir, "config.worktree"))];
  const program = programIn(entries, context.person);
  if (program) return START + shown(program);

  let root = worktree;
  for (const { section, sub, key: name, value } of entries) {
    if (section !== "core" || sub !== null || name !== "worktree" || !value) continue;
    root = resolveFrom(gitDir, value);
    if (path.relative(worktree, root) && !context.isInside(root)) return `this project's git settings lead outside the project: ${shown(value)}`;
  }
  // The only hook that reading starts. A folder in the person's own settings
  // that isn't a full path is one in the project.
  const folders = entries.filter((entry) => entry.section === "core" && entry.sub === null && entry.key === "hookspath").map((entry) => entry.value);
  const personal = valueOf(context.person, "core", "hookspath");
  if (personal && !path.isAbsolute(personal) && !personal.startsWith("~")) folders.push(personal);
  const hook = [path.join(common, "hooks"), ...folders.filter((folder) => folder && folder !== "/dev/null").map((folder) => resolveFrom(root, folder))].map(hookIn).find(Boolean);
  if (hook) return START + shown(path.relative(root, hook));

  const hashBytes = valueOf(entries, "extensions", "objectformat").toLowerCase() === "sha256" ? 32 : 20;
  for (const name of submodules(gitDir, hashBytes)) {
    const inner = repositoryAt(path.join(root, name));
    const reason = inner && checkRepository(inner, context);
    if (reason) return reason;
  }
  return "";
}

function personSettings() {
  const home = process.env.HOME || os.homedir();
  return [path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "git", "config"), path.join(home, ".gitconfig")].flatMap((file) => {
    try {
      return settingsIn(file);
    } catch {
      return [];
    }
  });
}

// Why a git command that only reads needs the person in one of these folders,
// or "". `isInside(path)` says whether a path is in the project.
function gitSettingsReason(places, isInside) {
  try {
    const context = { isInside, person: personSettings(), seen: new Set() };
    for (const place of places) {
      if (!statOf(place)) continue; // a "cd" that fails
      for (const repository of repositoriesFor(fs.realpathSync.native(place))) {
        const reason = checkRepository(repository, context);
        if (reason) return reason;
      }
    }
    return "";
  } catch (error) {
    return `this project's git settings can't be checked: ${shown(error instanceof Unclear ? error.message : "unknown")}`;
  }
}

module.exports = { gitSettingsReason, parseConfig, parseIndex };
