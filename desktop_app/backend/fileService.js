const fs = require("node:fs");
const path = require("node:path");

// Left out of the scan, so of a turn's changes and of Revert too.
const SKIP_NAMES = new Set([".git", ".cortex", ".venv", "__pycache__", "node_modules", "out"]);

// Repo snapshots feed the audit trail's change detection, so their job is
// completeness: the cap is high and, when it is hit, the snapshot says so
// (see snapshotInfo) instead of silently looking complete.
const SNAPSHOT_FILE_LIMIT = 50_000;
// File text is kept only for diffs. Past this total, further files are
// tracked by size + mtime alone so huge repos cannot exhaust memory.
const SNAPSHOT_TEXT_BUDGET_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_INFO = Symbol("snapshotInfo");

// Puts a file's text in its entry. Bytes that are not UTF-8 would not survive
// that, so they are kept too, where JSON.stringify doesn't see them.
function setText(entry, bytes) {
  entry.text = bytes.toString("utf8");
  if (entry.text.includes("\uFFFD")) Object.defineProperty(entry, "bytes", { value: bytes, enumerable: false });
}

const sameBytes = (a, b) => !a.bytes || !b.bytes || a.bytes.equals(b.bytes);

// Returns { files, truncated }: truncated is true when at least one more
// file existed beyond `limit`.
function walkFilesDetailed(root, limit = 200) {
  const files = [];
  const stack = [root];
  let truncated = false;
  while (stack.length && !truncated) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIP_NAMES.has(entry.name)) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (files.length >= limit) {
        truncated = true;
        break;
      }
      files.push(fullPath);
    }
  }
  return { files, truncated };
}

// Hands the event loop back whenever `sliceMs` of work has been done, so a
// long scan never holds up streaming, approvals or voice.
function slicer(sliceMs) {
  let started = performance.now();
  return () => {
    if (performance.now() - started < sliceMs) return null;
    return new Promise((resolve) => setImmediate(() => { started = performance.now(); resolve(); }));
  };
}

const SCAN_SLICE_MS = 8;
const SCAN_READERS = 8;

function walkFiles(root, limit = 200) {
  return walkFilesDetailed(root, limit).files;
}

// { truncated, limit, fileCount } for a state built by snapshotRepoState,
// or null for one that was not (e.g. a baseline loaded back from disk).
function snapshotInfo(state) {
  return (state && state[SNAPSHOT_INFO]) || null;
}

function buildUnifiedDiff(relativePath, beforeText, afterText) {
  const beforeLines = String(beforeText || "").split("\n");
  const afterLines = String(afterText || "").split("\n");
  const header = [`--- a/${relativePath}`, `+++ b/${relativePath}`];
  if (beforeText === afterText) {
    return header.join("\n");
  }

  const body = [];
  const maxLines = Math.max(beforeLines.length, afterLines.length);
  body.push(`@@ -1,${beforeLines.length} +1,${afterLines.length} @@`);
  for (let index = 0; index < maxLines; index += 1) {
    const beforeLine = beforeLines[index];
    const afterLine = afterLines[index];
    if (beforeLine === afterLine) {
      if (beforeLine !== undefined) {
        body.push(` ${beforeLine}`);
      }
      continue;
    }
    if (beforeLine !== undefined) {
      body.push(`-${beforeLine}`);
    }
    if (afterLine !== undefined) {
      body.push(`+${afterLine}`);
    }
  }
  return [...header, ...body].join("\n");
}

// Whether a path is in the project, also after the links on the way to it are
// followed. One that doesn't exist is judged by its name.
function isInside(root, target) {
  const under = (from, to) => {
    const relative = path.relative(from, to);
    return !/^\.\.([\\/]|$)/.test(relative) && !path.isAbsolute(relative);
  };
  if (!under(path.resolve(root), path.resolve(target))) return false;
  try {
    return under(fs.realpathSync.native(root), fs.realpathSync.native(target));
  } catch (error) {
    return error.code === "ENOENT";
  }
}

class RepoFileService {
  constructor(repoRoot) {
    this.repoRoot = path.resolve(repoRoot);
  }

  setRepoRoot(root) {
    const resolved = path.resolve(root);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      return [false, `Directory not found: ${resolved}`];
    }
    this.repoRoot = resolved;
    return [true, `Repo root switched to: ${this.repoRoot}`];
  }

  resolveRepoPath(rawPath) {
    if (!rawPath) {
      return [null, "Path is required."];
    }
    const candidate = path.isAbsolute(rawPath) ? rawPath : path.join(this.repoRoot, rawPath);
    const resolved = path.resolve(candidate);
    if (!isInside(this.repoRoot, resolved)) {
      return [null, "Path rejected: outside repo root."];
    }
    return [resolved, ""];
  }

  listFiles(root = this.repoRoot, limit = 200) {
    return walkFiles(path.resolve(root), limit);
  }

  snapshotRepoState(root = this.repoRoot, {
    limit = SNAPSHOT_FILE_LIMIT,
    maxFileBytes = 200_000,
    maxTextBytes = SNAPSHOT_TEXT_BUDGET_BYTES,
  } = {}) {
    const state = {};
    const { files, truncated } = walkFilesDetailed(path.resolve(root), limit);
    let textBytes = 0;
    for (const fullPath of files) {
      const stats = fs.statSync(fullPath);
      const relativePath = path.relative(root, fullPath).replaceAll("\\", "/");
      const entry = { path: fullPath, size: stats.size, mtimeMs: stats.mtimeMs, text: null };
      state[relativePath] = entry;
      if (stats.size > maxFileBytes || textBytes + stats.size > maxTextBytes) continue;
      try {
        setText(entry, fs.readFileSync(fullPath));
        textBytes += stats.size;
      } catch {
        // Can't be read: known by its size and time alone.
      }
    }
    // Symbol key: invisible to Object.keys/JSON, cannot collide with a path.
    Object.defineProperty(state, SNAPSHOT_INFO, {
      value: { truncated, limit, fileCount: files.length },
      enumerable: false,
    });
    return state;
  }

  // snapshotRepoState without holding up the rest of Cortex: folders are
  // listed in slices of a few milliseconds and files are read side by side in
  // the background. Other programs keep running meanwhile, so a file or folder
  // that is gone by the time it is read counts as not there. Any other error
  // still fails the scan: a folder that can't be read is never skipped silently.
  //
  // `before` is an earlier state to compare with. A file with the size and
  // time it had then is one diffRepoState never looks into, so its text is
  // taken from there instead of being read again.
  async snapshotRepoStateAsync(root = this.repoRoot, {
    limit = SNAPSHOT_FILE_LIMIT,
    maxFileBytes = 200_000,
    maxTextBytes = SNAPSHOT_TEXT_BUDGET_BYTES,
    sliceMs = SCAN_SLICE_MS,
    before = null,
  } = {}) {
    const pause = slicer(sliceMs);
    const unlessGone = (read) => {
      try {
        return read();
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    };
    const base = path.resolve(root);
    const files = [];
    const stack = [base];
    let truncated = false;
    while (stack.length && !truncated) {
      const current = stack.pop();
      const entries = current === base
        ? fs.readdirSync(current, { withFileTypes: true })
        : unlessGone(() => fs.readdirSync(current, { withFileTypes: true })) || [];
      for (const entry of entries) {
        if (SKIP_NAMES.has(entry.name)) continue;
        const fullPath = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(fullPath);
          continue;
        }
        if (!entry.isFile()) continue;
        if (files.length >= limit) {
          truncated = true;
          break;
        }
        files.push(fullPath);
      }
      const wait = pause();
      if (wait) await wait;
    }

    const state = {};
    const toRead = [];
    let textBytes = 0;
    let fileCount = 0;
    for (const fullPath of files) {
      const wait = pause();
      if (wait) await wait;
      const stats = unlessGone(() => fs.statSync(fullPath));
      if (!stats) continue;
      fileCount += 1;
      const relativePath = path.relative(base, fullPath).replaceAll("\\", "/");
      const entry = { path: fullPath, size: stats.size, mtimeMs: stats.mtimeMs, text: null };
      state[relativePath] = entry;
      if (stats.size > maxFileBytes || textBytes + stats.size > maxTextBytes) continue;
      textBytes += stats.size;
      const earlier = before?.[relativePath];
      if (earlier?.text != null && earlier.size === entry.size && earlier.mtimeMs === entry.mtimeMs) state[relativePath] = earlier;
      else toRead.push(entry);
    }

    let next = 0;
    const reader = async () => {
      while (next < toRead.length) {
        const entry = toRead[next];
        next += 1;
        const bytes = await new Promise((resolve) => fs.readFile(entry.path, (error, data) => resolve(error ? null : data)));
        if (bytes) setText(entry, bytes);
      }
    };
    await Promise.all(Array.from({ length: SCAN_READERS }, reader));

    Object.defineProperty(state, SNAPSHOT_INFO, {
      value: { truncated, limit, fileCount },
      enumerable: false,
    });
    return state;
  }

  diffRepoState(before, after) {
    const changes = [];
    const allPaths = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const relativePath of [...allPaths].sort()) {
      const previous = before[relativePath];
      const current = after[relativePath];
      if (!previous && current) {
        changes.push({
          action: "create",
          path: relativePath,
          oldPath: "",
          newPath: "",
          diff: buildUnifiedDiff(relativePath, "", current.text || ""),
        });
        continue;
      }
      if (previous && !current) {
        changes.push({
          action: "delete",
          path: relativePath,
          oldPath: "",
          newPath: "",
          diff: buildUnifiedDiff(relativePath, previous.text || "", ""),
        });
        continue;
      }
      if (!previous || !current) {
        continue;
      }
      if (previous.size === current.size && previous.mtimeMs === current.mtimeMs) {
        continue;
      }
      const beforeText = previous.text || "";
      const afterText = current.text || "";
      // Text is only kept for files under the size/text budget. When either
      // side has none, size + mtime is the only evidence, and a changed file
      // must still be reported rather than compared as "" === "".
      const contentKnown = previous.text != null && current.text != null;
      if (contentKnown && beforeText === afterText && sameBytes(previous, current)) {
        continue;
      }
      changes.push({
        action: "edit",
        path: relativePath,
        oldPath: "",
        newPath: "",
        diff: contentKnown ? buildUnifiedDiff(relativePath, beforeText, afterText) : buildUnifiedDiff(relativePath, "", ""),
      });
    }
    return changes;
  }

  readUtf8(filePath, maxChars = 6000) {
    const content = fs.readFileSync(filePath, "utf8");
    if (content.length <= maxChars) {
      return [content, false];
    }
    return [`${content.slice(0, maxChars)}\n\n...[truncated]...`, true];
  }
}

module.exports = {
  SKIP_NAMES,
  RepoFileService,
  buildUnifiedDiff,
  isInside,
  snapshotInfo,
  SNAPSHOT_FILE_LIMIT,
};
