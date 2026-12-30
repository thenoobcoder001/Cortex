"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { redactSecrets } = require("./auditRedact");
const { projectDataDir } = require("./projectData");
const { recall, remember } = require("./projectMemory");

const GENESIS_HASH = "0".repeat(64);
const MAX_BYTES = 10 * 1024 * 1024;

// Cross-process write lock. Several Cortex installs (or the desktop app plus
// a standalone backend) can point at the same repo, e.g. on a network share,
// so the read-tail-then-append sequence has to be serialised across
// processes, not just inside one event loop. An exclusive-create ("wx")
// lockfile works on Windows, macOS, Linux and SMB/NFS shares without native
// dependencies.
const LOCK_STALE_MS = 10_000; // a holder keeps the lock for milliseconds; older = crashed
// The same holder for this long while we wait: crashed too, whatever the time
// on its file says. Waiting stops the whole backend, so not longer than this.
const LOCK_HELD_MS = 1500;
const LOCK_TIMEOUT_MS = 15_000;
// A group gives the lock back after this long, so nobody takes it for crashed.
const HOLD_LOCK_MS = 300;
// Far less than LOCK_STALE_MS of work, and short enough for others to get a turn.
const RECORDS_PER_LOCK = 50;
// Windows reports EPERM/EACCES/EBUSY while another process is deleting the
// lockfile, so those mean "contended" just like EEXIST.
const LOCK_CONTENDED_CODES = new Set(["EEXIST", "EPERM", "EACCES", "EBUSY"]);
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  Atomics.wait(sleepCell, 0, 0, ms);
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM"; // exists but belongs to another user
  }
}

function canonical(entry) {
  // Stable key order so the hash is reproducible regardless of insertion order.
  return JSON.stringify(entry, Object.keys(entry).sort());
}

function hashEntry(prevHash, entryWithoutHash) {
  return crypto.createHash("sha256").update(prevHash + canonical(entryWithoutHash)).digest("hex");
}

// One line of the log. Cortex writes plain values as JSON.stringify gives
// them, so a line that reads differently (a key twice, say) shows something
// else than what was hashed. Null when it is no entry at all. Git can turn the
// line ends of a trail that is committed into \r\n.
function parseLine(text) {
  const line = text.endsWith("\r") ? text.slice(0, -1) : text;
  try {
    const entry = JSON.parse(line);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    if (Object.values(entry).some((value) => value !== null && typeof value === "object")) return null;
    return { entry, exact: JSON.stringify(entry) === line };
  } catch {
    return null;
  }
}

// Reads the last parseable JSON line of a JSONL file without loading the
// whole file, so re-reading the true on-disk tail before every write stays
// cheap even for a 10 MB log.
function readLastEntry(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    let chunk = 64 * 1024;
    for (;;) {
      const start = Math.max(0, size - chunk);
      const buffer = Buffer.alloc(size - start);
      fs.readSync(fd, buffer, 0, buffer.length, start);
      const lines = buffer.toString("utf8").split("\n");
      if (start > 0) lines.shift(); // the first line may be cut mid-record
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index].trim();
        if (!line) continue;
        const parsed = parseLine(line);
        if (parsed) return parsed.entry; // else a corrupt line: keep looking
      }
      if (start === 0) return null;
      chunk *= 4;
    }
  } finally {
    fs.closeSync(fd);
  }
}

// The last `bytes` of a file, or "" when there is none.
function readTail(filePath, bytes) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const { size } = fs.fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readLog(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function readEntries(filePath) {
  let text;
  try {
    text = readLog(filePath);
  } catch {
    return [];
  }
  return text.split("\n").map((line) => line && parseLine(line)?.entry).filter(Boolean);
}

// Written by Cortex right after a line that a crash or power cut left
// unfinished; in the chain, so it vouches for that line and no other.
const CUT_LINE = "audit_line_cut";

const REASONS = {
  EPERM: "the file is write-protected or in use",
  EACCES: "the file is write-protected or in use",
  EBUSY: "the file is in use",
  EROFS: "the disk is read-only",
  ENOSPC: "the disk is full",
};

const when = (time) => new Date(time).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const range = (from, to) => (to > from ? `Entries #${from} to #${to}` : `Entry #${from}`);

// Whole archives gone from the start of the trail, which now begins at `seq`.
const firstArchivesGap = (seq, written) => ({ from: 0, to: Math.max(0, (seq || 1) - 1), written });

function sinceNote({ at, seq, replaced }) {
  if (replaced) return `The project folder was replaced (a new clone or a restored copy), which this PC noticed on ${when(at)}. Whether entries from before are missing can't be told.`;
  return `This PC first saw this trail on ${when(at)}, with entries up to #${seq}. Whether any were missing by then can't be told.`;
}

const ARCHIVE_NAME = /^audit\.jsonl\.(\d+)$/;

function archiveIndex(filePath) {
  return Number(ARCHIVE_NAME.exec(path.basename(filePath))?.[1] || 0);
}

// Append-only, hash-chained audit log of agent actions for a single repo.
// Each line is a JSON record whose `hash` covers its own fields + the
// previous record's hash, so any edit or deletion of a past line breaks
// the chain from that point forward (tamper-evident, not tamper-proof —
// see verify()).
//
// When audit.jsonl grows past maxBytes it is renamed to the next free
// archive slot — audit.jsonl.1, .2, .3, ... (higher = newer) — and nothing is
// ever overwritten or deleted. The chain (and seq) carries on across files:
// the first record of the new audit.jsonl points at the last record of the
// newest archive, so verify() covers the whole history.
//
// A chain can't tell that its end was cut off. So the last number and hash
// written from this PC are also kept in the app's own folder
// (projectMemory.js), and the entry they name has to be in the trail. Others
// may add to the trail after it: a second PC, an older Cortex, or this one
// when it was cut off before it could note the last entry.
class AuditStore {
  constructor(repoRoot, options = {}) {
    this.maxBytes = options.maxBytes ?? MAX_BYTES;
    this.lockStaleMs = options.lockStaleMs ?? LOCK_STALE_MS;
    this.lockHeldMs = options.lockHeldMs ?? LOCK_HELD_MS;
    this.lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
    this.setRepoRoot(repoRoot);
  }

  setRepoRoot(repoRoot) {
    this.repoRoot = path.resolve(repoRoot);
    this.dir = projectDataDir(this.repoRoot, "audit");
    this.logPath = path.join(this.dir, "audit.jsonl");
    this.lockPath = `${this.logPath}.lock`;
    this._seq = 0;
    this._lastHash = null;
    this._archiveCache = new Map(); // archive path -> { key, summary }
  }

  // Archive files, oldest first.
  _archivePaths() {
    let names;
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return [];
    }
    return names
      .filter((name) => ARCHIVE_NAME.test(name))
      .map((name) => path.join(this.dir, name))
      .sort((a, b) => archiveIndex(a) - archiveIndex(b));
  }

  // Every segment of the history, oldest first, ending with the live log.
  _segmentPaths() {
    return [...this._archivePaths(), this.logPath];
  }

  // Always re-reads the tail from disk (called under the write lock): another
  // process may have appended since this instance last wrote, and trusting an
  // in-memory tail is exactly what used to fork the chain.
  _tailHash() {
    let last = readLastEntry(this.logPath);
    if (!last) {
      // Fresh live log right after a rotation: continue from the newest archive.
      const archives = this._archivePaths();
      if (archives.length) last = readLastEntry(archives[archives.length - 1]);
    }
    if (!last) {
      this._seq = 0;
      this._lastHash = GENESIS_HASH;
    } else {
      this._seq = Number.isInteger(last.seq) ? last.seq + 1 : this._readRaw().length;
      this._lastHash = typeof last.hash === "string" ? last.hash : GENESIS_HASH;
    }
    return this._lastHash;
  }

  _acquireLock() {
    const token = `${os.hostname()}:${process.pid}:${crypto.randomBytes(8).toString("hex")}`;
    const deadline = Date.now() + this.lockTimeoutMs;
    let delay = 1;
    let holder = null; // the lock file's text, and since when we see it
    let since = 0;
    let refused = 0;
    for (;;) {
      try {
        const fd = fs.openSync(this.lockPath, "wx");
        try {
          fs.writeSync(fd, JSON.stringify({ token, host: os.hostname(), pid: process.pid, ts: Date.now() }));
        } finally {
          fs.closeSync(fd);
        }
        return token;
      } catch (error) {
        if (!LOCK_CONTENDED_CODES.has(error.code)) throw error;
      }
      const lock = this._readLock();
      if (lock?.raw !== holder) {
        holder = lock?.raw;
        since = performance.now();
      }
      if (lock && (lock.stale || performance.now() - since >= this.lockHeldMs)) {
        if (this._removeLock(lock)) continue;
        refused += 1;
      }
      if (refused > 4 || Date.now() >= deadline) return null;
      sleepSync(delay + Math.floor(Math.random() * 3));
      delay = Math.min(delay * 2, 25);
    }
  }

  // The lock another writer holds, or null when it can't be read (released
  // meanwhile, or in use). It is stale when it is older than lockStaleMs, or
  // when its owner is on this machine and no longer running — or is this very
  // process: record() is fully synchronous, so a lock carrying our own pid can
  // only be a leftover. Something that is not a file is no lock of ours.
  _readLock() {
    let raw;
    let stat;
    try {
      stat = fs.statSync(this.lockPath);
      if (!stat.isFile()) return { raw: "", stale: true, isFile: false };
      raw = fs.readFileSync(this.lockPath, "utf8");
    } catch {
      return null;
    }
    let owner = {};
    try { owner = JSON.parse(raw) || {}; } catch { /* half-written: judge by age only */ }
    const age = Date.now() - stat.mtimeMs;
    const sameHost = owner.host === os.hostname();
    const ownerGone = sameHost && (owner.pid === process.pid || !processAlive(owner.pid));
    return { raw, stale: age >= this.lockStaleMs || ownerGone, isFile: true };
  }

  // True when the lock is out of the way.
  _removeLock({ raw, isFile }) {
    try {
      // What isn't ours is moved aside, never deleted.
      if (!isFile) fs.renameSync(this.lockPath, `${this.lockPath}.aside-${Date.now()}`);
      // Only remove the exact lock judged stale, not a fresh one that
      // replaced it in the meantime.
      else if (fs.readFileSync(this.lockPath, "utf8") === raw) fs.unlinkSync(this.lockPath);
      return true;
    } catch (error) {
      return error.code === "ENOENT"; // someone else removed it first
    }
  }

  _releaseLock(token) {
    if (!token) return;
    try {
      if (fs.readFileSync(this.lockPath, "utf8").includes(token)) fs.unlinkSync(this.lockPath);
    } catch { /* already gone */ }
  }

  _withLock(fn) {
    let token = null;
    try {
      token = this._acquireLock();
    } catch {
      token = null;
    }
    // If the lock cannot be had within lockTimeoutMs, still write: dropping
    // the entry would be worse than the (tail-re-read-narrowed) risk of a
    // fork, which verify() would then surface rather than hide.
    try {
      return fn();
    } finally {
      this._releaseLock(token);
    }
  }

  // Runs under the write lock, so two processes cannot claim the same slot.
  // Archives are never overwritten or deleted.
  _rotateIfNeeded() {
    let size;
    try {
      size = fs.statSync(this.logPath).size;
    } catch {
      return; // live log does not exist yet
    }
    if (size <= this.maxBytes) return;
    const archives = this._archivePaths();
    let slot = archives.length ? archiveIndex(archives[archives.length - 1]) + 1 : 1;
    while (fs.existsSync(`${this.logPath}.${slot}`)) slot += 1;
    fs.renameSync(this.logPath, `${this.logPath}.${slot}`);
  }

  // What stands in the way of this trail, in plain words, or "". A project can
  // come with a file where the audit folder belongs, for example.
  placeProblem() {
    for (const folder of [path.dirname(this.dir), this.dir]) {
      const stat = fs.statSync(folder, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) return `${path.relative(this.repoRoot, folder)} is a file, not a folder`;
    }
    const log = fs.lstatSync(this.logPath, { throwIfNoEntry: false });
    return log && !log.isFile() ? `${path.relative(this.repoRoot, this.logPath)} is not a file` : "";
  }

  // What can't be written now, or could not be before, as a sentence, or "".
  unwritten() {
    let place = "";
    try {
      place = this.placeProblem();
    } catch { /* shows when it is written */ }
    const lost = recall(this.repoRoot, "trail").data?.unwritten;
    if (!lost) return place && `Cortex can't write this project's audit trail (${place}). What agents do here would not be recorded.`;
    return `${lost.count === 1 ? "1 entry" : `${lost.count} entries`} could not be written to this project's audit trail since ${when(lost.since)} (${lost.reason}). What agents did then is not recorded.`;
  }

  _noteUnwritten(count, error) {
    const data = recall(this.repoRoot, "trail").data || {};
    const now = Date.now();
    const reason = error.place || REASONS[error.code] || String(error.code || error.message);
    remember(this.repoRoot, "trail", { ...data, unwritten: { count: (data.unwritten?.count || 0) + count, since: data.unwritten?.since || now, reason } });
  }

  // entry: { source, provider, model, chatId, action, path, oldPath, newPath, command, exitCode, success, detail }
  // Null when it could not be written, which unwritten() then tells: audit
  // failures never break the agent turn that triggered them.
  record(entry) {
    return this._write([entry])[0] || null;
  }

  // Writes entries under one lock and returns the records. Fewer than asked for
  // when the lock was held long enough; the caller goes on with the rest.
  _write(entries) {
    const records = [];
    try {
      const place = this.placeProblem();
      if (place) throw Object.assign(new Error(place), { place });
      fs.mkdirSync(this.dir, { recursive: true });
      this._withLock(() => {
        const started = performance.now();
        const memory = recall(this.repoRoot, "trail");
        let last = null;
        try {
          for (const notice of this._catchUp(memory)) last = this._appendLocked(notice);
          for (const entry of entries) {
            if (records.length && performance.now() - started > HOLD_LOCK_MS) break;
            last = this._appendLocked(entry);
            records.push(last);
          }
        } finally {
          if (last) this._rememberEnd(last, memory.data);
        }
      });
    } catch (error) {
      if (!records.length) this._noteUnwritten(1, error);
    }
    return records;
  }

  // Compares the trail with what this PC last wrote before anything is added,
  // because after that the difference no longer shows. Returns what has to be
  // said in the trail itself, and puts what verify() needs in memory.data.
  _catchUp(memory) {
    const notices = [];
    const problem = (action, detail) => notices.push({ source: "cortex", action, success: false, detail });
    if (this._closeCutLine()) problem(CUT_LINE, "The line before this one was cut off while Cortex was writing it (a crash or a power cut).");
    const seen = memory.data || {};
    const tail = this._tailHash();
    const next = { ...seen };
    if (seen.hash) {
      const archives = this._archivePaths();
      let gap = null;
      if (seen.hash !== tail && !this._contains(seen.hash)) {
        gap = { from: Math.min(this._seq, seen.seq), to: seen.seq, written: seen.at };
      } else if (archives.length < seen.archives) {
        gap = firstArchivesGap(readEntries(archives[0] || this.logPath)[0]?.seq, seen.at);
      }
      if (gap) {
        next.missing = [...(seen.missing || []), gap].slice(-20);
        problem("audit_entries_missing", `${range(gap.from, gap.to)}, written here until ${when(gap.written)}, had been removed.`);
      }
    } else if (tail !== GENESIS_HASH || memory.replaced) {
      next.since = { at: Date.now(), seq: this._seq - 1, replaced: memory.replaced };
    }
    if (seen.unwritten) {
      const { count, since, reason } = seen.unwritten;
      problem("audit_incomplete", `${count === 1 ? "1 entry" : `${count} entries`} could not be written since ${when(since)} (${reason}).`);
      delete next.unwritten;
    }
    memory.data = next;
    return notices;
  }

  _rememberEnd(entry, data = {}) {
    remember(this.repoRoot, "trail", { ...data, seq: entry.seq, hash: entry.hash, at: Date.parse(entry.ts), archives: this._archivePaths().length });
  }

  // Whether an entry with this hash is anywhere in the trail. Usually it is
  // near the end: only others wrote after it.
  _contains(hash) {
    const near = readTail(this.logPath, 256 * 1024);
    if (near.split("\n").some((line) => line.includes(hash) && parseLine(line)?.entry.hash === hash)) return true;
    return this._segmentPaths().some((file) => readEntries(file).some((entry) => entry.hash === hash));
  }

  // Ends a line that has no end, so the next entry doesn't become part of it.
  _closeCutLine() {
    const end = readTail(this.logPath, 1);
    if (!end || end === "\n") return false;
    fs.appendFileSync(this.logPath, "\n", "utf8");
    return true;
  }

  _appendLocked(entry) {
    this._rotateIfNeeded();
    const prevHash = this._tailHash();
    const base = {
      ts: new Date().toISOString(),
      seq: this._seq,
      source: entry.source || "agent",
      provider: entry.provider || "",
      model: entry.model || "",
      chat_id: entry.chatId || "",
      action: entry.action || "",
      // Free-text fields are redacted before hashing, so the chain covers
      // exactly what is stored and the secret never touches disk.
      path: redactSecrets(String(entry.path || "")),
      old_path: redactSecrets(String(entry.oldPath || "")),
      new_path: redactSecrets(String(entry.newPath || "")),
      command: redactSecrets(String(entry.command || "")),
      exit_code: entry.exitCode ?? null,
      success: entry.success !== false,
      detail: redactSecrets(String(entry.detail || "")),
      prev_hash: prevHash,
    };
    const hash = hashEntry(prevHash, base);
    const record = { ...base, hash };
    fs.appendFileSync(this.logPath, `${JSON.stringify(record)}\n`, "utf8");
    this._seq += 1;
    this._lastHash = hash;
    return record;
  }

  // One record per change, a group at a time under one lock. The records, the
  // chain and the rotation are the same as with record() for each.
  recordChanges(changes, meta = {}) {
    const entries = (changes || []).map((change) => ({
      source: "agent",
      action: change.action,
      path: change.path,
      oldPath: change.oldPath,
      newPath: change.newPath,
      ...meta,
      ...(change.source ? { source: change.source, detail: change.detail } : {}),
    }));
    // One that can't be written must not take the rest with it.
    for (let from = 0; from < entries.length;) from += this._write(entries.slice(from, from + RECORDS_PER_LOCK)).length || 1;
  }

  _readRaw() {
    return readEntries(this.logPath);
  }

  // Checks one segment's internal chain and reports where it starts and ends,
  // so verify() can check the links between segments. A line that can't be read
  // breaks it, unless a crash left it unfinished: then it is either the very
  // last one, or Cortex said so in the next.
  _verifySegment(filePath) {
    const text = readLog(filePath);
    const lines = text.split("\n");
    const summary = { ok: true, brokenAtSeq: null, count: 0, firstSeq: null, firstPrev: null, lastSeq: null, lastHash: null };
    const broken = (seq, problem) => ({ ...summary, ok: false, brokenAtSeq: seq, problem });
    const unreadable = () => broken(Number.isInteger(summary.lastSeq) ? summary.lastSeq + 1 : 0, "A line in it can't be read.");
    let skipped = false;
    for (const [at, line] of lines.entries()) {
      if (!line || line === "\r") continue;
      const parsed = parseLine(line);
      if (!parsed) {
        if (skipped) return unreadable();
        skipped = true;
        if (at === lines.length - 1) summary.cut = true;
        continue;
      }
      const { hash, ...rest } = parsed.entry;
      if (skipped && rest.action !== CUT_LINE) return unreadable();
      skipped = false;
      if (!summary.count) Object.assign(summary, { firstSeq: rest.seq ?? null, firstPrev: rest.prev_hash });
      if (!parsed.exact || rest.prev_hash !== (summary.count ? summary.lastHash : summary.firstPrev) || hashEntry(rest.prev_hash, rest) !== hash) {
        return broken(rest.seq ?? null, "This entry was changed, or one before it was changed or removed.");
      }
      Object.assign(summary, { count: summary.count + 1, lastSeq: rest.seq, lastHash: hash });
    }
    return skipped && !summary.cut ? unreadable() : summary;
  }

  // Archives never change once written, so their verification is cached by
  // size + mtime; any later edit to an archive invalidates the cache entry.
  _verifyArchive(filePath) {
    let key = "";
    try {
      const stat = fs.statSync(filePath);
      key = `${stat.size}:${stat.mtimeMs}`;
    } catch { /* vanished: verify (as empty) without caching */ }
    const cached = this._archiveCache.get(filePath);
    if (key && cached && cached.key === key) return cached.summary;
    const summary = this._verifySegment(filePath);
    if (key) this._archiveCache.set(filePath, { key, summary });
    return summary;
  }

  // Returns { ok, brokenAtSeq, segments, entries } over every archive plus the
  // live log, with `problem` when it is not ok and `note` for what can't be
  // known, both as sentences for the person. brokenAtSeq is the first record
  // whose hash no longer matches its contents or whose prev_hash does not point
  // at the record before it (tamper, deletion or corruption), or the first one
  // that is missing (see _checkEnd). Each segment's first record must link
  // to the previous segment's last record; the one accepted exception is a
  // restart at the genesis hash, which logs rotated by older Cortex versions
  // contain. A deleted oldest archive therefore shows up as a broken link.
  verify() {
    let result;
    try {
      const summaries = [
        ...this._archivePaths().map((file) => this._verifyArchive(file)),
        this._verifySegment(this.logPath),
      ];
      result = this._checkEnd(this._verifyLinks(summaries), summaries);
    } catch (error) {
      result = { ok: false, brokenAtSeq: null, segments: 0, entries: 0, problem: `The trail can't be read (${REASONS[error.code] || error.code || error.message}).` };
    }
    const unwritten = this.unwritten();
    return unwritten ? { ...result, ok: false, problem: [unwritten, result.problem].filter(Boolean).join(" "), acknowledgedAt: null } : result;
  }

  // The person knows about these gaps, as verify() named them. That is an entry
  // of its own; the gaps stay, and one that came since is not among them.
  acknowledge(seen) {
    const isSeen = (gap) => !gap.acknowledged && seen.some((other) => other?.to === gap.to && other?.written === gap.written);
    const gaps = (this.verify().gaps || []).filter(isSeen);
    if (!gaps.length) return null;
    const entry = this.record({
      source: "user",
      action: "audit_gap_acknowledged",
      detail: `${gaps.map(({ from, to, written }) => `${range(from, to)}, written here until ${when(written)}`).join("; ")}: known to be missing, said on the desktop.`,
    });
    if (!entry) return null; // unwritten() tells why
    this._withLock(() => {
      const { data } = recall(this.repoRoot, "trail");
      const missing = (data?.missing || []).map((gap) => (isSeen(gap) ? { ...gap, acknowledged: Date.parse(entry.ts) } : gap));
      remember(this.repoRoot, "trail", { ...data, missing });
    });
    return entry;
  }

  _verifyLinks(summaries) {
    let prevHash = GENESIS_HASH;
    let entries = 0;
    for (const summary of summaries) {
      const result = { ok: false, brokenAtSeq: summary.brokenAtSeq, segments: summaries.length, entries };
      if (!summary.ok) return { ...result, problem: summary.problem };
      if (!summary.count) continue;
      if (summary.firstPrev !== prevHash && summary.firstPrev !== GENESIS_HASH) {
        return { ...result, brokenAtSeq: summary.firstSeq, problem: "What came before this entry was removed." };
      }
      entries += summary.count;
      prevHash = summary.lastHash;
    }
    return { ok: true, brokenAtSeq: null, segments: summaries.length, entries };
  }

  // Whether what this PC wrote is still there. A trail not written from here
  // yet is noted as it is now.
  _checkEnd(result, summaries) {
    const { data, replaced } = recall(this.repoRoot, "trail");
    if (!result.ok) return result;
    const end = summaries.findLast((summary) => summary.count);
    const archives = summaries.length - 1;
    if (!data?.hash) {
      const since = data?.since || { at: Date.now(), seq: end?.lastSeq ?? -1, replaced };
      if (end) remember(this.repoRoot, "trail", { ...data, since, seq: end.lastSeq, hash: end.lastHash, at: Date.now(), archives });
      return end || replaced ? { ...result, note: sinceNote(since) } : result;
    }
    const gaps = [...(data.missing || [])];
    if (data.hash !== end?.lastHash && !this._contains(data.hash)) {
      const next = (end?.lastSeq ?? -1) + 1;
      gaps.push({ from: Math.min(next, data.seq), to: data.seq, written: data.at });
    } else if (archives < data.archives) {
      gaps.push(firstArchivesGap(summaries[0].firstSeq, data.at));
    }
    if (gaps.length) {
      const open = gaps.filter((gap) => !gap.acknowledged);
      const list = gaps.map(({ from, to, written, acknowledged }) => (
        `${range(from, to)}, written here until ${when(written)}${acknowledged && open.length ? ` (acknowledged on ${when(acknowledged)})` : ""}`
      )).join("; ");
      return {
        ...result,
        ok: false,
        brokenAtSeq: (open[0] || gaps[0]).from,
        problem: `Missing: ${list}. A restored backup, another git branch or a power cut can do this. If it was none of these, somebody removed them.`,
        gaps,
        acknowledgedAt: open.length ? null : Math.max(...gaps.map((gap) => gap.acknowledged)),
      };
    }
    const notes = [data.since && sinceNote(data.since), summaries.at(-1).cut && "The last line was cut off while it was being written (a crash or a power cut)."].filter(Boolean);
    return notes.length ? { ...result, note: notes.join(" ") } : result;
  }

  // Newest first, reading archives only as far back as the limit needs.
  list({ limit = 200, action = "", provider = "" } = {}) {
    const max = Math.max(1, Number(limit) || 200);
    const segments = this._segmentPaths();
    const out = [];
    for (let index = segments.length - 1; index >= 0 && out.length < max; index -= 1) {
      let entries = readEntries(segments[index]);
      if (action) entries = entries.filter((e) => e.action === action);
      if (provider) entries = entries.filter((e) => e.provider === provider);
      for (let at = entries.length - 1; at >= 0 && out.length < max; at -= 1) out.push(entries[at]);
    }
    return out;
  }

  // Full history, oldest first, as one JSONL document.
  exportJsonl() {
    let out = "";
    for (const file of this._segmentPaths()) {
      let text = "";
      try {
        text = fs.readFileSync(file, "utf8");
      } catch { /* live log may not exist yet */ }
      if (text) out += text.endsWith("\n") ? text : `${text}\n`;
    }
    return out;
  }
}

module.exports = { AuditStore };
