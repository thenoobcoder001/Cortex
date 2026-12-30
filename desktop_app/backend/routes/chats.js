"use strict";

const { phoneModelTaken } = require("../phoneAccess");
const { requesterLabel } = require("./approvals");
const { searchChats } = require("../chatSearch");

let latestSearch = 0;

async function handle(ctx) {
  const { method, pathname, url, body, reply, service, assertRepoRoot, isLocal } = ctx;
  const lite = !isLocal;

  if (method === "GET" && pathname === "/api/chats") {
    // `limit` returns only the most recently used chats (the list is newest
    // first), so a phone on a slow link need not fetch a long history.
    // `total` says how many there are in all.
    const all = service.listChats(url.searchParams.get("repoRoot"));
    const limit = Math.floor(Number(url.searchParams.get("limit")));
    const chats = Number.isFinite(limit) && limit > 0 ? all.slice(0, limit) : all;
    reply(200, { chats, total: all.length });
    return true;
  }

  // Chats by what was said in them, in the given projects. Desktop only: it
  // looks through every project at once.
  if (method === "POST" && pathname === "/api/chats/search") {
    if (!isLocal) {
      reply(403, { detail: "Only the desktop app can search every project." });
      return true;
    }
    const mine = (latestSearch += 1);
    const repoRoots = (Array.isArray(body.repoRoots) ? body.repoRoots : []).map(String);
    // A newer search makes this one pointless, so it stops early.
    reply(200, { chats: await searchChats(body.query, repoRoots, { isCurrent: () => mine === latestSearch }) });
    return true;
  }

  if (method === "GET" && pathname === "/api/chats/messages") {
    reply(200, service.getChatMessages(
      url.searchParams.get("chatId") || "",
      url.searchParams.get("repoRoot"),
      {
        before: url.searchParams.get("before"),
        limit:  url.searchParams.get("limit"),
      },
    ));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/new") {
    assertRepoRoot(body.repoRoot || null, service);
    phoneModelTaken(service, ctx.phone);
    reply(200, service.newChat(body.repoRoot || null, { lite, model: ctx.phonePick?.model || "" }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/activate") {
    assertRepoRoot(body.repoRoot || null, service);
    phoneModelTaken(service, ctx.phone);
    reply(200, service.activateChat(body.chatId, body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/delete") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, service.deleteChat(body.chatId, body.repoRoot || null, { lite, keep: body.undo === true, by: requesterLabel(ctx) }));
    return true;
  }

  // Undo for a delete made with `undo: true`, while it is still in the trash.
  if (method === "POST" && pathname === "/api/chats/restore") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, service.restoreChat(body.chatId, body.repoRoot || null, { lite, by: requesterLabel(ctx) }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/save-again") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, service.saveChatAgain(body.chatId, body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/rename") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, service.renameChat(body.chatId, body.title, body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/settle") {
    assertRepoRoot(body.repoRoot || null, service);
    if (typeof body.settled !== "boolean") {
      throw new Error("settled must be true or false.");
    }
    reply(200, service.settleChat(body.chatId, body.settled, body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/pin") {
    assertRepoRoot(body.repoRoot || null, service);
    if (typeof body.pinned !== "boolean") {
      throw new Error("pinned must be true or false.");
    }
    reply(200, service.pinChat(body.chatId, body.pinned, body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/interrupt") {
    reply(200, service.interruptChat(body.chatId || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/preferences") {
    assertRepoRoot(body.repoRoot || null, service);
    if (!isLocal && !body.chatId) {
      reply(403, { detail: "Only the desktop app can change the mode for new chats." });
      return true;
    }
    reply(200, service.updateChatPreferences({
      toolSafetyMode: body.toolSafetyMode || null,
      permissionMode: body.permissionMode || null,
      chatId:         body.chatId  || null,
      repoRoot:       body.repoRoot || null,
      by:             requesterLabel(ctx),
    }, { lite }));
    return true;
  }

  return false;
}

module.exports = { handle };
