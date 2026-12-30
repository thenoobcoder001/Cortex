"use strict";

// Per-turn file changes: what one assistant turn did to the repo, kept so the
// diff panel can show it and "Revert this turn" can undo it.
//
// Storage (projectData.js): chats/turns/<chatId>/<turnId>.json holds the full record
// (diffs + pre-turn content for revert). The chat message itself only carries
// a small summary (`turnChanges`), because chat messages ride along on every
// /api/status poll. A revert first copies what it is about to replace into
// <turnId>.kept/, one file per number in the record, so that it can be undone.
//
// Everything in that folder can come from a downloaded project, so a record
// decides nothing by itself: see projectPath.js.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { projectDataDir } = require("./projectData");
const { isOwnFolder, projectFile } = require("./projectPath");
const { diffFile } = require("./turnDiff");

// Files bigger than this are fingerprinted by size + mtime instead of hashed.
const HASH_MAX_BYTES = 50 * 1024 * 1024;
// Upper bound on pre-turn text stored for revert across one turn.
const RESTORE_TEXT_BUDGET_CHARS = 24 * 1024 * 1024;
// Upper bound on what one revert keeps for its undo. Past it nothing is reverted.
const KEEP_MAX_BYTES = 200 * 1024 * 1024;
// Chat ids look like "20261103123456.-a1b2c3" (dot included); "." and ".." are not ids.
const SAFE_ID = /^(?!\.+$)[A-Za-z0-9._-]{1,80}$/;

const ACTION_NAMES = { create: "added", edit: "modified", delete: "deleted" };

class RevertConflictError extends Error {
  constructor(message, conflicts = []) {
    super(message);
    this.name = "RevertConflictError";
    this.conflicts = conflicts;
  }
}

function assertSafeId(value, label) {
  const text = String(value || "");
  if (!SAFE_ID.test(text)) {
    throw new Error(`Invalid ${label}.`);
  }
  return text;
}

function newTurnId() {
  return `turn-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

// A fingerprint of a file's current content, or null when it does not exist.
function fileSignature(fullPath) {
  let stats;
  try {
    stats = fs.statSync(fullPath);
  } catch {
    return null;
  }
  if (!stats.isFile()) return `other:${stats.mode}`;
  if (stats.size > HASH_MAX_BYTES) return `stat:${stats.size}:${stats.mtimeMs}`;
  try {
    return `sha256:${crypto.createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex")}`;
  } catch {
    return `stat:${stats.size}:${stats.mtimeMs}`;
  }
}

function turnsDir(repoRoot, chatId) {
  return path.join(projectDataDir(repoRoot, "chats"), "turns", assertSafeId(chatId, "chat id"));
}

function turnFile(repoRoot, chatId, turnId) {
  return path.join(turnsDir(repoRoot, chatId), `${assertSafeId(turnId, "turn id")}.json`);
}

function summarizeTurn(record) {
  const files = record.files || [];
  const revertedCount = files.filter((file) => file.status === "reverted").length;
  return {
    id: record.turnId,
    files: files.length,
    additions: files.reduce((sum, file) => sum + (file.additions || 0), 0),
    deletions: files.reduce((sum, file) => sum + (file.deletions || 0), 0),
    reverted: revertedCount === 0 ? "none" : revertedCount === files.length ? "all" : "partial",
  };
}

// One spelling per file, to compare what agents name with what the scan found.
function sameName(name) {
  const plain = path.posix.normalize(String(name || "").replaceAll("\\", "/"));
  return process.platform === "linux" ? plain : plain.toLowerCase();
}

// Whose change a file is: "agent", "later" when it changed again after the
// agent's last edit to it, or "unnamed" when no edit names it.
function changedBy(edits, name, signature) {
  const left = edits.get(sameName(name));
  if (left === undefined) return "unnamed";
  return left !== "" && left !== signature ? "later" : "agent";
}

const OTHERS = "a command it ran, you, or another program or chat changed it";

// The same for the audit trail. A change that isn't surely the agent's own edit
// says so: `source` is then "cortex", which noticed it. One made after the
// agent's edit is an entry of its own, beside the one for that edit.
function auditChange(repoRoot, change, edits) {
  const signature = fileSignature(path.join(path.resolve(repoRoot), change.path));
  const by = changedBy(edits, change.path, signature);
  if (by === "agent") return change;
  if (by === "unnamed") return { ...change, source: "cortex", detail: `changed while the agent worked; no edit of the agent names this file: ${OTHERS}` };
  const action = signature === null ? "delete" : edits.get(sameName(change.path)) === null ? "create" : "edit";
  return { ...change, action, source: "cortex", detail: `changed again after the agent's last edit: ${OTHERS}` };
}

// changes: output of RepoFileService.diffRepoState (create/edit/delete).
// edits: what the agent's edit steps named, sameName -> the file's fingerprint
// right after the last of them (null: gone, "": not known). See ActivityLog.edits.
function buildTurnRecord({ repoRoot, chatId, turnId = newTurnId(), beforeState, afterState, changes, edits = null }) {
  const root = path.resolve(repoRoot);
  let restoreBudget = RESTORE_TEXT_BUDGET_CHARS;
  const files = [];
  for (const change of changes || []) {
    const relativePath = String(change.path || "");
    const action = ACTION_NAMES[change.action];
    if (!relativePath || !action) continue;
    const before = beforeState?.[relativePath] || null;
    const after = afterState?.[relativePath] || null;
    const beforeText = before && typeof before.text === "string" ? before.text : null;
    const afterText = after && typeof after.text === "string" ? after.text : null;
    const diff = diffFile(relativePath, {
      beforeText,
      afterText,
      beforeAbsent: action === "added",
      afterAbsent: action === "deleted",
    });

    // To undo an add we delete the file; to undo an edit or delete we need
    // the exact pre-turn bytes, which are only kept for files that fit the
    // snapshot's size budget. `restoreBytes` (base64) is for what isn't UTF-8
    // text; the reason beside it is for older versions, which can't use it.
    let restoreText = null;
    let restoreBytes = null;
    let unrevertableReason = "";
    if (action !== "added") {
      if (beforeText == null) {
        unrevertableReason = "The file was too large to keep a copy before this turn.";
      } else if (beforeText.length > restoreBudget) {
        unrevertableReason = "This turn changed too much text to keep a copy of every file.";
      } else if (before.bytes) {
        unrevertableReason = "This version of Cortex can't restore a file that is not UTF-8 text.";
        restoreBytes = before.bytes.toString("base64");
        restoreBudget -= restoreBytes.length;
      } else if (typeof before.size === "number" && Buffer.byteLength(beforeText, "utf8") !== before.size) {
        unrevertableReason = "The file is not UTF-8 text, so it cannot be restored exactly.";
      } else {
        restoreText = beforeText;
        restoreBudget -= beforeText.length;
      }
    }

    const afterSignature = action === "deleted" ? null : fileSignature(path.join(root, relativePath));
    const by = edits && changedBy(edits, relativePath, afterSignature);
    files.push({
      path: relativePath,
      action,
      additions: diff.additions,
      deletions: diff.deletions,
      binary: diff.binary,
      tooLarge: diff.tooLarge,
      diff: diff.diff,
      revertable: !unrevertableReason,
      unrevertableReason,
      restoreText,
      ...(restoreBytes === null ? {} : { restoreBytes }),
      afterSignature,
      // Whether an edit step of this turn named the file, and whether it was
      // changed again after the last one that did.
      ...(edits ? { named: by !== "unnamed" } : {}),
      ...(by === "later" ? { changedLater: true } : {}),
      status: "applied",
    });
  }
  return {
    version: 1,
    turnId: assertSafeId(turnId, "turn id"),
    chatId: assertSafeId(chatId, "chat id"),
    createdAt: new Date().toISOString(),
    files,
  };
}

function saveTurnRecord(repoRoot, record) {
  const target = turnFile(repoRoot, record.chatId, record.turnId);
  if (!isOwnFolder(projectDataDir(repoRoot, "chats"), path.dirname(target))) throw new Error("Cortex's folder for this project is a link to another place.");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(record), "utf8");
  fs.renameSync(temp, target);
}

function loadTurnRecord(repoRoot, chatId, turnId) {
  const target = turnFile(repoRoot, chatId, turnId);
  try {
    const raw = JSON.parse(fs.readFileSync(target, "utf8"));
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.files)) return null;
    // Under the name it was asked for, whatever it says itself: it is saved there again.
    return { ...raw, chatId, turnId, files: raw.files.filter((file) => file && typeof file.path === "string" && Object.values(ACTION_NAMES).includes(file.action)) };
  } catch {
    return null;
  }
}

function deleteTurnRecords(repoRoot, chatId) {
  if (!SAFE_ID.test(String(chatId || ""))) return;
  try {
    fs.rmSync(turnsDir(repoRoot, chatId), { recursive: true, force: true });
  } catch {
    // Missing or locked: leftover turn files are harmless.
  }
}

// What the file held before the turn, or null when that wasn't kept.
function oldContent(file) {
  if (typeof file.restoreBytes === "string") return Buffer.from(file.restoreBytes, "base64");
  return file.revertable && typeof file.restoreText === "string" ? Buffer.from(file.restoreText, "utf8") : null;
}

// Whether the file is as it was before the turn.
function isBack(file, full) {
  const size = fs.statSync(full, { throwIfNoEntry: false })?.size;
  if (file.action === "added") return size === undefined;
  const old = oldContent(file);
  return old !== null && size === old.length && fs.readFileSync(full).equals(old);
}

const exists = (full) => fs.lstatSync(full, { throwIfNoEntry: false }) !== undefined;
const whyNot = (error) => (["EBUSY", "EPERM", "EACCES"].includes(error?.code)
  ? "another program has it open, or it is write-protected"
  : String(error?.message || error));

// How one file of a turn stands now: where it is, whether it is back to how it
// was before the turn, and otherwise why it can't go back.
function standing(root, file) {
  const { full, refused } = projectFile(root, file.path);
  if (refused) return { back: false, reason: refused };
  try {
    if (isBack(file, full)) return { full, back: true, reason: "" };
  } catch (error) {
    return { full, back: false, reason: whyNot(error) };
  }
  if (file.action !== "added" && oldContent(file) === null) return { full, back: false, reason: file.unrevertableReason || "it cannot be restored" };
  const current = fileSignature(full);
  let reason = "";
  if (file.action === "deleted") reason = current == null ? "" : "it was created again after this turn";
  else if (current == null) reason = "it was deleted after this turn";
  else if (current !== file.afterSignature) reason = "it was changed again after this turn";
  return { full, back: false, reason };
}

// Why a file of the turn may not be the agent's work: no edit step named it,
// it changed again after the last one that did, or (records of older versions)
// nobody noted it. A command can have changed it as well as a person.
function doubt(file) {
  if (typeof file.named !== "boolean") return "unknown";
  if (!file.named) return "unnamed";
  return file.changedLater ? "later" : "";
}

// The record as the diff panel sees it: no restore text, plus whether each
// file still matches what the turn left behind.
function publicTurnView(repoRoot, record) {
  const root = path.resolve(repoRoot);
  const files = record.files.map((file) => {
    const { back, reason } = standing(root, file);
    // Put back by hand, or by a revert that was cut short: done all the same.
    const reverted = back || file.status === "reverted";
    return {
      path: file.path,
      action: file.action,
      additions: file.additions,
      deletions: file.deletions,
      binary: Boolean(file.binary),
      tooLarge: Boolean(file.tooLarge),
      diff: file.diff || "",
      status: reverted ? "reverted" : "applied",
      revertable: !reverted && !reason,
      doubt: doubt(file),
      undoable: reverted && Boolean(file.kept),
      blockedReason: reverted || !reason ? "" : `Can't revert: ${reason.replace(/\.$/, "")}.`,
    };
  });
  return {
    chatId: record.chatId,
    turnId: record.turnId,
    createdAt: record.createdAt,
    summary: summarizeTurn({ ...record, files }),
    files,
  };
}

// The files a request means: those named in `paths`, or all that are `wanted`.
function chosenFiles(record, paths, wanted) {
  if (!paths) return record.files.filter(wanted);
  return [...new Set(paths)].map((name) => {
    const file = record.files.find((entry) => entry.path === name);
    if (!file) throw new Error(`This turn did not change ${name}.`);
    return file;
  });
}

function refuse(what, conflicts) {
  const list = conflicts.map(({ path: name, reason }) => `${name} (${reason.replace(/\.$/, "")})`).join("; ");
  throw new RevertConflictError(`${what}: ${conflicts.length === 1 ? "1 file" : `${conflicts.length} files`} can't go back safely: ${list}.`, conflicts);
}

function keptFile(repoRoot, record, file) {
  return path.join(turnsDir(repoRoot, record.chatId), `${assertSafeId(record.turnId, "turn id")}.kept`, String(record.files.indexOf(file)));
}

function forgetKept(repoRoot, record, files) {
  for (const file of files) {
    delete file.kept;
    const copy = keptFile(repoRoot, record, file);
    try {
      if (isOwnFolder(projectDataDir(repoRoot, "chats"), path.dirname(copy))) fs.rmSync(copy, { force: true });
    } catch {
      // A leftover copy is harmless; it goes with the chat.
    }
  }
}

// Copies what a revert is about to replace, byte for byte, and notes it in the
// record. Throws, with nothing kept, when any of it can't be kept.
function keepCurrent(repoRoot, record, targets, maxBytes) {
  const sizes = targets.map(({ full }) => fs.statSync(full, { throwIfNoEntry: false })?.size ?? 0);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total > maxBytes) {
    const biggest = targets[sizes.indexOf(Math.max(...sizes))].file.path;
    const mb = (bytes) => `${Math.ceil(bytes / 1024 / 1024)} MB`;
    throw new RevertConflictError(`Nothing was reverted: Cortex first keeps the current files, up to ${mb(maxBytes)}, and these are ${mb(total)} (the largest is ${biggest}). Leave that one out, or move it away first.`);
  }
  try {
    for (const { file, full } of targets) {
      const copy = keptFile(repoRoot, record, file);
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      if (!isOwnFolder(projectDataDir(repoRoot, "chats"), path.dirname(copy))) throw new Error("Cortex's folder for this project is a link to another place");
      fs.rmSync(copy, { recursive: true, force: true });
      if (!exists(full)) {
        file.kept = { absent: true };
        continue;
      }
      fs.copyFileSync(full, copy, fs.constants.COPYFILE_EXCL);
      file.kept = { size: fs.statSync(copy).size, signature: fileSignature(copy) };
      if (file.kept.size !== fs.statSync(full).size) throw new Error(`${file.path} is being written right now`);
    }
    // On disk before anything changes: if Cortex ends halfway, Undo still works.
    if (targets.length) saveTurnRecord(repoRoot, record);
  } catch (error) {
    forgetKept(repoRoot, record, targets.map(({ file }) => file));
    throw new RevertConflictError(`Nothing was reverted: the current files could not be kept first (${whyNot(error)}).`);
  }
}

// Restores files of a turn to their pre-turn state: those in `paths`, or, with
// none given, those that are surely the agent's. Nothing is written unless all
// of them can go back and their current versions are kept. A file that is back
// already counts as reverted. Returns { reverted: [paths] }; when a write fails
// halfway, the error's `done` says which files did go back.
function revertTurnFiles(repoRoot, record, { paths = null, keepMaxBytes = KEEP_MAX_BYTES } = {}) {
  const root = path.resolve(repoRoot);
  const chosen = chosenFiles(record, paths, (file) => !doubt(file));
  const waiting = chosen.filter((file) => file.status !== "reverted");
  if (!waiting.length) {
    if (record.files.every((file) => file.status === "reverted")) throw new Error("Everything in this turn is already reverted.");
    if (paths) throw new Error(`${paths.join(", ")} is already reverted.`);
    throw new RevertConflictError("Nothing was reverted: Cortex can't tell whether the agent changed these files. Choose the ones to revert.");
  }

  const targets = waiting.map((file) => ({ file, ...standing(root, file) }));
  const open = targets.filter(({ back }) => !back);
  for (const target of open) {
    if (target.reason || !exists(target.full)) continue;
    try {
      fs.closeSync(fs.openSync(target.full, "r+"));
    } catch (error) {
      target.reason = whyNot(error);
    }
  }
  const conflicts = open.filter(({ reason }) => reason).map(({ file, reason }) => ({ path: file.path, reason }));
  if (conflicts.length) refuse("Nothing was reverted", conflicts);
  keepCurrent(repoRoot, record, open, keepMaxBytes);

  const reverted = [];
  const markReverted = (file) => {
    file.status = "reverted";
    file.revertedAt = new Date().toISOString();
    reverted.push(file.path);
  };
  targets.filter(({ back }) => back).forEach(({ file }) => markReverted(file));
  for (const [at, { file, full }] of open.entries()) {
    try {
      if (projectFile(root, file.path).full !== full) throw new Error("its folder changed just now");
      if (file.action === "added") {
        fs.rmSync(full, { force: true });
      } else {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, oldContent(file));
      }
    } catch (error) {
      // Cut off while writing (a full disk): what was there comes back.
      const untouched = putBackAfterFailure(repoRoot, record, file, full);
      forgetKept(repoRoot, record, open.slice(untouched ? at : at + 1).map((entry) => entry.file));
      saveTurnRecord(repoRoot, record);
      const left = open.length - at;
      throw Object.assign(new RevertConflictError(
        `${file.path} could not be reverted: ${whyNot(error)}.${untouched ? "" : ` Its version from before is in ${keptFile(repoRoot, record, file)}.`} `
          + (reverted.length ? `${reverted.length} of ${targets.length} files went back, ${left} did not. Revert again to finish, or undo.` : "Nothing was reverted."),
        [{ path: file.path, reason: whyNot(error) }],
      ), { done: reverted });
    }
    markReverted(file);
  }
  saveTurnRecord(repoRoot, record);
  return { record, reverted };
}

// True when the file is as it was before the revert started.
function putBackAfterFailure(repoRoot, record, file, full) {
  try {
    if (projectFile(repoRoot, file.path).full !== full) return true; // nothing was written through it
    if (file.kept.absent) fs.rmSync(full, { force: true });
    else if (fileSignature(full) !== file.kept.signature) fs.copyFileSync(keptFile(repoRoot, record, file), full);
    return true;
  } catch {
    return false;
  }
}

// Why the version kept before a revert can't come back, or "".
function whyNotUndo(repoRoot, record, file) {
  const { full, back, reason } = standing(path.resolve(repoRoot), file);
  if (!full) return { reason };
  const { kept } = file;
  if (kept.absent) return { full, reason: back || !exists(full) ? "" : "it was changed after the revert" };
  const copy = keptFile(repoRoot, record, file);
  if (!fs.lstatSync(copy, { throwIfNoEntry: false })?.isFile() || !isOwnFolder(projectDataDir(repoRoot, "chats"), path.dirname(copy)) || fs.statSync(copy).size !== kept.size || fileSignature(copy) !== kept.signature) {
    return { full, reason: "its kept version is missing or damaged" };
  }
  // The same content already: an undo that was cut short.
  if (!back && fileSignature(full) !== kept.signature) return { full, reason: `it was changed after the revert; the version from before the revert is in ${copy}` };
  return { full, reason: "" };
}

// Undoes a revert: the versions kept before it come back, for `paths` or for
// every file that has one. Refuses, writing nothing, if any changed since.
function undoRevert(repoRoot, record, { paths = null } = {}) {
  const root = path.resolve(repoRoot);
  const chosen = chosenFiles(record, paths, (file) => file.kept);
  if (!chosen.length || chosen.some((file) => !file.kept)) throw new Error("There is no revert to undo here.");
  const targets = chosen.map((file) => ({ file, ...whyNotUndo(repoRoot, record, file) }));
  const conflicts = targets.filter(({ reason }) => reason).map(({ file, reason }) => ({ path: file.path, reason }));
  if (conflicts.length) refuse("Nothing was put back", conflicts);

  const restored = [];
  // The record first: a copy is only removed once nothing needs it.
  const finish = () => {
    const done = record.files.filter((file) => restored.includes(file.path));
    done.forEach((file) => { delete file.kept; });
    saveTurnRecord(repoRoot, record);
    forgetKept(repoRoot, record, done);
  };
  for (const { file, full } of targets) {
    try {
      if (projectFile(root, file.path).full !== full) throw new Error("its folder changed just now");
      if (file.kept.absent) {
        fs.rmSync(full, { force: true });
      } else {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.copyFileSync(keptFile(repoRoot, record, file), full);
      }
    } catch (error) {
      finish();
      throw Object.assign(new RevertConflictError(
        `${file.path} could not be put back: ${whyNot(error)}. Its version from before the revert is still kept; undo again to finish.`,
        [{ path: file.path, reason: whyNot(error) }],
      ), { done: restored });
    }
    file.status = "applied";
    delete file.revertedAt;
    file.afterSignature = file.action === "deleted" ? null : fileSignature(full);
    restored.push(file.path);
  }
  finish();
  return { record, restored };
}

module.exports = {
  SAFE_ID,
  RevertConflictError,
  buildTurnRecord,
  saveTurnRecord,
  loadTurnRecord,
  deleteTurnRecords,
  publicTurnView,
  revertTurnFiles,
  undoRevert,
  doubt,
  auditChange,
  sameName,
  summarizeTurn,
  fileSignature,
  newTurnId,
};
