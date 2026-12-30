"use strict";

// The rules for permission modes, together: a stricter mode picked while the
// agent works counts at once and a looser one from the next message; the pick
// is still there when the turn ends; opening a chat never changes the default,
// picking on the desktop does and on a phone doesn't; a chat from elsewhere
// opens in Supervised, and so do new chats in a project a phone added.

const test = require("node:test");
const assert = require("node:assert/strict");
const { ProjectChatStore } = require("../chatStore");
const { addFromPhone } = require("../phoneFolders");
const { makeService, runTurn, tempProject } = require("./support/sandbox");

const [READ, ASK, EDITS, FULL] = ["read-only", "supervised", "auto-accept-edits", "full-access"];
const desktop = (mode) => ({ mode, by: "desktop" });
const phone = (mode) => ({ mode, by: "relay:phone-1" });

// where: the chat is the person's `own`, came with a project (`foreign`), or is
// new in a project a phone added. `picks` are made while the agent works.
// Expected: the mode at the start, what applies after the picks, the chat's
// mode after the turn and after opening it again, the default, a new chat here.
const ROWS = [
  // where     default file   picks                          started applies chat   default new
  ["own",      FULL,   ASK,   [],                            ASK,    ASK,    ASK,   FULL,   FULL],
  ["own",      ASK,    FULL,  [],                            FULL,   FULL,   FULL,  ASK,    ASK],
  ["own",      FULL,   FULL,  [desktop(ASK)],                FULL,   ASK,    ASK,   ASK,    ASK],
  ["own",      FULL,   FULL,  [phone(ASK)],                  FULL,   ASK,    ASK,   FULL,   FULL],
  ["own",      ASK,    ASK,   [desktop(FULL)],               ASK,    ASK,    FULL,  FULL,   FULL],
  ["own",      ASK,    ASK,   [phone(FULL)],                 ASK,    ASK,    FULL,  ASK,    ASK],
  ["own",      ASK,    EDITS, [desktop(READ), desktop(FULL)], EDITS, READ,   FULL,  FULL,   FULL],
  ["own",      EDITS,  FULL,  [desktop(READ), phone(ASK)],   FULL,   READ,   ASK,   READ,   READ],
  ["foreign",  FULL,   FULL,  [],                            ASK,    ASK,    ASK,   FULL,   FULL],
  ["foreign",  FULL,   READ,  [],                            READ,   READ,   READ,  FULL,   FULL],
  ["foreign",  ASK,    FULL,  [desktop(FULL)],               ASK,    ASK,    FULL,  FULL,   FULL],
  ["foreign",  EDITS,  EDITS, [phone(READ)],                 ASK,    READ,   READ,  EDITS,  EDITS],
  ["by phone", FULL,   null,  [],                            ASK,    ASK,    ASK,   FULL,   ASK],
  ["by phone", READ,   null,  [],                            READ,   READ,   READ,  READ,   READ],
  ["by phone", FULL,   null,  [phone(FULL)],                 ASK,    ASK,    FULL,  FULL,   ASK],
  ["by phone", ASK,    null,  [desktop(FULL)],               ASK,    ASK,    FULL,  FULL,   FULL],
  ["by phone", FULL,   null,  [desktop(READ)],               ASK,    READ,   READ,  READ,   READ],
];

for (const [where, standard, inFile, picks, started, applies, after, standardAfter, fresh] of ROWS) {
  const said = picks.map(({ mode, by }) => `${mode} on the ${by === "desktop" ? "desktop" : "phone"}`).join(", then ") || "nothing";
  test(`mode: ${where} chat, ${inFile || "new"}, default ${standard}, picked meanwhile: ${said}`, async (t) => {
    let repoRoot = tempProject(t);
    const seen = [];
    let chatId = "";
    const work = async ({ permissionMode }) => {
      seen.push(permissionMode);
      for (const { mode, by } of picks) service.updateChatPreferences({ chatId, permissionMode: mode, by });
      seen.push(service.requestRegistry.get(chatId).applies);
      return "done";
    };
    const service = makeService(repoRoot, { work });
    service.defaultPermissionMode = standard;
    if (where === "by phone") {
      repoRoot = tempProject(t);
      addFromPhone(service, repoRoot, "relay:phone-1");
      chatId = service.newChat().config.activeChatId;
    } else {
      chatId = "20260101000000.1-a1b2c3";
      const store = new ProjectChatStore(repoRoot);
      if (where === "own") store.saveChat(chatId, [], { model: "codex:gpt-5.4", permissionMode: inFile });
      else store.ensureDir() || store._writeChat(chatId, { chat_id: chatId, model: "codex:gpt-5.4", messages: [], permission_mode: inFile });
      assert.equal(service.activateChat(chatId).config.permissionMode, started);
      assert.equal(service.defaultPermissionMode, standard, "opening changes no default");
    }
    const events = await runTurn(service, { chatId, permissionMode: null });
    assert.equal(events.at(-1).type, "completed", events.at(-1).message);
    assert.deepEqual(seen, [started, applies]);
    assert.equal(service.snapshot().config.permissionMode, after);
    assert.equal(service.activateChat(chatId).config.permissionMode, after);
    assert.equal(service.config.permissionMode, standardAfter);
    assert.equal(service.newChat().config.permissionMode, fresh);
  });
}
