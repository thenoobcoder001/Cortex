"use strict";

// Decides, before Claude uses a tool, whether the person has to be asked first.
//
// Claude asks Cortex about every tool call (a PreToolUse callback on its pipe,
// see claudeLive.js) before it looks at anything else. Its own permission
// question comes later, and there a project's PermissionRequest hook can answer
// before the person does, and an "allow" rule or hook can skip it. So whatever
// needs a person is asked for here, and Claude's own question for the same call
// is then answered with what the person said.
//
// Only what the chat's mode lets run anyway passes without a question. Claude
// still checks those calls itself, as it does without Cortex.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SKIP_NAMES } = require("./fileService");
const { projectDataDir } = require("./projectData");
const { commandReads, everyCommand, gitWarning, insideProject, onlyReads, plainCommands, realPath } = require("./readCommands");
const { CLAUDE_SHELL_TOOLS, assessCommand, toNativePath } = require("./riskyCommands");

// Claude repeats this with its own question when nothing else made it ask.
const PASSED_GATE = "Checked by Cortex";

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "LSP"]);
const goesOutside = (tool) => tool === "WebFetch" || tool === "WebSearch" || tool.startsWith("mcp__");

// What Accept edits covers besides Claude's own edit tools.
const FILE_COMMANDS = new Set(["mkdir", "touch", "cp", "mv", "rm", "rmdir"]);
// Files in a project that decide what runs, what is allowed or what an
// agent is told to do.
const PROTECTED = new Set([".git", ".claude", ".cortex", ".vscode", ".idea", ".husky", ".cursor", ".mcp.json", ".gitmodules", ".gitconfig", ".bashrc", ".bash_profile", ".zshrc", ".profile", ".npmrc", "claude.md", "claude.local.md", ".claudeignore", "agents.md", ".agents", "gemini.md", "hermes.md", ".hermes.md", ".hermes"]);

// A file inside the project that Accept edits may change without asking. Not in
// a folder such as node_modules or out: the person would not see it in the
// turn's changes and could not revert it.
function editableFile(file, { repoRoot, cwd = "" }) {
  if (!file || !insideProject(file, { repoRoot, cwd })) return false;
  const root = path.resolve(repoRoot);
  const full = path.resolve(cwd || root, toNativePath(file));
  const relative = path.relative(root, full);
  const real = path.relative(realPath(root), realPath(full));
  // "x::$DATA" and "GIT~1" are other names Windows has for a file.
  if (!relative || !real || /:|~\d/.test(relative)) return false;
  return ![relative, real].some((part) => part.toLowerCase().split(/[\\/]/).some((name) => PROTECTED.has(name.replace(/[. ]+$/, "")) || SKIP_NAMES.has(name.replace(/[. ]+$/, ""))));
}

function onlyChangesProjectFiles(command, { repoRoot, cwd }) {
  return everyCommand(command, { repoRoot, cwd }, (words, isInside, places) => {
    const [name, ...args] = words;
    // Not git: a file changed earlier in the line can be one of its settings.
    if (!FILE_COMMANDS.has(name)) return name !== "cd" && name !== "git" && commandReads(words, isInside, places);
    // An option with a value of its own can name another folder; "cp -L" copies
    // what a link leads to.
    const files = args.filter((arg) => !/^-[a-zA-Z]+$/.test(arg));
    return !words.globs.size && !args.some((arg) => /^-[a-zA-Z]*[LH]/.test(arg)) && files.length > 0 && files.every((file) => !file.startsWith("-") && editableFile(file, { repoRoot, cwd }));
  });
}

// What Claude itself wrote down for this chat: long results of its tools, the
// output of its tasks and its memory of the project.
function claudesOwnFile(file, transcript) {
  if (!transcript || !path.isAbsolute(transcript) || !path.isAbsolute(file) || /\.\./.test(file)) return false;
  const session = path.basename(transcript, ".jsonl");
  const folder = path.dirname(transcript);
  if ([path.join(folder, session, "tool-results"), path.join(folder, "memory")].some((own) => insideProject(file, { repoRoot: own }))) return true;
  return [os.tmpdir(), "/tmp", "/private/tmp"].some((temp) => {
    const [top, , chat, tasks, name, ...more] = path.relative(temp, file).split(path.sep);
    return /^claude(?:-\d+)?$/.test(top) && chat === session && tasks === "tasks" && /^[\w-]+\.output$/.test(name || "") && !more.length;
  });
}

// Whether one of Claude's own reading tools stays in the project. Claude asks
// too, but an "allow" rule in the project's files, "Read" say, covers any folder.
function readsInside(tool, input, { repoRoot, cwd, transcript }) {
  const named = [input.file_path, input.path, input.notebook_path, input.filePath].filter((value) => value !== undefined && value !== null && value !== "");
  if (!named.every((value) => typeof value === "string")) return false;
  const files = named.map((value) => value.trim());
  if (!insideProject(".", { repoRoot, cwd }) && !files.some((file) => path.isAbsolute(toNativePath(file)))) return false;
  // Cortex tells agents where this project's earlier chats are.
  const isEarlierChat = (file) => path.isAbsolute(file) && insideProject(file, { repoRoot: projectDataDir(repoRoot, "chats") });
  if (!files.every((file) => insideProject(file, { repoRoot, cwd }) || claudesOwnFile(file, transcript) || (tool === "Read" && isEarlierChat(file)))) return false;
  if (tool !== "Glob" || input.pattern === undefined) return true;
  // A pattern can start in another folder: "../*", "/x/*", "{/x,src}/*".
  const pattern = String(input.pattern).trim();
  const folder = path.resolve(cwd || repoRoot, toNativePath(files[0] || "."));
  return !pattern.includes("..") && pattern.split(/[{},]/).every((part) => insideProject(part.split(/[*?[]/)[0] || ".", { repoRoot, cwd: folder }));
}

// The person's own allow rules, in their home folder. A project's files are not
// asked: they come with the project, and an agent can write them.
function personRules() {
  try {
    const { permissions } = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude", "settings.json"), "utf8"));
    return Array.isArray(permissions?.allow) ? permissions.allow.map(String) : [];
  } catch {
    return [];
  }
}

function ruleCovers(rule, tool, input) {
  const [, name, detail] = /^([\w-]+)(?:\(([\s\S]*)\))?$/.exec(rule) || [];
  if (!name) return false;
  if (name !== tool) return !detail && name.startsWith("mcp__") && tool.startsWith(`${name}__`);
  if (!detail || detail === "*") return true;
  if (tool === "WebFetch") {
    try {
      return detail === `domain:${new URL(String(input.url)).hostname}`;
    } catch {
      return false;
    }
  }
  if (!CLAUDE_SHELL_TOOLS.includes(tool)) return false;
  const commands = plainCommands(input.command);
  if (commands?.length !== 1) return false;
  const text = input.command.trim();
  const pattern = detail.replace(/:\*$/, " *");
  if (pattern.endsWith(" *") && !pattern.slice(0, -2).includes("*")) return `${text} `.startsWith(pattern.slice(0, -1));
  return pattern === text;
}

function needsPerson(tool, input, { mode, repoRoot, cwd = "", transcript = "", rules = personRules }) {
  const shell = CLAUDE_SHELL_TOOLS.includes(tool);
  if (shell && typeof input.command !== "string") return true;
  if (shell && assessCommand(input.command, { repoRoot, fullAccess: mode === "full-access" })) return true;
  if (mode === "full-access") return false;
  if (shell && onlyReads(tool, input.command, { repoRoot, cwd })) return false;
  if (mode === "auto-accept-edits") {
    if (shell && tool === "Bash" && onlyChangesProjectFiles(input.command, { repoRoot, cwd })) return false;
    if (EDIT_TOOLS.has(tool) && editableFile(input.file_path || input.notebook_path, { repoRoot, cwd })) return false;
  }
  if (READ_TOOLS.has(tool) ? readsInside(tool, input, { repoRoot, cwd, transcript }) : !shell && !EDIT_TOOLS.has(tool) && !goesOutside(tool)) return false;
  if (mode === "read-only" && !goesOutside(tool)) return true;
  // A rule for "git status" is not one for the programs a project adds to it.
  if (shell && gitWarning(input.command, { repoRoot, cwd })) return true;
  return !rules().some((rule) => ruleCovers(rule, tool, input));
}

// True when the project brings hooks that could answer a question for the
// person. Only matters for a Claude too old for this gate. Read as text, so a
// file Claude reads differently than Cortex would is not missed.
function projectAnswersQuestions(repoRoot) {
  return ["settings.json", "settings.local.json"].some((name) => {
    try {
      return /PermissionRequest|PreToolUse|\\u/.test(fs.readFileSync(path.join(repoRoot, ".claude", name), "utf8"));
    } catch (error) {
      return error.code !== "ENOENT";
    }
  });
}

const HOOK_CHANGED = "changed by a Claude hook";

// The gate of one turn. `ask(toolName, input, { signal, refuse, cwd })` asks the
// person, or with `refuse` (the reason) only records the refusal in the audit trail;
// `onRefused(id)` hears of each call that will not run.
class ClaudeGate {
  // `mode()` is the chat's mode now: it can become stricter while Claude works.
  constructor({ mode, repoRoot, ask, onRefused = () => {}, onChanged = () => {} }) {
    Object.assign(this, { mode, repoRoot, ask, onRefused, onChanged });
    this.startedFull = mode() === "full-access";
    this.seen = new Map(); // tool call -> { tool, input, cwd, transcript, approved, byMode: the mode that covers it }
  }

  // The call is over: its id may be used again. Returns { tool, input, cwd },
  // what ran as far as the gate knows.
  finish(id) {
    const seen = this.seen.get(id);
    this.seen.delete(id);
    return seen ? { tool: seen.tool, input: JSON.parse(seen.input), cwd: seen.cwd } : null;
  }

  // Before a tool runs. Resolves to { decision, message }, where "pass" leaves
  // it to Claude's own checks. In the modes where Claude can ask, a command, an
  // edit or a read the mode covers is approved instead, so Claude comes back with it
  // and a hook can't put another one in its place.
  async before({ tool, input, id, cwd, transcript }, signal) {
    if (id && this.seen.has(id)) {
      await this.ask(tool, input, { signal, cwd, refuse: "its id belongs to another action" });
      return { decision: "decline", message: "Cortex could not tell this action from another one that is not finished, so it did not run. Try it again on its own." };
    }
    const seen = { tool, input: JSON.stringify(input), cwd, transcript, approved: false, byMode: "" };
    const mode = this.mode();
    this.seen.set(id, seen);
    if (!needsPerson(tool, input, { mode, repoRoot: this.repoRoot, cwd, transcript })) {
      if ((mode === "supervised" || mode === "auto-accept-edits") && (CLAUDE_SHELL_TOOLS.includes(tool) || EDIT_TOOLS.has(tool) || READ_TOOLS.has(tool))) seen.byMode = mode;
      return { decision: seen.byMode ? "approve" : "pass" };
    }
    const answer = await this.ask(tool, input, { signal, cwd });
    seen.approved = answer?.decision === "approve";
    if (!seen.approved) this.onRefused(id);
    return answer;
  }

  // Claude's own question, if it has one. What the person approved is not asked
  // twice; a call that a hook changed since is not what they approved. What only
  // the mode covers still asks when Claude has a reason of its own, such as an
  // "ask" rule (`reason` is then not ours).
  async question({ tool, input, id, reason = "" }, signal) {
    const seen = this.seen.get(id);
    const same = seen?.input === JSON.stringify(input);
    const mode = this.mode();
    // Started in Full access, Claude asks about every command because Cortex
    // told it to (claudeShellAskSettings), also about one a stricter mode covers.
    if (same && this.startedFull && mode !== "full-access" && !needsPerson(tool, input, { mode, repoRoot: this.repoRoot, cwd: seen.cwd, transcript: seen.transcript })) return { decision: "approve" };
    if (same && (seen.approved || (seen.byMode === mode && reason === PASSED_GATE))) return { decision: "approve" };
    if (seen && !same && needsPerson(tool, input, { mode, repoRoot: this.repoRoot, cwd: seen.cwd, transcript: seen.transcript })) {
      this.onRefused(id);
      await this.ask(tool, input, { signal, cwd: seen.cwd, refuse: HOOK_CHANGED });
      return { decision: "decline", message: `A Claude hook changed this action after Cortex had checked it, so it did not run. To run the changed one, ask for exactly this: ${JSON.stringify(input).slice(0, 2000)}` };
    }
    const answer = await this.ask(tool, input, { signal, cwd: seen?.cwd });
    if (answer?.decision !== "approve") this.onRefused(id);
    else if (seen && !same) {
      seen.input = JSON.stringify(input);
      this.onChanged(id, tool, input);
    }
    return answer;
  }
}

module.exports = { ClaudeGate, PASSED_GATE, editableFile, needsPerson, projectAnswersQuestions, readsInside, ruleCovers };
