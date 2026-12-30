"use strict";

const { phoneModel, phoneModelTaken } = require("../phoneAccess");
const { requesterLabel } = require("./approvals");

async function handle(ctx) {
  const { method, pathname, body, reply, response, origin, isLocal, service, assertRepoRoot, phonePick = {}, forCaller = (event) => event } = ctx;

  if (method === "POST" && pathname === "/api/chat/send") {
    assertRepoRoot(body.repoRoot || null, service);
    if (body.chatId) phoneModelTaken(service, ctx.phone);
    reply(200, await service.sendMessage(body.message, {
      chatId:        body.chatId        || null,
      repoRoot:      body.repoRoot      || null,
      model:         body.model         || phoneModel(phonePick, body.chatId) || null,
      promptPreset:  body.promptPreset  || phonePick.promptPreset || null,
      toolSafetyMode: body.toolSafetyMode || null,
      permissionMode: body.permissionMode || null,
      by:            requesterLabel(ctx),
    }));
    return true;
  }

  // The user is about to write: get the agent ready.
  if (method === "POST" && pathname === "/api/chat/warm") {
    assertRepoRoot(body.repoRoot || null, service);
    reply(200, { ready: await service.warmAgent({ chatId: body.chatId || null, repoRoot: body.repoRoot || null, model: body.model || phoneModel(phonePick, body.chatId) || null, permissionMode: body.permissionMode || null, superviseTurn: body.superviseTurn === true }) });
    return true;
  }

  // Adds to what the agent in this chat is already working on.
  if (method === "POST" && pathname === "/api/chat/add") {
    reply(200, {
      added: await service.addToRunningTurn(body.message, {
        chatId:        body.chatId || null,
        superviseTurn: body.superviseTurn === true,
        inputMethod:   isLocal && body.inputMethod === "voice" ? "voice" : "",
      }),
    });
    return true;
  }

  if (method === "POST" && pathname === "/api/chat/send-stream") {
    assertRepoRoot(body.repoRoot || null, service);
    const streamHeaders = {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    };
    if (origin) streamHeaders["Access-Control-Allow-Origin"] = origin;
    response.writeHead(200, streamHeaders);
    if (body.chatId) phoneModelTaken(service, ctx.phone);
    try {
      for await (const event of service.sendMessageEvents(body.message, {
        chatId:        body.chatId        || null,
        repoRoot:      body.repoRoot      || null,
        model:         body.model         || phoneModel(phonePick, body.chatId) || null,
        promptPreset:  body.promptPreset  || phonePick.promptPreset || null,
        toolSafetyMode: body.toolSafetyMode || null,
        permissionMode: body.permissionMode || null,
        superviseTurn: body.superviseTurn === true,
        inputMethod:   isLocal && body.inputMethod === "voice" ? "voice" : "",
        by:            requesterLabel(ctx),
      })) {
        response.write(`${JSON.stringify(forCaller(event))}\n`);
      }
    } catch (error) {
      response.write(`${JSON.stringify({ type: "error", message: String(error?.message || error) })}\n`);
    }
    response.end();
    return true;
  }

  return false;
}

module.exports = { handle };
