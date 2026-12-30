// Stands in for the claude CLI: node fake-claude.js <script.json> [claude's own arguments]
// The script is a list of steps: { emit }, { wait: ms }, { input: n } (until n messages came), { exit: code }.
// With --resume, `resumed` runs instead of `fresh` when the script has it.
const fs = require("node:fs");
const readline = require("node:readline");
const [, , file, ...args] = process.argv;
const script = JSON.parse(fs.readFileSync(file, "utf8"));
const inputs = [];
const print = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const state = (now) => print({ type: "system", subtype: "session_state_changed", state: now });
let ended = false;
let wake = () => {};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.request?.subtype === "initialize") print({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { claude_code_version: "2.1.341", hooks_applied: true, hook_on_failure_supported: true } } });
  if (message.type !== "user") return;
  inputs.push(message);
  print({ ...message, isReplay: true });
  wake();
}).on("close", () => { ended = true; wake(); });
const until = async (test) => { while (!test()) await new Promise((resolve) => { wake = resolve; }); };
(async () => {
  await until(() => inputs.length);
  state("running");
  for (const step of (args.includes("--resume") && script.resumed) || script.fresh) {
    if (step.emit) print(step.emit);
    if (step.wait) await new Promise((resolve) => setTimeout(resolve, step.wait));
    if (step.input) await until(() => inputs.length >= step.input);
    if (step.exit !== undefined) process.exit(step.exit);
  }
  state("idle");
  await until(() => ended);
  process.exit(0);
})();
