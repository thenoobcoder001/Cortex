"use strict";

const crypto = require("node:crypto");
const https = require("node:https");
const { AppConfigStore } = require("../configStore");
const { phoneProjectsToTell } = require("../phoneFolders");
const { computeRelaySessionExpiresAt, isRelaySessionExpired } = require("../relaySession");

// New secrets for the phones. Without this a removed phone still signs valid
// requests, and a valid signature is accepted from any device id.
function renewPairingSecrets(cfg) {
  cfg.mobileToken = crypto.randomBytes(32).toString("hex");
  cfg.relayHmacSecret = crypto.randomBytes(32).toString("hex");
}

const CORTEX_HOST = "cortex.cbproforge.com";

function cortexPost(path, bodyObj) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(bodyObj);
    const req = https.request({
      hostname: CORTEX_HOST,
      path,
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(postData) },
    }, (r) => {
      let data = "";
      r.on("data", (c) => { data += c; });
      r.on("end", () => {
        try { resolve({ status: r.statusCode, body: JSON.parse(data) }); }
        catch { reject(new Error("Invalid JSON from Cortex relay")); }
      });
    });
    req.on("error", reject);
    req.setTimeout(10000, () => { req.destroy(new Error("Cortex relay request timed out")); });
    req.write(postData);
    req.end();
  });
}

// Pairing secrets (mobileToken, relayHmacSecret) are handed to a phone only
// through the approve-device push. They must never be readable over the
// network: a paired phone (relay) or a LAN/Tailscale caller holding the
// mobile token could otherwise read the HMAC secret back, or pair more
// devices. Only the desktop UI (loopback, no relay device header) may manage
// the relay. The phone never calls /api/cortex/* itself.
function isDesktopLocal(ctx) {
  return ctx.isLocal === true;
}

async function handle(ctx) {
  const { method, pathname, body, reply, fail, relay, port, service } = ctx;

  if (!pathname.startsWith("/api/cortex/")) return false;

  if (!isDesktopLocal(ctx) && !(method === "GET" && pathname === "/api/cortex/status")) {
    reply(403, { detail: "Relay management is only available on the desktop." });
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/send-verification") {
    const { email, password, mode } = body;
    if (!email || !password) { fail(new Error("email and password required")); return true; }
    try {
      // The Sign In tab sends mode "login": never start a registration (and
      // email a code) for an address that has no account.
      if (mode !== "login") {
        const regResult = await cortexPost("/cortex/api/auth/register", { email, password });
        if (regResult.status === 200) {
          reply(200, { message: regResult.body?.message || `Verification code sent to ${email}` });
          return true;
        }
      }
      const loginResult = await cortexPost("/cortex/api/auth/login", { email, password });
      if (loginResult.status !== 200) {
        reply(400, { detail: loginResult.body?.detail || "Invalid credentials" });
        return true;
      }
      const token = loginResult.body?.token;
      if (!token) { reply(400, { detail: "No token received from relay" }); return true; }
      const result = await relay.connect({ token, localBackendPort: port });
      const cfg = AppConfigStore.load();
      cfg.cortexToken = token; cfg.cortexDeviceId = result.deviceId; cfg.cortexReconnectSecret = result.reconnectSecret;
      cfg.save();
      reply(200, { connected: true, ...result });
    } catch (err) {
      reply(400, { detail: String(err.message || err) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/verify") {
    const { email, code } = body;
    if (!email || !code) { fail(new Error("email and code required")); return true; }
    try {
      const verifyResult = await cortexPost("/cortex/api/auth/verify-otp", { email, otp: code });
      if (verifyResult.status !== 200) {
        reply(400, { detail: verifyResult.body?.detail || "Verification failed" });
        return true;
      }
      const token = verifyResult.body?.token;
      if (!token) { reply(400, { detail: "No token received after verification" }); return true; }
      const result = await relay.connect({ token, localBackendPort: port });
      const cfg = AppConfigStore.load();
      cfg.cortexToken = token; cfg.cortexDeviceId = result.deviceId; cfg.cortexReconnectSecret = result.reconnectSecret;
      cfg.save();
      reply(200, result);
    } catch (err) {
      reply(400, { detail: String(err.message || err) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/cortex/status") {
    const cfg = AppConfigStore.load();
    if (isRelaySessionExpired(cfg.relaySessionExpiresAt)) {
      cfg.approvedDeviceIds = [];
      cfg.relaySessionExpiresAt = "";
      cfg.save();
    }
    const payload = {
      ...relay.status(),
      hasSavedSession: Boolean(cfg.cortexToken),
      relaySessionExpiresAt: cfg.relaySessionExpiresAt || "",
    };
    if (isDesktopLocal(ctx)) {
      payload.mobileToken = cfg.mobileToken;
      payload.relayHmacSecret = cfg.relayHmacSecret;
    }
    reply(200, payload);
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/reconnect") {
    const cfg = AppConfigStore.load();
    if (!cfg.cortexToken) { reply(400, { detail: "No saved session" }); return true; }
    try {
      const result = await relay.connect({ token: cfg.cortexToken, deviceId: cfg.cortexDeviceId, reconnectSecret: cfg.cortexReconnectSecret, localBackendPort: port });
      cfg.cortexReconnectSecret = result.reconnectSecret; cfg.save();
      reply(200, { connected: true, ...result });
    } catch (err) {
      // If the server explicitly rejected the token (auth failed), clear it so
      // the status endpoint stops returning hasSavedSession and polling stops retrying.
      if (err.authFailed) {
        cfg.cortexToken = ""; cfg.cortexDeviceId = ""; cfg.cortexReconnectSecret = "";
        cfg.save();
        reply(200, { connected: false, authFailed: true });
      } else {
        reply(400, { detail: String(err.message || err) });
      }
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/probe") {
    try {
      const result = await relay.probe();
      reply(200, { verified: true, lastProbeAt: new Date().toISOString(), probe: result, state: "connected", deviceId: result.deviceId });
    } catch (err) {
      reply(400, { detail: String(err.message || err) });
    }
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/connect") {
    const { token, deviceId, reconnectSecret, localUrl, tailscaleUrl } = body;
    if (!token) { fail(new Error("token is required")); return true; }
    try {
      const result = await relay.connect({ token, deviceId, reconnectSecret, localUrl, tailscaleUrl, localBackendPort: port });
      reply(200, result);
    } catch (err) {
      reply(400, { detail: String(err.message || err) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/cortex/pairing-requests") {
    const cfg = AppConfigStore.load();
    // The window asks this all the time, also when no agent runs, so it hears
    // here of projects a phone added too.
    reply(200, { pending: relay.pendingDevices(), approved: cfg.approvedDeviceIds, phoneProjects: phoneProjectsToTell(service) });
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/approve-device") {
    const { deviceId } = body;
    if (!deviceId) { fail(new Error("deviceId required")); return true; }
    const cfg = AppConfigStore.load();
    if (!cfg.approvedDeviceIds.includes(deviceId)) {
      cfg.approvedDeviceIds.push(deviceId);
    }
    cfg.relaySessionExpiresAt = computeRelaySessionExpiresAt();
    cfg.save();
    // approveDevice pushes mobileToken + relayHmacSecret to the device via relay
    relay.approveDevice(deviceId, {
      mobileToken: cfg.mobileToken,
      relayHmacSecret: cfg.relayHmacSecret,
      relaySessionExpiresAt: cfg.relaySessionExpiresAt,
    });
    reply(200, { ok: true, relaySessionExpiresAt: cfg.relaySessionExpiresAt });
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/reject-device") {
    const { deviceId } = body;
    if (!deviceId) { fail(new Error("deviceId required")); return true; }
    relay.rejectDevice(deviceId);
    reply(200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/remove-device") {
    const { deviceId } = body;
    if (!deviceId) { fail(new Error("deviceId required")); return true; }
    const cfg = AppConfigStore.load();
    cfg.approvedDeviceIds = cfg.approvedDeviceIds.filter(id => id !== deviceId);
    if (!cfg.approvedDeviceIds.length) {
      cfg.relaySessionExpiresAt = "";
    }
    renewPairingSecrets(cfg);
    cfg.save();
    const secrets = { mobileToken: cfg.mobileToken, relayHmacSecret: cfg.relayHmacSecret, relaySessionExpiresAt: cfg.relaySessionExpiresAt };
    relay.removeDevice(deviceId, secrets);
    if (!cfg.approvedDeviceIds.length) relay.clearSession();
    // The phones that stay get the new secrets, as when they were paired. One
    // that is offline now has to be allowed again.
    for (const id of cfg.approvedDeviceIds) relay.approveDevice(id, secrets);
    reply(200, { ok: true });
    return true;
  }

  if (method === "POST" && pathname === "/api/cortex/disconnect") {
    relay.disconnect();
    const cfg = AppConfigStore.load();
    cfg.cortexToken = ""; cfg.cortexDeviceId = ""; cfg.cortexReconnectSecret = "";
    cfg.approvedDeviceIds = [];
    cfg.relaySessionExpiresAt = "";
    renewPairingSecrets(cfg);
    cfg.save();
    reply(200, { ok: true });
    return true;
  }

  return false;
}

module.exports = { handle };
