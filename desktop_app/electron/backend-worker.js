"use strict";

// Runs as a child_process.fork() of the main process so the Node HTTP backend has its own
// event loop, completely separate from the Electron main-process message pump.
// This prevents the "Not Responding" label that appeared when sync I/O or
// active streaming starved the Win32 message pump in the main process.

// Keeps the compiled code of the files below, so the next start skips that.
try { require("node:module").enableCompileCache(require("node:path").join(require("../backend/platform").getAppDataDir(), "compile-cache")); } catch { /* an older Node */ }
const { startBackendServer, relayConnect, relayDisconnect, relayStatus, relayProbe } = require("../backend/server");
const { setLeftRunningHandler } = require("../backend/agentJob");

let _handle = null;

// The app may be gone already; that is handled at "disconnect".
function tell(message) {
  process.send(message, () => {});
}

function reply(id, result) {
  tell({ id, ok: true, result });
}

function replyError(id, message) {
  tell({ id, ok: false, error: String(message) });
}

// For a notice only, so it must never break the turn or approval it is about.
function titleOf(service, chatId, repoRoot) {
  try {
    return service.listChats(repoRoot || null).find((chat) => chat.chatId === chatId)?.title || "";
  } catch {
    return "";
  }
}

let _stopping = null;
function shutdown() {
  _stopping ||= (async () => {
    if (!_handle) return;
    const { service, terminalService } = _handle;
    terminalService.closeAll();
    await service.stopAll().catch(() => {});
    await service.claudeProvider?.live?.closeAll();
    await _handle.close().catch(() => {});
  })();
  return _stopping;
}

// The app itself is gone (crashed or ended in Task Manager): don't stay behind.
process.on("disconnect", () => {
  setTimeout(() => process.exit(0), 9000);
  void shutdown().finally(() => process.exit(0));
});

async function startServer(host, preferredPort) {
  if (_handle) {
    await _handle.close().catch(() => {});
    _handle = null;
  }
  // Try the preferred port first; fall back to OS-assigned if taken.
  try {
    _handle = await startBackendServer({ host, port: preferredPort });
  } catch {
    _handle = await startBackendServer({ host, port: 0 });
  }
  const { service } = _handle;
  const tellActivity = () => tell({ event: "activity", running: service.requestRegistry.ids().length });
  service.requestRegistry.onChange = tellActivity;
  setLeftRunningHandler(() => tell({ event: "left-running" }));
  service.onTurnEnd = ({ chatId, repoRoot, ok }) => tell({ event: "turn-end", chatId, repoRoot, ok, title: titleOf(service, chatId, repoRoot) });
  service.approvalRegistry.onWaiting = ({ id, chatId, repoRoot }) => tell({ event: "approval", approvalId: id, chatId, repoRoot, title: titleOf(service, chatId, repoRoot) });
  service.approvalRegistry.onSettled = ({ id }) => tell({ event: "approval-settled", approvalId: id });
  tellActivity();
  return _handle.url;
}

process.on("message", async (event) => {
  const { id, type, payload = {} } = event;
  try {
    switch (type) {
      case "start": {
        const url = await startServer(payload.host || "127.0.0.1", payload.port || 8765);
        reply(id, { url });
        break;
      }
      case "restart": {
        // A new backend knows nothing of the chats running in this one: Stop
        // and approvals would no longer reach their agents.
        if (_handle?.service.requestRegistry.ids().length) {
          throw new Error("A chat is still running. Change remote access when it has finished.");
        }
        const url = await startServer(payload.host || "127.0.0.1", payload.port || 8765);
        reply(id, { url });
        break;
      }
      case "shutdown": {
        await shutdown();
        reply(id, { ok: true });
        break;
      }
      case "relay:connect": {
        const result = await relayConnect(payload);
        reply(id, result);
        break;
      }
      case "relay:disconnect": {
        relayDisconnect();
        reply(id, { ok: true });
        break;
      }
      case "relay:status": {
        reply(id, relayStatus());
        break;
      }
      case "relay:probe": {
        const result = await relayProbe();
        reply(id, result);
        break;
      }
      default:
        replyError(id, `Unknown message type: ${type}`);
    }
  } catch (err) {
    replyError(id, err?.message || String(err));
  }
});
