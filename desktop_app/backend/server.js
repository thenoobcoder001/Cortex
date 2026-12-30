"use strict";

const http = require("node:http");
const net  = require("node:net");
const fs   = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");

const { DesktopSessionService } = require("./sessionService");
const { TerminalService }       = require("./terminalService");
const { CortexRelayClient }     = require("./cortexRelay");
const { AppConfigStore }        = require("./configStore");
const { isRelaySessionExpired, computeRelaySessionExpiresAt } = require("./relaySession");
const platform = require("./platform");

const chatRoutes     = require("./routes/chat");
const chatsRoutes    = require("./routes/chats");
const configRoutes   = require("./routes/config");
const terminalRoutes = require("./routes/terminal");
const cortexRoutes   = require("./routes/cortex");
const tailscaleRoutes = require("./routes/tailscale");
const { NOT_SAVED, foldersNamed, forPhone, phonePick } = require("./phoneAccess");
const { phoneMayAdd, savedAs } = require("./phoneFolders");
const { requesterLabel } = require("./routes/approvals");
const fileRoutes     = require("./routes/file");
const androidRoutes  = require("./routes/android");
const auditRoutes    = require("./routes/audit");
const approvalRoutes = require("./routes/approvals");
const turnsRoutes    = require("./routes/turns");
const voiceRoutes    = require("./routes/voice");
const { SpeechEngine } = require("./speechEngine");
const { Voices } = require("./voiceEngine");

// ── Audit log ─────────────────────────────────────────────────────────────
const AUDIT_LOG_MAX_BYTES = 10 * 1024 * 1024;

function auditLogPath() {
  return path.join(platform.getAppDataDir(), "relay-audit.log");
}

function writeAuditLog(entry) {
  try {
    const logPath = auditLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    try {
      const stat = fs.statSync(logPath);
      if (stat.size > AUDIT_LOG_MAX_BYTES) fs.renameSync(logPath, `${logPath}.1`);
    } catch { /* file may not exist yet */ }
    fs.appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n", "utf8");
  } catch { /* never crash on audit failure */ }
}

// ── Rate limiter ──────────────────────────────────────────────────────────
const _rateCounts = new Map();
const RATE_LIMITS = {
  "/api/chat/send-stream": 30,
  "/api/chat/send":        30,
  "/api/chat/add":         30,
  "/api/config":           10,
  "/api/workspace/accept": 10,
  _default:                60,
};
const RATE_WINDOW_MS = 60_000;

function isLoopbackRemote(remote) {
  return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
}

function rateLimitIdentity(request) {
  const relayDeviceId = String(request.headers["x-pocketai-relay-device"] || "").trim();
  if (relayDeviceId) return `relay:${relayDeviceId}`;
  const remote = request.socket?.remoteAddress || "local";
  if (isLoopbackRemote(remote)) return null;
  return `ip:${remote}`;
}

function checkRateLimit(request, pathname) {
  const identity = rateLimitIdentity(request);
  if (!identity) return null;
  const limit = RATE_LIMITS[pathname] ?? RATE_LIMITS._default;
  const key   = `${identity}::${pathname}`;
  const now   = Date.now();
  const entry = _rateCounts.get(key);
  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    _rateCounts.set(key, { count: 1, windowStart: now });
    return null;
  }
  entry.count += 1;
  if (entry.count <= limit) return null;
  const retryAfter = Math.max(1, Math.ceil((entry.windowStart + RATE_WINDOW_MS - now) / 1000));
  return { retryAfter };
}

// ── CORS ──────────────────────────────────────────────────────────────────
const ALLOWED_ORIGINS = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:8081",
  "http://localhost:19006",
]);

function corsOrigin(request) {
  const origin = request?.headers?.origin || "";
  return ALLOWED_ORIGINS.has(origin) ? origin : null;
}

function sendJson(response, statusCode, payload, origin, extraHeaders = null) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,X-PocketAI-Token",
    ...(extraHeaders || {}),
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  response.writeHead(statusCode, headers);
  response.end(JSON.stringify(payload));
}

function sendText(response, statusCode, payload, origin, extraHeaders = null) {
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    ...(extraHeaders || {}),
  };
  if (origin) headers["Access-Control-Allow-Origin"] = origin;
  response.writeHead(statusCode, headers);
  response.end(payload);
}

function sendError(response, error, origin, request) {
  const remote  = request?.socket?.remoteAddress || "";
  const isLocal = isLoopbackRemote(remote);
  const detail  = isLocal ? String(error?.message || error) : "Request failed.";
  sendJson(response, 400, { detail }, origin);
}

// ── Auth ──────────────────────────────────────────────────────────────────
function hasToken(request, cfg) {
  return Boolean(cfg.mobileToken) && request.headers["x-pocketai-token"] === cfg.mobileToken;
}

function isAuthorized(request, cfg) {
  const remote  = request.socket?.remoteAddress || "";
  const isLocal = isLoopbackRemote(remote);
  if (isLocal) return true;
  return hasToken(request, cfg);
}

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

// The window's own page: a file, or Vite's server during `npm run dev`. Electron
// sends no origin for the file; a browser says "null" for any file of its own.
function isWindowOrigin(origin) {
  if (origin === "file://") return true;
  try {
    return origin === new URL(process.env.ELECTRON_RENDERER_URL || "").origin;
  } catch {
    return false;
  }
}

// Callers on this PC need no token, so a web page open in a browser here must
// not pass for one. What gives it away:
// - it was reached under another host name (a site pointed at this PC);
// - it names another origin than the window's;
// - it is an image, form, link or frame, which name no origin but say so in
//   Sec-Fetch-Mode (the window only uses fetch and EventSource: "cors");
// - it posts without the JSON content type, which a browser only lets a page
//   send after asking.
// Reads count too: some run a program (git) or open a path on the network.
function isWebPage(request, cfg) {
  if (!isLoopbackRemote(request.socket?.remoteAddress || "")) return false; // needs the token
  const { host, origin, "sec-fetch-mode": mode, "content-type": type } = request.headers;
  if (hasToken(request, cfg)) return false; // a page doesn't know it
  if (!LOOPBACK_HOST.test(String(host || ""))) return true;
  if (origin && !isWindowOrigin(origin)) return true;
  if (mode && mode !== "cors") return true;
  return request.method === "POST" && !/^application\/json\b/i.test(String(type || ""));
}

// A phone may only work in the saved projects; the desktop, which can add any
// folder as a project anyway, in any folder that exists.
function assertRepoRoot(repoRoot, service, isLocal = false) {
  if (!repoRoot) return;
  const normalizeRepoRoot = (value) => {
    const trimmed = String(value || "").trim();
    if (!trimmed) {
      return "";
    }
    const separatorsNormalized = platform.isWin
      ? trimmed.replaceAll("/", "\\")
      : trimmed.replaceAll("\\", "/");
    return path.resolve(separatorsNormalized);
  };
  const saved = service.config?.recentRepoRoots || [];
  const target = normalizeRepoRoot(repoRoot);
  if (saved.some((p) => normalizeRepoRoot(p) === target)) return;
  // The sidebar keeps every project, this list only the last 20.
  if (isLocal && fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) return;
  throw new Error("repoRoot not in allowed projects list");
}

function clearStoredRelaySession(cfg = AppConfigStore.load()) {
  // Do NOT clear approvedDeviceIds — device approvals are permanent until
  // the user explicitly removes them. Only session tokens are cleared here.
  cfg.relaySessionExpiresAt = "";
  cfg.save();
  return cfg;
}

function normalizeStoredRelaySession(cfg = AppConfigStore.load()) {
  if (isRelaySessionExpired(cfg.relaySessionExpiresAt)) {
    // Session window expired — renew it so approved devices keep working
    // without needing to re-pair. Devices are still gated by mobileToken auth.
    if (cfg.approvedDeviceIds.length) {
      cfg.relaySessionExpiresAt = computeRelaySessionExpiresAt();
      cfg.save();
    } else {
      clearStoredRelaySession(cfg);
    }
    return cfg;
  }
  if (cfg.approvedDeviceIds.length && !cfg.relaySessionExpiresAt) {
    cfg.relaySessionExpiresAt = computeRelaySessionExpiresAt();
    cfg.save();
  }
  return cfg;
}

// ── Relay singleton ───────────────────────────────────────────────────────
let _relayClient       = null;
const _pendingPairing  = new Set();

const relay = {
  connect({ token, deviceId, reconnectSecret, localUrl, tailscaleUrl, localBackendPort }) {
    if (_relayClient) _relayClient.disconnect();
    const cfg = normalizeStoredRelaySession(AppConfigStore.load());
    _relayClient = new CortexRelayClient({
      token, deviceId, reconnectSecret, localUrl, tailscaleUrl, localBackendPort,
      deviceName:       "Cortex Desktop",
      appVersion:       require("../package.json").version,
      approvedDeviceIds: [...cfg.approvedDeviceIds],
      hmacSecret:       cfg.relayHmacSecret || null,
      sessionExpiresAt: cfg.relaySessionExpiresAt || "",
      onSessionExpired: () => { normalizeStoredRelaySession(AppConfigStore.load()); },
      onStateChange:    () => {},
      onPairingRequest: (id) => {
        console.log(`Cortex relay: pairing request from ${id}`);
        _pendingPairing.add(id);
      },
      onAutoApprove: (id) => {
        const cfg = AppConfigStore.load();
        if (!cfg.approvedDeviceIds.includes(id)) {
          cfg.approvedDeviceIds.push(id);
          if (!cfg.relaySessionExpiresAt) {
            cfg.relaySessionExpiresAt = computeRelaySessionExpiresAt();
          }
          cfg.save();
        }
      },
      onAuditLog:       (entry) => writeAuditLog(entry),
    });
    return _relayClient.connect();
  },
  disconnect() {
    if (_relayClient) { _relayClient.disconnect(); _relayClient = null; }
  },
  status() {
    const cfg = normalizeStoredRelaySession(AppConfigStore.load());
    if (!_relayClient) return { state: "not_configured", deviceId: null, socketId: null };
    // If the WebSocket is no longer open, report disconnected regardless of cached state.
    const state = _relayClient.isConnected() ? _relayClient.state : "disconnected";
    return {
      state,
      deviceId: _relayClient.deviceId,
      socketId: _relayClient.socketId,
      relaySessionExpiresAt: cfg.relaySessionExpiresAt || "",
    };
  },
  probe() {
    if (!_relayClient) {
      return Promise.reject(new Error("Cortex relay is not configured"));
    }
    return _relayClient.probeConnection();
  },
  pendingDevices() { return [..._pendingPairing]; },
  approveDevice(id, secrets) {
    _pendingPairing.delete(id);
    if (_relayClient) {
      _relayClient.approveDevice(id);
      if (secrets?.relaySessionExpiresAt) {
        _relayClient.setSessionExpiresAt(secrets.relaySessionExpiresAt);
      }
      if (secrets?.relayHmacSecret) {
        _relayClient.setHmacSecret(secrets.relayHmacSecret);
      }
      // Push auth secrets to the mobile device so it can start signing immediately
      _relayClient.sendToDevice(id, {
        type: "pairing_approved",
        mobileToken: secrets?.mobileToken || "",
        relayHmacSecret: secrets?.relayHmacSecret || "",
      });
    }
  },
  rejectDevice(id) {
    _pendingPairing.delete(id);
    if (_relayClient) _relayClient.rejectDevice(id);
  },
  removeDevice(id, secrets) {
    _pendingPairing.delete(id);
    if (_relayClient) {
      _relayClient.removeDevice(id);
      if (secrets?.relayHmacSecret) _relayClient.setHmacSecret(secrets.relayHmacSecret);
    }
  },
  clearSession() {
    _pendingPairing.clear();
    if (_relayClient) {
      _relayClient.approvedDeviceIds = [];
      _relayClient.setSessionExpiresAt("");
    }
    clearStoredRelaySession(AppConfigStore.load());
  },
};

// ── Body parser ───────────────────────────────────────────────────────────
// Two minutes of 16 kHz speech as base64, with room to spare.
const VOICE_BODY_MAX_CHARS = 6 * 1024 * 1024;

function readJsonBody(request, maxChars = Infinity) {
  return new Promise((resolve, reject) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      if (raw.length + chunk.length > maxChars) {
        raw = "";
        request.removeAllListeners("data");
        request.resume();
        reject(new Error("That request is too large."));
        return;
      }
      raw += chunk;
    });
    request.on("end", () => {
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); }
      catch (error) { reject(error); }
    });
    request.on("error", reject);
  });
}

// ── Route handlers (in match order) ──────────────────────────────────────
const ROUTE_HANDLERS = [
  fileRoutes,
  configRoutes,
  chatsRoutes,
  chatRoutes,
  terminalRoutes,
  cortexRoutes,
  tailscaleRoutes,
  androidRoutes,
  auditRoutes,
  approvalRoutes,
  turnsRoutes,
  voiceRoutes,
];

// ── Server ────────────────────────────────────────────────────────────────
// Windows lets one program listen on 0.0.0.0 and another on 127.0.0.1 with the
// same port, so a free-looking port can already be another Cortex's: its
// window, or a phone, would then reach the wrong backend. Ask before listening.
function assertPortUnused(port) {
  if (!port) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const probe = net.connect({ port, host: "127.0.0.1" });
    probe.once("connect", () => {
      probe.destroy();
      reject(Object.assign(new Error(`Port ${port} is already in use.`), { code: "EADDRINUSE" }));
    });
    probe.once("error", () => resolve());
  });
}

async function startBackendServer({ host = "127.0.0.1", port = 8765, service = null, terminalService = null, speech = null, voice = null } = {}) {
  const effectiveService         = service         || new DesktopSessionService();
  const effectiveTerminalService = terminalService || new TerminalService();
  const effectiveSpeech          = speech          || new SpeechEngine();
  const effectiveVoice           = voice           || new Voices();
  effectiveTerminalService.onAudit = (entry) => effectiveService.recordAuditEntry(entry);

  const server = http.createServer(async (request, response) => {
    const origin        = corsOrigin(request);
    const remote        = request.socket?.remoteAddress || "";
    const relayDeviceId = String(request.headers["x-pocketai-relay-device"] || "").trim();
    const isLocal       = isLoopbackRemote(remote) && !relayDeviceId;

    // Preflight
    if (request.method === "OPTIONS") {
      const h = {
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type,X-PocketAI-Token",
      };
      if (origin) h["Access-Control-Allow-Origin"] = origin;
      response.writeHead(204, h);
      response.end();
      return;
    }

    const phone = isLocal ? "" : requesterLabel({ request, isLocal });
    const forCaller = (answer) => (phone ? forPhone(answer, phonePick(effectiveService, phone)) : answer);
    const reply = (code, body) => sendJson(response, code, forCaller(body), origin);
    const replyText = (code, body, headers) => sendText(response, code, body, origin, headers);
    const fail  = (err)        => sendError(response, err, origin, request);

    try {
      // Never from the Host header or the request line, which the caller writes.
      const url = new URL(`http://127.0.0.1${request.url}`);

      // Health — no auth required
      if (request.method === "GET" && url.pathname === "/health") {
        reply(200, { status: "ok" });
        return;
      }

      // Auth
      const cfg = AppConfigStore.load();
      if (!isAuthorized(request, cfg)) {
        reply(401, { detail: "Unauthorized" });
        return;
      }
      if (isWebPage(request, cfg)) {
        reply(403, { detail: "Web pages can't control Cortex." });
        return;
      }

      // Rate limiting
    const rateLimit = checkRateLimit(request, url.pathname);
    if (rateLimit) {
      sendJson(
        response,
        429,
        { detail: "Too many requests. Please slow down." },
        origin,
        { "Retry-After": String(rateLimit.retryAfter) },
      );
      return;
    }

      const body = request.method === "POST"
        ? await readJsonBody(request, url.pathname.startsWith("/api/voice") ? VOICE_BODY_MAX_CHARS : Infinity)
        : {};
      if (typeof body?.chatId === "string") body.chatId = effectiveService.storedChatId?.(body.chatId, body.repoRoot) ?? body.chatId;

      const checkRepoRoot = (repoRoot, target) => assertRepoRoot(repoRoot, target, isLocal);
      let folderToAdd = "";
      if (phone) {
        const isSaved = (folder) => {
          try {
            checkRepoRoot(folder, effectiveService);
            return true;
          } catch {
            return false;
          }
        };
        const saved = effectiveService.config?.recentRepoRoots || [];
        // The one request that adds a project. A saved one written in another
        // way (upper case, a link) is opened, not added again.
        if (request.method === "POST" && url.pathname === "/api/config" && body.repoRoot && !isSaved(body.repoRoot) && phoneMayAdd(saved, body.repoRoot)) {
          const known = savedAs(saved, body.repoRoot);
          if (known) body.repoRoot = known;
          else folderToAdd = body.repoRoot;
        }
        if (!foldersNamed({ url, body }).every((folder) => folder === folderToAdd || isSaved(folder))) {
          reply(403, { detail: NOT_SAVED });
          return;
        }
      }

      // Build shared context passed to every route handler
      const ctx = {
        method:          request.method,
        pathname:        url.pathname,
        url,
        body,
        request,
        response,
        origin,
        isLocal,
        phone,
        phonePick:       phone ? phonePick(effectiveService, phone) : {},
        folderToAdd,
        forCaller,
        reply,
        replyText,
        fail,
        service:         effectiveService,
        terminalService: effectiveTerminalService,
        speech:          effectiveSpeech,
        voice:           effectiveVoice,
        relay,
        port,
        assertRepoRoot:  checkRepoRoot,
      };

      for (const handler of ROUTE_HANDLERS) {
        if (await handler.handle(ctx)) return;
      }

      reply(404, { detail: "Not found" });
    } catch (error) {
      fail(error);
    }
  });

  await assertPortUnused(port);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const boundPort = server.address().port;
      // The approval hook always calls back over loopback.
      if (!effectiveService.approvalBridgeUrl) {
        effectiveService.approvalBridgeUrl = `http://127.0.0.1:${boundPort}/api/approvals/bridge`;
      }
      resolve({
        server,
        service:         effectiveService,
        terminalService: effectiveTerminalService,
        url:             `http://${host}:${boundPort}`,
        close: () => new Promise((res, rej) => {
          effectiveTerminalService.closeAll();
          effectiveSpeech.stop();
          effectiveVoice.stop();
          void effectiveService.claudeProvider?.live?.closeAll();
          server.close((err) => err ? rej(err) : res());
          // close() alone waits for ever for an open terminal view.
          server.closeAllConnections();
        }),
      });
    });
  });
}

module.exports = {
  isAuthorized,
  startBackendServer,
  relayConnect:    (...args) => relay.connect(...args),
  relayDisconnect: ()        => relay.disconnect(),
  relayStatus:     ()        => relay.status(),
  relayProbe:      ()        => relay.probe(),
};
