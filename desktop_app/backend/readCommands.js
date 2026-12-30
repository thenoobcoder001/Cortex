"use strict";

// Which shell commands only read, and only inside the project. Those run
// without a question (claudeGate.js), so a command, an option or a path that
// isn't known for certain here counts as "not only reading" and asks.

const fs = require("node:fs");
const path = require("node:path");
const { gitSettingsReason } = require("./gitPrograms");
const { toNativePath } = require("./riskyCommands");

const WINDOWS = process.platform === "win32";

// ── Paths ──────────────────────────────────────────────────────────────────

function within(root, full) {
  const relative = path.relative(root, full);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Where a path really is, links followed. What doesn't exist (yet) is where
// its folder is. Throws for a link that leads nowhere.
function realPath(full) {
  for (let existing = full; ; existing = path.dirname(existing)) {
    try {
      fs.lstatSync(existing);
    } catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code) || path.dirname(existing) === existing) throw error;
      continue;
    }
    return path.join(fs.realpathSync.native(existing), path.relative(existing, full));
  }
}

// True when a path, as typed in folder `cwd`, is in the project: by its name
// and by where its links lead. The name goes first, so a network address is
// never contacted.
function insideProject(target, { repoRoot, cwd = "" }) {
  const text = String(target);
  if (!repoRoot || /^~/.test(text)) return false;
  // Git Bash has its own "/", "C:x" depends on the drive, and Windows takes
  // ".. " for "..".
  if (WINDOWS && (/^\/(?![a-z](?:\/|$))/i.test(text) || /^[a-z]:(?![\\/])/i.test(text) || text.split(/[\\/]/).some((part) => /^[. ]{2,}$/.test(part) && part !== ".."))) return false;
  const native = toNativePath(text);
  try {
    const base = path.resolve(cwd || repoRoot);
    const root = realPath(path.resolve(repoRoot));
    const full = path.resolve(base, native);
    if (!within(path.resolve(repoRoot), full) && !within(root, full)) return false;
    if (!within(root, realPath(full))) return false;
    // "link/../x" is next to where the link leads, not next to the link.
    if (!/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(native)) return true;
    const start = path.isAbsolute(native) ? path.parse(full).root : realPath(base);
    let place = start;
    return native.slice(path.isAbsolute(native) ? path.parse(native).root.length : 0).split(WINDOWS ? /[\\/]/ : "/").every((part) => {
      place = part === ".." ? path.dirname(place) : realPath(path.join(place, part));
      return path.isAbsolute(native) || within(root, place);
    }) && within(root, place);
  } catch {
    return false;
  }
}

const MAX_MATCHES = 3000;

// The same for a word like "src/*.js": the folder it starts in, and every link
// it can match. A name that looks like an option doesn't count as a file.
function matchesInside(word, where) {
  const parts = toNativePath(word).split(WINDOWS ? /[\\/]/ : "/");
  const first = parts.findIndex((part) => /[*?[]/.test(part));
  // ".*" is also "..".
  if (parts.slice(first).some((part) => part === ".." || /^\.{1,2}[*?[]/.test(part))) return false;
  const start = parts.slice(0, first).join("/");
  if (!insideProject(first ? `${start}/` : ".", where)) return false;
  let left = MAX_MATCHES;
  const walk = (folder, [part, ...rest], top) => {
    if (part === undefined) return true;
    if (!/[*?[]/.test(part)) return insideProject(path.join(folder, part), where) && walk(path.join(folder, part), rest);
    // Rather too many names than too few.
    const matches = new RegExp(`^${part.replace(/\[.*\]/g, "*").replace(/[.+^${}()|\\[\]]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".")}$`, "is");
    let entries;
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      return ["ENOENT", "ENOTDIR"].includes(error.code);
    }
    if (part === "**" && !walk(folder, rest)) return false;
    return entries.every((entry) => {
      left -= 1;
      if (left < 0) return false;
      const full = path.join(folder, entry.name);
      if (part === "**" && entry.isDirectory() && !walk(full, [part, ...rest])) return false;
      if (!matches.test(entry.name)) return true;
      if (top && first === 0 && entry.name.startsWith("-")) return false;
      if (entry.isSymbolicLink() && !insideProject(full, where)) return false;
      return !rest.length || entry.isFile() || walk(full, rest);
    });
  };
  return walk(path.resolve(where.cwd || where.repoRoot, start ? `${start}/` : (first ? path.sep : ".")), parts.slice(first), true);
}

// ── Commands ───────────────────────────────────────────────────────────────

const names = (text) => new Set(text.split(" "));

// The options of a command that are known to only read. `flags`: letters without
// a value; `values`: letters with one, which is checked like a path; `texts`:
// letters whose value is never a file; `long`: "--" options, whose "=value" is
// checked like a path. `operands`: "files" (when not said), "text" (never a
// file), "pattern" (the first is what to look for) or "none".
const command = ({ flags = "", values = "", texts = "", long = "", operands = "files" }) => ({ flags, values, texts, long: names(long), operands });
// "-R" is not here: it follows links to wherever they lead.
const GREP = command({ flags: "EFGPivwxcLloqsbHhnTZaIrUzy", values: "ABCDdmef", operands: "pattern", long: "extended-regexp fixed-strings basic-regexp perl-regexp regexp file ignore-case no-ignore-case invert-match word-regexp line-regexp count color colour files-without-match files-with-matches max-count only-matching quiet silent no-messages byte-offset with-filename no-filename label line-number initial-tab null after-context before-context context text binary-files exclude exclude-dir include recursive null-data line-buffered" });
const LS = command({ flags: "aAbBcCdfFgGhHiklmnNopqQrRsStuUvxXZ1", values: "ITw", long: "all almost-all author escape block-size ignore-backups color directory classify file-type format full-time group-directories-first no-group human-readable si hide indicator-style inode ignore kibibytes numeric-uid-gid literal hide-control-chars show-control-chars quote-name quoting-style reverse recursive size sort time time-style tabsize width" });
const TEXT = command({ operands: "text" });
const READERS = {
  ls: LS,
  dir: LS,
  cat: command({ flags: "AbeEnstTuv", long: "show-all number-nonblank show-ends number squeeze-blank show-tabs show-nonprinting" }),
  head: command({ flags: "qvz", values: "nc", long: "lines bytes quiet silent verbose zero-terminated" }),
  tail: command({ flags: "fFqvz", values: "ncs", long: "follow retry lines bytes sleep-interval quiet silent verbose zero-terminated" }),
  wc: command({ flags: "cmlLw", long: "bytes chars lines max-line-length words total" }),
  nl: command({ flags: "p", values: "bdfhilnsvw", long: "body-numbering header-numbering footer-numbering line-increment number-format number-separator number-width starting-line-number" }),
  cut: command({ flags: "szn", texts: "bcdf", long: "bytes characters delimiter fields complement only-delimited output-delimiter zero-terminated" }),
  sort: command({ flags: "bdfghiMnRrVcCmsuz", texts: "kt", long: "ignore-leading-blanks dictionary-order ignore-case general-numeric-sort human-numeric-sort month-sort numeric-sort version-sort reverse key field-separator check stable unique zero-terminated" }),
  uniq: command({ flags: "cdui", operands: "none", long: "count repeated unique ignore-case" }), // a second file is written
  // Not "-r": it follows links inside the folders it compares.
  diff: command({ flags: "abBcdeEiNpqstTuwyZ", values: "CFILUW", long: "normal brief report-identical-files context unified side-by-side width left-column suppress-common-lines show-c-function show-function-line label expand-tabs new-file ignore-case ignore-tab-expansion ignore-trailing-space ignore-space-change ignore-all-space ignore-blank-lines ignore-matching-lines text strip-trailing-cr minimal color" }),
  cmp: command({ flags: "bls", values: "in", long: "print-bytes ignore-initial verbose bytes quiet silent" }),
  stat: command({ flags: "Lftx", texts: "c", long: "dereference file-system format printf terse" }),
  du: command({ flags: "abchkmsSx0", values: "dt", long: "all apparent-size bytes total max-depth human-readable separate-dirs si summarize one-file-system null threshold time" }),
  df: command({ flags: "ahHiklPT", long: "all human-readable si inodes local portability print-type total" }),
  tree: command({ flags: "adfhinpsDF", texts: "ILP", long: "noreport dirsfirst gitignore du prune" }),
  rg: command({ flags: "nilwFcvSosPUHNhpaIqux.0", values: "ABCgtTmMjeEfrd", operands: "pattern", long: "files regexp file line-number no-line-number ignore-case smart-case case-sensitive word-regexp line-regexp fixed-strings count count-matches invert-match files-with-matches files-without-match only-matching hidden no-ignore no-ignore-vcs glob iglob type type-not max-count max-depth max-columns after-context before-context context multiline multiline-dotall pcre2 no-heading heading color json stats sort sortr replace trim with-filename no-filename vimgrep unrestricted quiet no-messages null text no-config" }),
  which: command({ flags: "a", long: "all" }),
  realpath: command({ flags: "emsqLPz", long: "canonicalize-existing canonicalize-missing no-symlinks strip quiet logical physical relative-to relative-base zero" }),
  pwd: command({ flags: "LPW", operands: "none" }),
  uname: command({ flags: "asnrvmpio", operands: "none", long: "all" }),
  whoami: command({ operands: "none" }),
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  // These open no file.
  echo: TEXT, printf: TEXT, seq: TEXT, sleep: TEXT, tr: TEXT, basename: TEXT, dirname: TEXT, true: TEXT, false: TEXT,
};
// Not here: what writes a file, starts a program or reads names from a file
// (--output, --ext-diff, --no-index, --contents, --exclude-from...).
const GIT = command({
  flags: "abcdefghiklmopqrstuvwxzEFPRDW", values: "GLSOnUXMCB",
  long: "all author author-date-order abbrev abbrev-commit abbrev-ref absolute-git-dir ancestry-path always always-absolute after before branch branches break-rewrites boundary cached candidates cc check cherry-mark cherry-pick children color color-words committer compact-summary contains count date date-order decorate deleted dense diff-algorithm diff-filter dirstat dirty directory error-unmatch exact-match exclude exclude-standard first-parent find-copies find-copies-harder find-renames follow format full-index full-name full-history full-tree function-context git-common-dir git-dir graph grep histogram ignore-all-space ignore-blank-lines ignore-cr-at-eol ignore-space-at-eol ignore-space-change ignore-submodules ignored incremental inter-hunk-context invert-grep is-bare-repository is-inside-git-dir is-inside-work-tree killed left-only left-right line-porcelain local-env-vars log-size long match max-count max-parents merge-base merges mailmap min-parents minimal modified name-only name-status no-abbrev no-abbrev-commit no-color no-decorate no-empty-directory no-ext-diff no-merges no-notes no-patch no-prefix no-renames no-textconv not notes numbered numstat object-only oneline others parents patch patch-with-stat patience pickaxe-all pickaxe-regex porcelain pretty quiet raw reflog regexp-ignore-case relative-date relative remotes reverse right-only root shortstat short show-toplevel show-prefix show-cdup show-current show-email show-name show-number show-stash show-superproject-working-tree simplify-by-decoration simplify-merges since skip source sparse stage staged stat stat-count stat-width submodule summary symbolic symbolic-full-name tags text topo-order unified unmerged until untracked-files use-mailmap verify walk-reflogs word-diff word-diff-regex",
});
const GIT_READERS = names("status log diff show rev-parse ls-files ls-tree blame describe shortlog");
const GIT_LISTS = { branch: /^(?:-a|-r|-v|-vv|--all|--list|--show-current)$/, remote: /^-v$/ };
const VERSIONED = names("node npm npx yarn pnpm python python3 pip pip3 git cargo rustc tsc java deno bun");
const VERSIONED_BY = /^(?:--version|-v|-V)$/;
// What find may look for: tests without a value, with one, and with a file.
// Not "-L" and "-follow": they follow links to wherever they lead.
const FIND_ALONE = names("( ) ! , -not -a -and -o -or -true -false -print -print0 -ls -prune -quit -empty -depth -d -daystart -mount -xdev -noleaf -readable -writable -executable -nouser -nogroup");
const FIND_TEXTS = names("-name -iname -path -ipath -wholename -iwholename -regex -iregex -regextype -lname -ilname -type -xtype -size -mtime -atime -ctime -mmin -amin -cmin -maxdepth -mindepth -perm -user -group -uid -gid -links -inum -used -fstype -printf");
const FIND_FILES = /^-(?:samefile|newer|anewer|cnewer|newer[aBcm][aBcmt])$/;

const POWERSHELL_READERS = names("get-childitem get-content get-location get-item test-path select-string resolve-path ls dir gci cat type gc pwd");
const POWERSHELL_FLAGS = names("-path -literalpath -recurse -filter -include -exclude -name -file -directory -force -raw -totalcount -head -first -tail -depth -pattern -simplematch -casesensitive -context -encoding -list -quiet -hidden -pathtype -erroraction");

// The simple commands in a shell line, each as its words; null when the line
// has anything whose meaning isn't plain (variables, redirections, escapes...).
// `globs` holds the places of the words the shell turns into file names.
function plainCommands(line) {
  const text = String(line).replace(/\s(?:[12&]?>\s?\/dev\/null|2>&1)(?=\s|$|[;|])/g, " ");
  // Other kinds of space don't end a word in the shell.
  if (/[^\S \t\n]|[\0-\x08\x0e-\x1f\x7f]/.test(text)) return null;
  const start = () => Object.assign([], { globs: new Set() });
  const commands = [start()];
  let word = null;
  const endWord = () => { if (word !== null) commands.at(-1).push(word); word = null; };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === "'" || char === "\"") {
      const close = text.indexOf(char, i + 1);
      if (close < 0) return null;
      const quoted = text.slice(i + 1, close);
      if (char === "\"" && /[$`\\!]/.test(quoted)) return null;
      word = (word ?? "") + quoted;
      i = close;
    } else if (/\s/.test(char) && char !== "\n") {
      endWord();
    } else if (char === ";" || char === "\n" || char === "|" || (char === "&" && text[i + 1] === "&")) {
      endWord();
      if (char === "&" || (char === "|" && text[i + 1] === "|")) i += 1;
      commands.push(start());
    } else if (char === "~" && /[\w^~}]$/.test(word ?? "")) {
      // HEAD~1: only at the start of a word, or after "=" or ":", is it a home folder.
      word += char;
    } else if (char === "{" && /[@^]$/.test(word ?? "") && /^\{-?\w+(?:[.-]\w+)*\}/.test(text.slice(i))) {
      // HEAD@{1}, HEAD^{commit}: without "," or ".." the shell leaves it as it is.
      const close = text.indexOf("}", i);
      word += text.slice(i, close + 1);
      i = close;
    } else if (/[$`\\<>(){}&#!~]/.test(char)) {
      return null;
    } else {
      if (/[*?[]/.test(char)) commands.at(-1).globs.add(commands.at(-1).length);
      word = (word ?? "") + char;
    }
  }
  endWord();
  return commands.filter((words) => words.length);
}

// The words and option values that have to be in the project, or null when an
// option isn't known to only read.
function filesNamed(spec, args, globs) {
  const files = [];
  const operands = [];
  let pattern = spec.operands !== "pattern"; // true once it is known
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      for (let rest = i + 1; rest < args.length; rest += 1) operands.push(rest);
      break;
    }
    const [, long, value] = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg) || [];
    if (long) {
      if (!spec.long.has(long)) return null;
      if (["regexp", "file", "files"].includes(long)) pattern = true;
      if (value) files.push(value);
    } else if (/^-./.test(arg)) {
      for (let at = 1; at < arg.length; at += 1) {
        const letter = arg[at];
        const rest = arg.slice(at + 1);
        if (spec.texts.includes(letter)) {
          if (!rest && !globs.has(i + 1)) i += 1;
          break;
        }
        if (spec.values.includes(letter)) {
          if (letter === "e" || letter === "f") pattern = true;
          if (rest) files.push(rest);
          break;
        }
        if (!spec.flags.includes(letter) && !/\d/.test(letter)) return null;
      }
    } else {
      operands.push(i);
    }
  }
  if (spec.operands === "none" && operands.length) return null;
  // What to look for can look like a path. It is the first word, unless an
  // option says it, or the shell makes several words of it.
  if (!pattern && !globs.has(operands[0])) operands.shift();
  return [...files, ...operands.filter((at) => !globs.has(at)).map((at) => args[at])];
}

function findNames(args) {
  let at = 0;
  while (/^-(?:[HP]|O\d)$/.test(args[at] || "")) at += 1;
  const files = [];
  while (at < args.length && !/^-/.test(args[at]) && !FIND_ALONE.has(args[at])) files.push(args[at++]);
  for (; at < args.length; at += 1) {
    if (FIND_ALONE.has(args[at])) continue;
    if (FIND_FILES.test(args[at])) files.push(args[at + 1] ?? "");
    else if (!FIND_TEXTS.has(args[at])) return null;
    at += 1;
  }
  return files;
}

// What a command reads, as paths to check; null when it may do more than read.
function readsFiles(words) {
  const [name, ...args] = words;
  if (args.length === 1 && VERSIONED.has(name) && VERSIONED_BY.test(args[0])) return [];
  const globs = new Set([...words.globs].map((at) => at - 1));
  // The names of files that match can look like options.
  if (globs.size && ["sort", "tree", "rg", "sed", "find", "git", "diff", "cd"].includes(name)) return null;
  if (name === "cd") return args.length === 1 && args[0] && !args[0].startsWith("-") ? args : null;
  if (name === "sed") return args[0] === "-n" && /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/.test(args[1] || "") && !args.slice(2).some((arg) => arg.startsWith("-")) ? args.slice(2) : null;
  if (name === "find") return findNames(args);
  if (name === "date") return args.every((arg) => /^(?:\+.*|-u|-I[a-z]*)$/.test(arg)) ? [] : null;
  // "printf -v" sets a variable, PATH too.
  if (name === "printf" && args[0]?.startsWith("-")) return null;
  if (name === "git") {
    const [verb, ...rest] = args;
    if (Object.hasOwn(GIT_LISTS, verb || "")) return rest.every((arg) => GIT_LISTS[verb].test(arg)) ? [] : null;
    return GIT_READERS.has(verb) ? filesNamed(GIT, rest, globs) : null;
  }
  if (!Object.hasOwn(READERS, name)) return null;
  return READERS[name].operands === "text" ? [] : filesNamed(READERS[name], args, globs);
}

// Follows a line's commands. `check(words, isInside, places)` says whether one is
// fine, where isInside(path) looks from every folder (`places`) the line can be
// in by then: a "cd" may have failed.
function everyCommand(line, { repoRoot, cwd = "" }, check) {
  const commands = plainCommands(line);
  let places = [path.resolve(cwd || repoRoot)];
  const isInside = (word, test = insideProject) => places.every((place) => test(word, { repoRoot, cwd: place }));
  if (!commands?.length || !isInside(".")) return false;
  return commands.every((words) => {
    if (![...words.globs].every((at) => isInside(words[at], matchesInside)) || !check(words, isInside, places)) return false;
    if (words[0] === "cd") places = [...new Set([...places, ...places.map((place) => path.resolve(place, toNativePath(words[1])))])];
    return true;
  });
}

// Why a line with git in it needs the person whatever git is told to do, or "":
// the project's git settings start a program of their own.
function gitWarning(line, where) {
  let reason = "";
  everyCommand(line, where, ([name], isInside, places) => {
    if (name === "git") reason ||= gitSettingsReason(places, isInside);
    return true;
  });
  return reason;
}

function commandReads(words, isInside, places) {
  if (words[0] === "git" && !(words.length === 2 && VERSIONED_BY.test(words[1])) && gitSettingsReason(places, isInside)) return false;
  // Two folders: what is in them is compared, links followed.
  const inside = (file) => isInside(file) && (words[0] !== "diff" || isInside(`${file}/*`, matchesInside));
  return Boolean(readsFiles(words)?.every((file) => file === "/dev/null" || inside(file)));
}

function powershellReads(line, where) {
  // PowerShell has rules of its own; only one plain command passes.
  // It takes "\\" and drives for paths on every system, Node only on Windows.
  if (!WINDOWS && /\\|(?:^|[\s,:])[a-z]:/i.test(line)) return false;
  if (!/^[\w .:\\/,*-]+$/.test(line)) return false;
  const [name, ...args] = line.trim().split(/ +/);
  if (!POWERSHELL_READERS.has(name.toLowerCase()) || !insideProject(".", where)) return false;
  return args.every((arg) => {
    let value = arg;
    if (arg.startsWith("-")) {
      const [flag] = arg.split(":");
      if (!POWERSHELL_FLAGS.has(flag.toLowerCase())) return false;
      value = arg.slice(flag.length + 1);
    }
    return value.split(",").every((word) => {
      // Other drives aren't files: env:, HKCU:, cert:, variable:...
      if (/^\/|:/.test(word.replace(/^[a-z]:[\\/]/i, ""))) return false;
      return !word || (word.includes("*") ? matchesInside(word, where) : insideProject(word, where));
    });
  });
}

function onlyReads(tool, line, where) {
  return tool === "PowerShell" ? powershellReads(line, where) : everyCommand(line, where, commandReads);
}

module.exports = { commandReads, everyCommand, gitWarning, insideProject, onlyReads, plainCommands, realPath };
