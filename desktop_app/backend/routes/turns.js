"use strict";

const { RevertConflictError } = require("../turnChanges");

// Per-turn diffs and revert. Diffs load here on demand, never via /api/status.
async function handle(ctx) {
  const { method, pathname, url, body, reply, service, assertRepoRoot, isLocal } = ctx;

  if (method === "GET" && pathname === "/api/turns/diff") {
    const repoRoot = url.searchParams.get("repoRoot") || null;
    assertRepoRoot(repoRoot, service);
    reply(200, service.getTurnDiff({
      chatId: url.searchParams.get("chatId") || "",
      turnId: url.searchParams.get("turnId") || "",
      repoRoot,
    }));
    return true;
  }

  // Both take `path`, `paths` or neither; see revertTurn. Undo works as long as
  // the chat exists, also after a restart.
  if (method === "POST" && (pathname === "/api/turns/revert" || pathname === "/api/turns/undo-revert")) {
    assertRepoRoot(body.repoRoot || null, service);
    const request = {
      chatId: body.chatId || "",
      turnId: body.turnId || "",
      repoRoot: body.repoRoot || null,
      path: body.path || null,
      paths: body.paths || null,
    };
    try {
      reply(200, pathname.endsWith("undo-revert") ? service.undoRevertTurn(request, { lite: !isLocal }) : service.revertTurn(request, { lite: !isLocal }));
    } catch (error) {
      if (!(error instanceof RevertConflictError)) throw error;
      // A refusal is an expected answer, not a server fault: phones get the
      // reason too (generic 400s hide the message from remote callers).
      reply(409, { detail: error.message, conflicts: error.conflicts });
    }
    return true;
  }

  return false;
}

module.exports = { handle };
