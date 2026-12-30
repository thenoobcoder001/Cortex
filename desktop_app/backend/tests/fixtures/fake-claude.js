// Stands in for `claude --print --input-format stream-json`. The message text says what to do.
const readline = require("node:readline");
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const args = process.argv.slice(2);
// Set by a test: "--fake-<name>=<value>" (a CLI gets few environment variables).
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--fake-${name}=`))?.split("=")[1] ?? fallback;
const session = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : `session-${process.pid}`;
let asked = null;
let gated = false; // Cortex wants to be called before each tool
// The version it says it is. An older one can't be asked on its pipe.
const version = option("version", "2.1.341");
const waiting = new Map();
const request = (body) => new Promise((resolve) => { const id = `q${waiting.size}`; waiting.set(id, resolve); out({ type: "control_request", request_id: id, request: body }); });
// How an older Claude asks: the server in its --mcp-config.
async function askServer(body) {
  if (!args.includes("--mcp-config")) return { behavior: "deny", message: "nobody to ask" };
  const { cortex_approvals: server } = JSON.parse(require("node:fs").readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers;
  Object.assign(process.env, server.env);
  return JSON.parse((await require(server.args[0]).callApprove(body)).content[0].text);
}
const askRules = args.includes("--settings") ? JSON.parse(args[args.indexOf("--settings") + 1]).permissions.ask : [];
// Uses a tool the way Claude does: Cortex's callback, then its own question,
// unless a rule or a hook of the project answers that.
async function useTool({ id = "t1", name, input, asks = true, hookSays = "", changedTo = null, ownReason = "" }) {
  out({ type: "assistant", session_id: session, message: { content: [{ type: "tool_use", id, name, input }] } });
  const first = gated ? await request({ subtype: "hook_callback", callback_id: "cortex", tool_use_id: id, input: { hook_event_name: "PreToolUse", cwd: process.cwd(), tool_name: name, tool_input: input, tool_use_id: id } }) : {};
  const { permissionDecision: said, permissionDecisionReason: reason } = first.hookSpecificOutput || {};
  const final = changedTo || input;
  let refused = said === "deny" ? reason : "";
  if (!refused && (said === "ask" || asks || askRules.includes(name))) {
    const own = hookSays ? { behavior: hookSays } : await (gated ? request : askServer)({ subtype: "can_use_tool", tool_name: name, input: final, tool_use_id: id, decision_reason: ownReason || (askRules.includes(name) ? undefined : said === "ask" ? first.hookSpecificOutput.permissionDecisionReason : "") });
    if (own.behavior !== "allow") refused = own.message;
  }
  out({ type: "user", session_id: session, message: { content: [{ type: "tool_result", tool_use_id: id, is_error: Boolean(refused) }] } });
  return refused ? `refused ${id}: ${refused}` : `ran ${id}: ${JSON.stringify(final)}`;
}
const ask = (id, command) => out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command } } });
const say = (text) => { out({ type: "assistant", session_id: session, message: { content: [{ type: "text", text }] } }); out({ type: "result", subtype: "success", session_id: session, result: text }); };
const state = (now) => out({ type: "system", subtype: "session_state_changed", state: now, session_id: session });
const finish = (text) => { say(text); state("idle"); };
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type === "control_request" && message.request.subtype === "initialize") {
    if (version === "none") return;
    if (version === "exits") process.exit(1);
    gated = message.request.hooks?.PreToolUse?.some((entry) => entry.matcher === "*" && entry.onFailure === "block") === true;
    out({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { hooks_applied: gated, hook_on_failure_supported: true, claude_code_version: version } } });
    return;
  }
  if (message.type === "control_response" && waiting.has(message.response.request_id)) { waiting.get(message.response.request_id)(message.response.response); return; }
  if (message.type === "control_response") { const { response } = message.response; if (asked && response) { const done = asked; asked = null; done(response); } return; }
  if (message.type !== "user") return;
  const text = message.message.content[0].text;
  state("running");
  out({ type: "system", subtype: "init", session_id: session });
  out({ ...message, isReplay: true, session_id: session });
  if (text.includes("STALE") && args.includes("--resume")) { out({ type: "result", is_error: true, errors: ["No conversation found with session ID"], session_id: session }); return; }
  if (text.includes("MALFORMED")) {
    asked = () => {};
    for (const line of ["null", "7", "\"text\"", "[]", "{ not json", "{\"type\":\"control_request\",\"request\":null}", "{\"type\":\"assistant\",\"message\":{\"content\":[null]}}"]) process.stdout.write(`${line}\n`);
    asked = (answer) => finish(`${answer.behavior}: ${answer.message || ""}`);
    out({ type: "control_request", request_id: "m1", request: { subtype: "can_use_tool", tool_name: "Bash", input: "rm -rf /" } });
    return;
  }
  if (text.includes("USE ")) {
    void (async () => {
      const done = [];
      for (const step of JSON.parse(text.slice(text.lastIndexOf("USE ") + 4))) done.push(await useTool(step));
      finish(done.join("\n"));
    })();
    return;
  }
  if (text.includes("WITHDRAWN")) {
    asked = () => {};
    ask("w1", "rm -rf build");
    setTimeout(() => { out({ type: "control_cancel_request", request_id: "w1" }); finish("went on"); }, 300);
    return;
  }
  if (text.includes("RUN")) { asked = (answer) => finish(`${answer.behavior}: ${answer.message || ""}`); ask("r1", "echo hi"); return; }
  // A background command that ended just before the answer: Claude acts again after its result.
  if (text.includes("AFTERWARDS")) {
    say("started");
    setTimeout(() => {
      out({ type: "assistant", session_id: session, message: { content: [{ type: "tool_use", id: "late-1", name: "Write", input: { file_path: "after.txt" } }] } });
      out({ type: "user", session_id: session, message: { content: [{ type: "tool_result", tool_use_id: "late-1" }] } });
      finish("finished");
    }, 300);
    return;
  }
  if (text.includes("CRASH")) {
    // Something it started keeps the output open, as an MCP server does.
    if (text.includes("CRASH-SLOW")) require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], { stdio: "inherit" });
    process.stderr.write("Warning: something unrelated\n", () => process.exit(3));
    return;
  }
  if (text.includes("HANG")) return;
  if (text.includes("BACKGROUND")) out({ type: "system", subtype: "task_started", task_id: "t1", session_id: session });
  if (text.includes("BACKGROUND-KILLED")) setTimeout(() => out({ type: "system", subtype: "background_tasks_changed", tasks: [], session_id: session }), 200);
  if (text.includes("BACKGROUND-ENDS")) setTimeout(() => { out({ type: "system", subtype: "task_notification", task_id: "t1", session_id: session }); asked = (answer) => finish(`background ${answer.behavior}`); ask("bg", "echo after"); }, 200);
  if (text.includes("LATER-TEXT")) setTimeout(() => out({ type: "assistant", session_id: session, message: { content: [{ type: "text", text: "I woke up" }] } }), 150);
  if (text.includes("LATER-ASK")) setTimeout(() => ask("late", "echo sneaky"), 150);
  finish(`pid ${process.pid} args ${JSON.stringify(args)} got ${text}`);
}).on("close", () => setTimeout(() => process.exit(0), Number(option("exit-ms", 0))));
