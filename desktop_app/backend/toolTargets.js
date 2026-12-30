"use strict";

// What a tool call touched, for the audit trail: files an agent wrote or
// deleted, files it read outside the project, MCP tools and the web. Commands
// are logged by their text (sessionSend.js).
//
// Each target is { action, path, oldPath, newPath, detail }, with only the
// tool's name and the file or address. What was written, searched for or sent
// to an MCP tool stays out: it can hold secrets.

const path = require("node:path");
const { AGY_EDIT_TOOLS, agyToolPaths } = require("./approvalBridge");
const { readsInside } = require("./claudeGate");
const { insideProject } = require("./readCommands");
const { toNativePath } = require("./riskyCommands");

// As the scan of the project names files: "src/a.js", or the full path outside.
function auditPath(file, repoRoot, cwd = "") {
  const text = String(file || "").trim();
  if (!text || !repoRoot) return text;
  const root = path.resolve(repoRoot);
  const full = path.resolve(cwd || root, toNativePath(text));
  const relative = path.relative(root, full);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return full;
  return relative.replaceAll("\\", "/");
}

// An address without a name, password, query or fragment.
function address(url) {
  if (typeof url !== "string" || !url.trim()) return "";
  try {
    const { protocol, host, pathname, search } = new URL(url);
    return `${protocol}//${host}${host ? pathname : ""}${search ? "?..." : ""}`;
  } catch {
    return url.trim().split(/[?#]/)[0].slice(0, 500);
  }
}

const renamed = (from, to, detail) => ({ action: "rename", oldPath: from, newPath: to, detail });

// `result` is what Claude says about the finished call. It names the file or
// page really used, also when a hook of the project changed it.
function claudeTargets(tool, input, { repoRoot = "", cwd = "", result = null } = {}) {
  const name = String(tool || "");
  const args = input && typeof input === "object" ? input : {};
  const said = result && typeof result === "object" ? result : {};
  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(name)) {
    const file = said.filePath || said.notebook_path || args.file_path || args.notebook_path;
    return [{ action: name !== "Write" ? "edit" : said.type === "create" ? "create" : "write", path: auditPath(file, repoRoot, cwd), detail: name }];
  }
  if (["Read", "Grep", "Glob", "LS", "NotebookRead"].includes(name)) {
    const used = said.file?.filePath ? { file_path: said.file.filePath } : args;
    if (!repoRoot || readsInside(name, used, { repoRoot, cwd })) return [];
    const folder = String(used.file_path || used.notebook_path || used.path || "");
    // Only a pattern that names another folder says where it looked.
    const place = name === "Glob" && !insideProject(String(used.pattern || "."), { repoRoot, cwd: folder || cwd }) ? path.join(folder, String(used.pattern)) : folder;
    return [{ action: "read", path: auditPath(place || cwd, repoRoot, cwd), detail: name }];
  }
  if (name === "WebFetch") return [{ action: "web", path: address(said.url || args.url), detail: name }];
  if (name === "WebSearch") return [{ action: "web", detail: name }];
  if (name.startsWith("mcp__")) {
    const [, server, ...rest] = name.split("__");
    return [{ action: "mcp_tool", detail: `${server} · ${rest.join("__")}` }];
  }
  if (/McpResource/.test(name)) return [{ action: "mcp_tool", detail: [args.server, name].filter(Boolean).join(" · ") }];
  return [];
}

function codexTargets(item, { repoRoot = "" } = {}) {
  if (item?.type === "fileChange") {
    return (Array.isArray(item.changes) ? item.changes : []).map((change) => {
      const file = auditPath(change?.path, repoRoot);
      if (change?.kind?.move_path) return renamed(file, auditPath(change.kind.move_path, repoRoot), "apply_patch");
      return { action: { add: "create", delete: "delete" }[change?.kind?.type] || "edit", path: file, detail: "apply_patch" };
    });
  }
  if (item?.type === "mcpToolCall") return [{ action: "mcp_tool", detail: `${item.server || "MCP"} · ${item.tool || "tool"}` }];
  if (item?.type === "webSearch") return [{ action: "web", path: address(item.action?.url), detail: item.action?.url ? "Web page" : "Web search" }];
  if (item?.type === "imageView" && !insideProject(item.path, { repoRoot })) return [{ action: "read", path: auditPath(item.path, repoRoot), detail: "Image" }];
  return [];
}

const AGY_READ_TOOLS = new Set(["read_file", "view_file", "view_file_outline", "view_code_item", "list_dir", "list_directory", "find", "find_by_name", "grep_search", "code_search", "read_notebook"]);

function agyTargets(tool, params, { repoRoot = "" } = {}) {
  const name = String(tool || "");
  const args = params && typeof params === "object" ? params : {};
  const files = agyToolPaths(args, repoRoot).map((file) => auditPath(file, repoRoot));
  if (AGY_EDIT_TOOLS.has(name) || name === "create_file") {
    if (args.SourcePath && args.DestinationPath) return [renamed(auditPath(args.SourcePath, repoRoot), auditPath(args.DestinationPath, repoRoot), name)];
    const action = name.startsWith("delete") ? "delete" : name.startsWith("write") ? "write" : name === "create_file" ? "create" : "edit";
    return (files.length ? files : [""]).map((file) => ({ action, path: file, detail: name }));
  }
  if (AGY_READ_TOOLS.has(name)) return files.filter((file) => !insideProject(file, { repoRoot })).map((file) => ({ action: "read", path: file, detail: name }));
  if (/browser|_url|web/.test(name)) return [{ action: "web", path: address(args.Url || args.url), detail: name }];
  if (/mcp|_resource/.test(name)) return [{ action: "mcp_tool", detail: [args.ServerName, args.ToolName, name].filter((part) => typeof part === "string" && part).join(" · ") }];
  return [];
}

module.exports = { address, agyTargets, auditPath, claudeTargets, codexTargets };
