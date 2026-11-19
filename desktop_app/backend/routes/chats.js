"use strict";

const { requesterLabel } = require("./approvals");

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
    reply(200, service.newChat(body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/activate") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, service.activateChat(body.chatId, body.repoRoot || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/delete") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, service.deleteChat(body.chatId, body.repoRoot || null, { lite }));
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

  if (method === "POST" && pathname === "/api/chats/interrupt") {
    reply(200, service.interruptChat(body.chatId || null, { lite }));
    return true;
  }

  if (method === "POST" && pathname === "/api/chats/preferences") {
    assertRepoRoot(body.repoRoot || null, service);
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
