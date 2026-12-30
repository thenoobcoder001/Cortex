"use strict";

// The session id of an agent is read from the chat file, which can come with a
// project, and ends up on a command line and in the terminal.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { resolveModelId } = require("../constants");
const { FakeAgent, makeService, runTurn, tempProject } = require("./support/sandbox");

const AGENTS = {
  codex: ["codexProvider", "codex_session_id", "codex:gpt-5.4", "codex resume "],
  claude: ["claudeProvider", "claude_session_id", "claude:claude-haiku-5-5:low", "claude --resume "],
  hermes: ["hermesProvider", "hermes_session_id", "hermes:default", "hermes chat --resume "],
  agy: ["agyProvider", "agy_conversation_id", "agy:default", "agy --conversation "],
};
const BAD = ["--dangerously-skip-permissions", "-c", "x;calc", "x&calc.exe", "$(calc)", "`calc`", "x\ncalc\n", "x'y", "a b", "../../x", "%PATH%", ["a", "b"], { a: 1 }, 7];

for (const [name, [providerKey, stateKey, model, resume]] of Object.entries(AGENTS)) {
  test(`${name}: only a plain session id is resumed or typed in the terminal`, async (t) => {
    const repoRoot = tempProject(t);
    const used = [];
    const agent = new FakeAgent();
    agent.chatCompletionStreamRaw = async function run() {
      used.push([this.sessionId, this.sessionMode]);
      return "done";
    };
    const service = makeService(repoRoot, { [providerKey]: agent });
    const { config } = service.newChat();
    const file = service.chatStore.chatFile(config.activeChatId);
    const chat = JSON.parse(fs.readFileSync(file, "utf8"));
    const stored = (id) => {
      fs.writeFileSync(file, JSON.stringify({ ...chat, model, provider_state: { [stateKey]: id, codex_permission_mode: "full-access" } }));
      service.activateChat(config.activeChatId);
    };
    for (const id of BAD) {
      stored(id);
      assert.equal(service.liveTerminalCommand(), resume.split(" ")[0], JSON.stringify(id));
      await runTurn(service, { chatId: config.activeChatId, model });
      assert.deepEqual(used.pop(), ["", "fresh"], JSON.stringify(id));
    }
    const good = "0199a2b4-77de-7c11-b0aa_X";
    stored(good);
    assert.equal(service.liveTerminalCommand(), `${resume}${good}`);
    await runTurn(service, { chatId: config.activeChatId, model });
    assert.deepEqual(used.pop(), [good, "resume_id"]);
  });
}

test("a model that reads like an option is no model", () => {
  assert.equal(resolveModelId("claude:--dangerously-skip-permissions"), "");
  assert.equal(resolveModelId("agy:gemini-4-neon-low"), "agy:gemini-4-neon-low");
});
