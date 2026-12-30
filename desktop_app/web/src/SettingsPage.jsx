import React, { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import ProjectImport from "./components/ProjectImport.jsx";
import ProjectNotes from "./components/ProjectNotes.jsx";
import VoiceSettings from "./components/VoiceSettings.jsx";
import { ArrowLeft, Bot, Brain, Folder, Link2, Mic, RefreshCw, SlidersHorizontal, TriangleAlert } from "lucide-react";
import { postJson } from "./app/api.js";
import { projectsToClear } from "./app/utils.js";
import { PROVIDER_INSTALL_HINTS, PROVIDER_LABELS, SETTINGS_SECTIONS } from "./app/constants.js";

function UpdateSection() {
  const [status, setStatus] = useState(null); // { state, version, error, currentVersion }
  const [feedUrl, setFeedUrl] = useState("");
  const [showFeedInput, setShowFeedInput] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    window.desktopApi?.updaterGetStatus?.().then(setStatus).catch(() => {});
    window.desktopApi?.onUpdateStatus?.((s) => setStatus((prev) => ({ ...prev, ...s })));
  }, []);

  async function handleCheck() {
    setLoading(true);
    try { const s = await window.desktopApi?.updaterCheck?.(); if (s) setStatus(s); }
    catch { /* ignore */ } finally { setLoading(false); }
  }

  async function handleDownload() {
    setLoading(true);
    try { await window.desktopApi?.updaterDownload?.(); }
    catch { /* ignore */ } finally { setLoading(false); }
  }

  async function handleInstall() {
    await window.desktopApi?.updaterInstall?.();
  }

  async function handleSaveFeedUrl() {
    if (!feedUrl.trim()) return;
    await window.desktopApi?.updaterSetFeedUrl?.(feedUrl.trim());
    setShowFeedInput(false);
  }

  const state = status?.state || "idle";
  const stateLabel = {
    idle: "Not checked yet",
    checking: "Checking for updates…",
    "up-to-date": "You're on the latest version",
    available: `Update available — v${status?.version}`,
    downloading: `Downloading… ${status?.version}`,
    ready: `Ready to install — v${status?.version}`,
    error: `Error: ${status?.error}`,
  }[state] || state;

  return (
    <section className="settings-section-card">
      <div className="settings-block-title">Updates</div>
      <div className="danger-zone-copy">
        Current version: <strong>{status?.currentVersion || "—"}</strong>
      </div>

      <div className={`provider-test-result ${state === "available" || state === "ready" ? "ok" : state === "error" ? "error" : ""}`}
        style={{ marginBottom: 8 }}>
        {stateLabel}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="secondary-button" disabled={loading || state === "checking"} onClick={handleCheck}>
          {state === "checking" ? "Checking…" : "Check for Updates"}
        </button>
        {state === "available" && (
          <button type="button" className="primary-button" disabled={loading} onClick={handleDownload}>
            Download Update
          </button>
        )}
        {state === "downloading" && (
          <button type="button" className="primary-button" disabled>Downloading…</button>
        )}
        {state === "ready" && (
          <button type="button" className="primary-button" onClick={handleInstall}>
            Restart & Install
          </button>
        )}
      </div>

      <button type="button" className="secondary-button" style={{ marginTop: 4, alignSelf: "flex-start" }}
        onClick={() => setShowFeedInput(!showFeedInput)}>
        {showFeedInput ? "Hide" : "Set Update Server URL"}
      </button>
      {showFeedInput && (
        <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
          <input value={feedUrl} placeholder="https://your-update-server.com/updates"
            onChange={(e) => setFeedUrl(e.target.value)}
            style={{ flex: 1 }} />
          <button type="button" className="primary-button" onClick={handleSaveFeedUrl}>Save</button>
        </div>
      )}
    </section>
  );
}

function CortexRelaySection({ backendUrl }) {
  const [status, setStatus] = useState(null);
  const [tab, setTab] = useState("signin"); // "signin" | "register"
  const [step, setStep] = useState("form"); // "form" | "verify"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [pendingDevices, setPendingDevices] = useState([]);
  const [approvedDevices, setApprovedDevices] = useState([]);
  const [pairingLoading, setPairingLoading] = useState({});
  const [connectionCheck, setConnectionCheck] = useState({ state: "idle", message: "" });
  const pollRef = useRef(null);
  const backendUrlRef = useRef(backendUrl);
  useEffect(() => { backendUrlRef.current = backendUrl; }, [backendUrl]);

  useEffect(() => {
    fetchStatus();
    pollRef.current = setInterval(fetchStatus, 15000);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function fetchStatus() {
    const url = backendUrlRef.current;
    if (!url) return;
    try {
      const res = await fetch(`${url}/api/cortex/status`);
      const s = await res.json();
      if (s.state === "disconnected" && s.hasSavedSession) {
        // WS dropped but we have saved credentials — reconnect silently
        postJson(url, "/api/cortex/reconnect", {})
          .then(d => {
            if (d.connected) setStatus({ state: "connected", deviceId: d.deviceId, socketId: d.socketId });
            else if (d.authFailed) setStatus({ state: "disconnected", deviceId: null, socketId: null });
          })
          .catch(() => {});
        // Keep showing connected while reconnecting
        setStatus(prev => prev?.state === "connected" ? prev : { state: "reconnecting", deviceId: null, socketId: null });
      } else {
        // Normalize transitional backend states so the sign-in form never flashes
        // during an in-progress connection handshake.
        const normalized = (s.state === "authenticating" || s.state === "connecting")
          ? "reconnecting"
          : s.state;
        setStatus({ ...s, state: normalized });
      }
    } catch { /* ignore */ }
    // Poll for pending and approved devices
    try {
      const res = await fetch(`${url}/api/cortex/pairing-requests`);
      const data = await res.json();
      setPendingDevices(data.pending || []);
      setApprovedDevices(data.approved || []);
    } catch { /* ignore */ }
  }

  async function handleApprove(deviceId) {
    setPairingLoading(prev => ({ ...prev, [deviceId]: true }));
    try {
      await fetch(`${backendUrl}/api/cortex/approve-device`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId }),
      });
      setPendingDevices(prev => prev.filter(id => id !== deviceId));
    } catch { /* ignore */ }
    finally { setPairingLoading(prev => ({ ...prev, [deviceId]: false })); }
  }

  async function handleReject(deviceId) {
    setPairingLoading(prev => ({ ...prev, [deviceId]: true }));
    try {
      await fetch(`${backendUrl}/api/cortex/reject-device`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId }),
      });
      setPendingDevices(prev => prev.filter(id => id !== deviceId));
    } catch { /* ignore */ }
    finally { setPairingLoading(prev => ({ ...prev, [deviceId]: false })); }
  }

  async function handleRemove(deviceId) {
    setPairingLoading(prev => ({ ...prev, [deviceId]: true }));
    try {
      await fetch(`${backendUrl}/api/cortex/remove-device`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId }),
      });
      setApprovedDevices(prev => prev.filter(id => id !== deviceId));
    } catch { /* ignore */ }
    finally { setPairingLoading(prev => ({ ...prev, [deviceId]: false })); }
  }

  function reset() { setEmail(""); setPassword(""); setCode(""); setError(""); setInfo(""); setStep("form"); }
  function switchTab(t) { setTab(t); reset(); }

  async function handleSignIn() {
    const trimEmail = email.trim();
    const trimPass  = password.trim();
    if (!trimEmail || !trimPass) { setError("Enter email and password."); return; }
    setLoading(true); setError(""); setInfo("");
    try {
      const res = await fetch(`${backendUrl}/api/cortex/send-verification`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimEmail, password: trimPass, mode: "login" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = data.detail === "invalid credentials"
          ? "Wrong email or password. No account yet? Use the Register tab."
          : data.detail;
        throw new Error(detail || "Sign in failed");
      }
      if (data.connected) {
        setStatus({ state: "connected", deviceId: data.deviceId, socketId: data.socketId });
        reset();
        return;
      }
      // Server returned a message but no token — shouldn't happen on sign-in
      throw new Error(data.detail || "Unexpected response from server");
    } catch (err) { setError(err.message || "Sign in failed."); }
    finally { setLoading(false); }
  }

  async function handleRegister() {
    const trimEmail = email.trim();
    const trimPass  = password.trim();
    if (!trimEmail || !trimPass) { setError("Enter email and password."); return; }
    setLoading(true); setError(""); setInfo("");
    try {
      const res = await fetch(`${backendUrl}/api/cortex/send-verification`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimEmail, password: trimPass }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Registration failed");
      setInfo(data.message || "Verification code sent.");
      setStep("verify");
    } catch (err) { setError(err.message || "Registration failed."); }
    finally { setLoading(false); }
  }

  async function handleVerify() {
    if (!code.trim()) { setError("Enter the verification code."); return; }
    setLoading(true); setError("");
    try {
      const res = await fetch(`${backendUrl}/api/cortex/verify`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), code: code.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || "Verification failed");
      setStatus({ state: "connected", deviceId: data.deviceId, socketId: data.socketId });
      reset();
    } catch (err) { setError(err.message || "Verification failed."); }
    finally { setLoading(false); }
  }

  async function handleDisconnect() {
    setLoading(true);
    try {
      await postJson(backendUrl, "/api/cortex/disconnect", {});
      await window.desktopApi?.cortexDisconnect?.();
      setStatus({ state: "disconnected", deviceId: null, socketId: null });
    } catch { /* ignore */ } finally { setLoading(false); }
  }

  async function handleRefreshConnection() {
    setConnectionCheck({ state: "checking", message: "Verifying relay connection..." });
    try {
      const result = await postJson(backendUrl, "/api/cortex/probe", {});

      if (result?.verified) {
        setStatus((prev) => ({ ...(prev || {}), ...result }));
        setConnectionCheck({
          state: "ok",
          message: `Verified just now · Device ID: ${result.deviceId || status?.deviceId || "—"}`,
        });
      } else {
        setStatus((prev) => ({ ...(prev || {}), ...result }));
        setConnectionCheck({ state: "error", message: result?.detail || "Relay is not connected." });
      }
    } catch (err) {
      setConnectionCheck({
        state: "error",
        message: err?.message || "Relay verification failed.",
      });
    }
  }

  const connected = status?.state === "connected";
  const reconnecting = status?.state === "reconnecting";

  return (
    <section className="settings-section-card">
      <div className="settings-block-title">Cortex Relay</div>
      {!connected && (
        <div className="danger-zone-copy">
          Connect this desktop to the Cortex relay so mobile devices can reach it over any network.
        </div>
      )}

      {connected ? (
        <div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
            <button
              type="button"
              className="secondary-button"
              style={{ padding: "6px 12px" }}
              disabled={connectionCheck.state === "checking"}
              onClick={() => void handleRefreshConnection()}
            >
              {connectionCheck.state === "checking" ? "Checking..." : "Refresh connection"}
            </button>
            {connectionCheck.message && (
              <div
                className={
                  connectionCheck.state === "ok"
                    ? "provider-test-result ok"
                    : connectionCheck.state === "error"
                      ? "provider-test-result error"
                      : "provider-test-result"
                }
                style={{ marginBottom: 0, flex: 1, minWidth: 220 }}
              >
                {connectionCheck.message}
              </div>
            )}
          </div>
          <div className="provider-test-result ok" style={{ marginBottom: 10 }}>
            {`Connected · Device ID: ${status.deviceId || "—"}`}
          </div>

          {pendingDevices.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div className="settings-block-title" style={{ fontSize: 13, marginBottom: 6 }}>
                Pairing Requests
              </div>
              {pendingDevices.map(deviceId => (
                <div key={deviceId} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, padding: "8px 10px", background: "var(--panel-strong)", borderRadius: 6 }}>
                  <span style={{ flex: 1, fontFamily: "monospace", fontSize: 12, wordBreak: "break-all" }}>
                    {deviceId}
                  </span>
                  <button
                    type="button"
                    className="primary-button"
                    style={{ padding: "4px 12px", fontSize: 12 }}
                    disabled={pairingLoading[deviceId]}
                    onClick={() => handleApprove(deviceId)}
                  >
                    Allow
                  </button>
                  <button
                    type="button"
                    className="danger-button"
                    style={{ padding: "4px 12px", fontSize: 12 }}
                    disabled={pairingLoading[deviceId]}
                    onClick={() => handleReject(deviceId)}
                  >
                    Block
                  </button>
                </div>
              ))}
            </div>
          )}

          <button type="button" className="danger-button" disabled={loading} onClick={handleDisconnect}>
            {loading ? "Disconnecting…" : "Disconnect"}
          </button>
        </div>
      ) : reconnecting ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="provider-test-result" style={{ marginBottom: 0 }}>Reconnecting to relay...</div>
          <button type="button" className="danger-button" disabled={loading} onClick={handleDisconnect}>
            {loading ? "Disconnecting…" : "Cancel & Sign Out"}
          </button>
        </div>
      ) : step === "verify" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {info && <div className="provider-test-result ok">{info}</div>}
          <div className="danger-zone-copy">Enter the 6-digit code sent to <strong>{email}</strong></div>
          <label className="field">
            <span>Verification Code</span>
            <input
              type="text"
              value={code}
              autoComplete="one-time-code"
              placeholder="123456"
              maxLength={6}
              onChange={(e) => { setCode(e.target.value.replace(/\D/g, "")); setError(""); }}
              onKeyDown={(e) => e.key === "Enter" && handleVerify()}
              style={{ letterSpacing: 8, fontSize: 22, textAlign: "center" }}
            />
          </label>
          {error && <div className="provider-test-result error">{error}</div>}
          <button type="button" className="primary-button" disabled={loading} onClick={handleVerify}>
            {loading ? "Verifying…" : "Verify and connect"}
          </button>
          <button type="button" className="secondary-button" disabled={loading} onClick={() => { setStep("form"); setError(""); setInfo(""); setCode(""); }}>
            Back
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div className="cortex-auth-tabs">
            <button type="button" className={tab === "signin" ? "cortex-tab active" : "cortex-tab"} onClick={() => switchTab("signin")}>Sign In</button>
            <button type="button" className={tab === "register" ? "cortex-tab active" : "cortex-tab"} onClick={() => switchTab("register")}>Register</button>
          </div>
          <label className="field">
            <span>Email</span>
            <input type="email" value={email} autoComplete="email" placeholder="you@example.com"
              onChange={(e) => { setEmail(e.target.value); setError(""); }} />
          </label>
          <label className="field">
            <span>Password</span>
            <input type="password" value={password} autoComplete={tab === "register" ? "new-password" : "current-password"} placeholder="••••••••"
              onChange={(e) => { setPassword(e.target.value); setError(""); }}
              onKeyDown={(e) => e.key === "Enter" && (tab === "signin" ? handleSignIn() : handleRegister())} />
          </label>
          {error && <div className="provider-test-result error">{error}</div>}
          {tab === "signin" ? (
            <button type="button" className="primary-button" disabled={loading} onClick={handleSignIn}>
              {loading ? "Signing in…" : "Sign In"}
            </button>
          ) : (
            <button type="button" className="primary-button" disabled={loading} onClick={handleRegister}>
              {loading ? "Sending code…" : "Create Account"}
            </button>
          )}
        </div>
      )}

      {approvedDevices.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="settings-block-title" style={{ fontSize: 13, marginBottom: 6 }}>
            Linked Devices
          </div>
          {approvedDevices.map(deviceId => (
            <div key={deviceId} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, padding: "8px 10px", background: "var(--panel-strong)", borderRadius: 6 }}>
              <span style={{ flex: 1, fontFamily: "monospace", fontSize: 12, wordBreak: "break-all" }}>
                {deviceId}
              </span>
              <button
                type="button"
                className="danger-button"
                style={{ padding: "4px 12px", fontSize: 12 }}
                disabled={pairingLoading[deviceId]}
                onClick={() => handleRemove(deviceId)}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function QrCode({ value, size = 176 }) {
  const data = useMemo(() => {
    if (!value) return null;
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const count = qr.getModuleCount();
    const margin = 4; // quiet zone
    const cells = [];
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) {
          cells.push(<rect key={`${r}-${c}`} x={c + margin} y={r + margin} width={1} height={1} />);
        }
      }
    }
    return { total: count + margin * 2, cells };
  }, [value]);

  if (!data) return null;
  return (
    <svg
      className="tailscale-qr"
      width={size}
      height={size}
      viewBox={`0 0 ${data.total} ${data.total}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Tailscale address QR code"
    >
      <rect width={data.total} height={data.total} fill="#ffffff" />
      <g fill="#000000">{data.cells}</g>
    </svg>
  );
}

function TailscaleSection({ backendUrl, remoteAccessEnabledDraft }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${backendUrl}/api/tailscale/status`);
      setStatus(await res.json());
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, [backendUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  const copyUrl = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* ignore */
    }
  };

  const url = status?.url || "";
  const available = Boolean(status?.available);

  return (
    <section className="settings-section-card">
      <div className="settings-block-title">Tailscale</div>
      <div className="danger-zone-copy">
        Reach this desktop from your phone over your tailnet — no relay account required.
        In the mobile app choose <strong>Direct</strong> and paste the address below.
      </div>

      {loading ? (
        <div className="provider-test-result">Checking Tailscale…</div>
      ) : available ? (
        <>
          <div className="provider-test-result ok">
            {status.online ? "Connected to tailnet" : "Tailscale address detected"}
            {status.cliAvailable ? "" : " · install the Tailscale CLI for a MagicDNS name"}
          </div>
          <label className="field">
            <span>Direct address</span>
            <div className="field-row">
              <input readOnly value={url} onFocus={(event) => event.target.select()} />
              <button type="button" onClick={() => copyUrl(url)}>
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </label>
          {status.magicDNS && status.ip && (
            <div className="theme-hint">Also reachable by IP at {status.ip}.</div>
          )}
          <button
            type="button"
            className="secondary-button"
            style={{ alignSelf: "flex-start" }}
            onClick={() => setShowQr((value) => !value)}
          >
            {showQr ? "Hide QR code" : "Show QR code"}
          </button>
          {showQr && (
            <div className="tailscale-qr-wrap">
              <QrCode value={status.pairUrl || url} />
              <div className="theme-hint">
                Scan in the mobile app's Direct connect screen. The code includes a
                one-time access token so the phone can pair without the relay.
              </div>
            </div>
          )}
          <div className="theme-hint">
            {remoteAccessEnabledDraft
              ? "Works once Let phones connect directly is saved, below."
              : "Turn on Let phones connect directly below, then save, to use this address."}
          </div>
        </>
      ) : (
        <div className="provider-test-result error">
          No Tailscale address found. Install Tailscale and sign in on this machine, then refresh.
        </div>
      )}

      <button
        type="button"
        className="secondary-button"
        style={{ alignSelf: "flex-start" }}
        onClick={() => void refresh()}
      >
        Refresh
      </button>
    </section>
  );
}

const SETTINGS_NAV = SETTINGS_SECTIONS;

const NAV_ICONS = {
  sliders: SlidersHorizontal,
  folder: Folder,
  mic: Mic,
  brain: Brain,
  link: Link2,
  bot: Bot,
  refresh: RefreshCw,
  alert: TriangleAlert,
};

function NavIcon({ name }) {
  const Icon = NAV_ICONS[name];
  return Icon ? <Icon size={16} aria-hidden="true" /> : null;
}

function splitRemoteAccessUrls(remoteAccessUrls) {
  const entries = Array.isArray(remoteAccessUrls) ? remoteAccessUrls : [];
  return {
    tailscaleUrls: entries.filter((entry) =>
      /^tailscale/i.test(String(entry?.label || "")) || String(entry?.url || "").includes("://100."),
    ),
    localNetworkUrls: entries.filter((entry) =>
      !/^tailscale/i.test(String(entry?.label || "")) && !String(entry?.url || "").includes("://100."),
    ),
  };
}

export default function SettingsPage({
  error,
  networkSettingsSaving,
  onBack,
  onSave,
  repoDraft,
  setRepoDraft,
  onPickRepo,
  promptPresets,
  settingsPromptPreset,
  setSettingsPromptPreset,
  activeRepoRoot,
  assistantMemoryDraft,
  setAssistantMemoryDraft,
  contextCarryMessagesDraft,
  setContextCarryMessagesDraft,
  themeMode,
  setThemeMode,
  resolvedTheme,
  showResourceDashboard,
  setShowResourceDashboard,
  uiPrefs,
  updateUiPref,
  onRestoreDisplayDefaults,
  config,
  updateConfig,
  remoteAccessEnabledDraft,
  setRemoteAccessEnabledDraft,
  remoteAccessUrls,
  providers,
  providerTestState,
  onTestProvider,
  showClearCacheConfirm,
  setShowClearCacheConfirm,
  onClearCache,
  showDeleteSettingsConfirm,
  setShowDeleteSettingsConfirm,
  onDeleteSettingsFile,
  configPath,
  backendUrl,
  savedProjects = [],
  onAddProjects,
  activeSection: activeSectionProp,
  onSectionChange,
}) {
  const { tailscaleUrls, localNetworkUrls } = splitRemoteAccessUrls(remoteAccessUrls);
  // Controlled by the app when `activeSection` is passed (the command palette
  // can open a specific section); otherwise local.
  const [localSection, setLocalSection] = useState("general");
  const activeSection = activeSectionProp || localSection;
  const setActiveSection = onSectionChange || setLocalSection;
  const activeSectionInfo = SETTINGS_NAV.find((item) => item.id === activeSection);
  const activeLabel = activeSectionInfo?.label ?? "Settings";
  const clearRoots = projectsToClear(activeRepoRoot, savedProjects);

  return (
    <div className="settings-screen">
      <div className="settings-page settings-page--nav">
        <aside className="settings-nav">
          <button type="button" className="settings-nav-back" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            Back
          </button>
          <div className="settings-nav-title">Settings</div>
          <nav className="settings-nav-list">
            {SETTINGS_NAV.map((item) => (
              <button
                type="button"
                key={item.id}
                className={activeSection === item.id ? "settings-nav-item active" : "settings-nav-item"}
                onClick={() => setActiveSection(item.id)}
              >
                <NavIcon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </aside>

        <div className="settings-content">
          <header className="settings-content-header">
            <div>
              <div className="settings-title">{activeLabel}</div>
              <div className="settings-subtitle">{activeSectionInfo?.description || ""}</div>
            </div>
            {activeSectionInfo?.saves && (
              <button type="button" className="primary-button" onClick={onSave}>
                {networkSettingsSaving ? "Saving..." : "Save settings"}
              </button>
            )}
          </header>

          {error && <div className="error-banner">{error}</div>}

          <div className="settings-content-stack">
          {activeSection === "general" && (
          <section className="settings-section-card">
            <div className="settings-block-title">Appearance</div>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Theme</span>
                <span className="setting-row-hint">
                  {themeMode === "system" ? `Follows your system (${resolvedTheme} right now).` : "Light, dark, or follow your system."}
                </span>
              </span>
              <select value={themeMode} onChange={(event) => setThemeMode(event.target.value)}>
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Resources panel</span>
                <span className="setting-row-hint">Show the memory and active-agent dashboard above the conversation.</span>
              </span>
              <select
                value={showResourceDashboard ? "shown" : "hidden"}
                onChange={(event) => setShowResourceDashboard(event.target.value === "shown")}
              >
                <option value="hidden">Hidden</option>
                <option value="shown">Shown</option>
              </select>
            </label>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Long lines in code blocks</span>
                <span className="setting-row-hint">Scroll them sideways, or wrap them to the width of the chat.</span>
              </span>
              <select
                value={uiPrefs.codeWrap ? "wrap" : "scroll"}
                onChange={(event) => updateUiPref({ codeWrap: event.target.value === "wrap" })}
              >
                <option value="scroll">Scroll</option>
                <option value="wrap">Wrap</option>
              </select>
            </label>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Enter key</span>
                <span className="setting-row-hint">
                  {uiPrefs.enterToSend
                    ? "Enter sends. Shift+Enter adds a new line."
                    : "Enter adds a new line. Ctrl/Cmd+Enter sends."}
                </span>
              </span>
              <select
                value={uiPrefs.enterToSend ? "send" : "newline"}
                onChange={(event) => updateUiPref({ enterToSend: event.target.value === "send" })}
              >
                <option value="send">Sends the message</option>
                <option value="newline">Adds a new line</option>
              </select>
            </label>
            <div className="settings-actions">
              <button type="button" className="secondary-button" onClick={onRestoreDisplayDefaults}>
                Restore display defaults
              </button>
            </div>
          </section>
          )}

          {activeSection === "general" && (
          <section className="settings-section-card">
            <div className="settings-block-title">New chats</div>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Default effort</span>
                <span className="setting-row-hint">How long the model thinks before it answers. A model without this level keeps its own.</span>
              </span>
              <select value={config.defaultEffort} onChange={(event) => updateConfig({ defaultEffort: event.target.value })}>
                <option value="">Same as last time</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="xhigh">Extra High</option>
                <option value="max">Max</option>
              </select>
            </label>
          </section>
          )}

          {activeSection === "general" && (
          <section className="settings-section-card">
            <div className="settings-block-title">When I'm away</div>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Tell me when a chat finishes or needs approval</span>
                <span className="setting-row-hint">Only while Cortex is not in front. Clicking the notice opens the chat; you approve there.</span>
              </span>
              <select value={config.notifyWhenAway ? "on" : "off"} onChange={(event) => updateConfig({ notifyWhenAway: event.target.value === "on" })}>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </label>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Keep running when I close the window</span>
                <span className="setting-row-hint">Agents and a linked phone carry on. Open or quit Cortex from its icon by the clock.</span>
              </span>
              <select value={config.keepInTray ? "on" : "off"} onChange={(event) => updateConfig({ keepInTray: event.target.value === "on" })}>
                <option value="off">Off</option>
                <option value="on">On</option>
              </select>
            </label>
            <div className="theme-hint">Your PC stays awake while an agent works. The screen can still turn off.</div>
          </section>
          )}

          {activeSection === "workspace" && (
          <section className="settings-section-card">
            <div className="settings-block-title">Workspace</div>
            <label className="field">
              <span>Repo root</span>
              <div className="field-row">
                <input
                  value={repoDraft}
                  onChange={(event) => setRepoDraft(event.target.value)}
                  placeholder="E:\\path\\to\\repo"
                />
                <button type="button" onClick={onPickRepo}>
                  Browse
                </button>
              </div>
            </label>
            <label className="field">
              <span>Default mode</span>
              <select value={settingsPromptPreset} onChange={(event) => setSettingsPromptPreset(event.target.value)}>
                {promptPresets.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Confirm chat deletion</span>
              <select
                value={uiPrefs.confirmChatDelete ? "ask" : "instant"}
                onChange={(event) => updateUiPref({ confirmChatDelete: event.target.value === "ask" })}
              >
                <option value="ask">Ask first</option>
                <option value="instant">Delete, and offer Undo</option>
              </select>
            </label>
            <div className="theme-hint">
              A deleted chat can be brought back with Undo for ten seconds. A chat whose agent is working always asks.
            </div>
          </section>
          )}

          {activeSection === "workspace" && (
            <ProjectImport backendUrl={backendUrl} savedProjects={savedProjects} onAddProjects={onAddProjects} />
          )}

          {activeSection === "voice" && (
            <VoiceSettings backendUrl={backendUrl} uiPrefs={uiPrefs} updateUiPref={updateUiPref} />
          )}

          {activeSection === "memory" && <ProjectNotes backendUrl={backendUrl} repoRoot={activeRepoRoot} />}

          {activeSection === "memory" && (
          <section className="settings-section-card">
            <div className="settings-block-title">Memory</div>
            <label className="field">
              <span>Assistant memory</span>
              <textarea
                className="settings-textarea"
                value={assistantMemoryDraft}
                onChange={(event) => setAssistantMemoryDraft(event.target.value)}
                placeholder="What every agent should know in all projects, such as how you like answers."
              />
            </label>
            <label className="field">
              <span>Cross-model context carry</span>
              <input
                value={contextCarryMessagesDraft}
                onChange={(event) => setContextCarryMessagesDraft(event.target.value.replace(/[^\d]/g, ""))}
                placeholder="5"
              />
              <small className="theme-hint">
                When you switch to another provider, it gets at least this many recent messages, more up to about
                24,000 characters, your first message and what was done for each reply. A new chat also gets the titles
                of recent chats in the project. 0 carries nothing.
              </small>
            </label>
          </section>
          )}

          {activeSection === "connections" && (
          <CortexRelaySection backendUrl={backendUrl} />
          )}

          {activeSection === "connections" && (
          <TailscaleSection
            backendUrl={backendUrl}
            remoteAccessEnabledDraft={remoteAccessEnabledDraft}
          />
          )}

          {activeSection === "updates" && (
          <UpdateSection />
          )}

          {activeSection === "connections" && (
          <section className="settings-section-card settings-section-wide">
            <div className="settings-block-title">Remote Access</div>
            <label className="setting-row">
              <span className="setting-row-text">
                <span className="setting-row-label">Let phones connect directly</span>
                <span className="setting-row-hint">
                  Opens Cortex to other devices on your Wi-Fi and Tailscale. Leave it off if your phone is linked through your account. Takes effect when you press Save settings.
                </span>
              </span>
              <select
                value={remoteAccessEnabledDraft ? "enabled" : "disabled"}
                onChange={(event) => setRemoteAccessEnabledDraft(event.target.value === "enabled")}
              >
                <option value="disabled">Off</option>
                <option value="enabled">On</option>
              </select>
            </label>
            <div className="connection-guide">
              <div className="connection-guide-card">
                <div className="connection-guide-title">Local network</div>
                <div className="connection-guide-copy">
                  Connect the laptop and phone to the same Wi-Fi, save these settings, then use one of the local URLs below inside
                  the mobile app.
                </div>
                <div className="connection-guide-note">
                  Best for nearby pairing and fastest response time.
                </div>
                {remoteAccessEnabledDraft && localNetworkUrls.length > 0 && (
                  <div className="settings-storage-note">
                    <code>{localNetworkUrls.map((entry) => `${entry.label}: ${entry.url}`).join("\n")}</code>
                  </div>
                )}
              </div>
              <div className="connection-guide-card">
                <div className="connection-guide-title">Tailscale</div>
                <div className="connection-guide-copy">
                  Most reliable remote option. Use this when the phone is on mobile data or the two devices are on different networks.
                </div>
                <div className="connection-guide-steps">
                  <span>1. Install Tailscale on the laptop and the phone.</span>
                  <span>2. Sign both devices into the same tailnet.</span>
                  <span>3. Confirm both devices show as connected in Tailscale.</span>
                  <span>4. Save these settings so Cortex listens on the network.</span>
                  <span>5. In the mobile app, paste the Tailscale URL shown below and connect.</span>
                </div>
                {remoteAccessEnabledDraft && tailscaleUrls.length > 0 && (
                  <div className="settings-storage-note">
                    <code>{tailscaleUrls.map((entry) => `${entry.label}: ${entry.url}`).join("\n")}</code>
                  </div>
                )}
              </div>
              <div className="connection-guide-card">
                <div className="connection-guide-title">Your server</div>
                <div className="connection-guide-copy">
                  Best when you want account-based pairing without requiring Tailscale. Persist device state, not the raw socket itself.
                </div>
                <div className="connection-guide-steps">
                  <span>1. Keep one outbound WebSocket from the desktop app to your server.</span>
                  <span>2. Authenticate the user and register a stable device ID for the desktop.</span>
                  <span>3. Send a heartbeat every 20 to 30 seconds and store last_seen on the server.</span>
                  <span>4. Persist user_id, device_id, status, last_seen, and reconnect token in your database or Redis.</span>
                  <span>5. When the socket drops, mark the device offline after timeout and let it reconnect automatically.</span>
                  <span>6. Let the mobile app query paired desktops and relay traffic only when local network or Tailscale is unavailable.</span>
                </div>
                <div className="connection-guide-note">
                  Recommended server pattern: WebSocket for presence and control, normal HTTP or object storage for larger files like screenshots or APKs.
                </div>
              </div>
            </div>
            {remoteAccessEnabledDraft && (
              <div className="provider-test-result ok">
                {remoteAccessUrls.length
                  ? remoteAccessUrls.map((entry) => `${entry.label}: ${entry.url}`).join("\n")
                  : "Save settings to restart the backend and generate reachable URLs."}
              </div>
            )}
          </section>
          )}

          {activeSection === "providers" && (
          <section className="settings-section-card settings-section-wide">
            <div className="settings-block-title">Providers</div>
            <div className="provider-grid">
              {Object.entries(providers || {}).map(([providerId, provider]) => (
                <div key={providerId} className="provider-card">
                  <span className="provider-name">{PROVIDER_LABELS[providerId] || providerId}</span>
                  <span className={`provider-status provider-status--${provider.connected ? "ready" : provider.available ? "signin" : "missing"}`}>
                    <span className="provider-status-dot" aria-hidden="true" />
                    {provider.connected ? "Ready" : provider.available ? "Installed, not signed in" : "Not installed"}
                  </span>
                  <div className="provider-card-actions">
                    <button
                      type="button"
                      className="secondary-button provider-test-button"
                      onClick={() => void onTestProvider(providerId)}
                      disabled={providerTestState[providerId]?.status === "running"}
                    >
                      {providerTestState[providerId]?.status === "running" ? "Testing..." : "Test connection"}
                    </button>
                  </div>
                  {!provider.available && PROVIDER_INSTALL_HINTS[providerId] && (
                    <div className="provider-test-result">{PROVIDER_INSTALL_HINTS[providerId]}</div>
                  )}
                  {provider.available && !provider.connected && (
                    <div className="provider-test-result">
                      Open a terminal and run the {PROVIDER_LABELS[providerId] || providerId} CLI once to sign in, then press Test connection.
                    </div>
                  )}
                  {providerTestState[providerId]?.message && (
                    <div
                      className={
                        providerTestState[providerId]?.status === "ok"
                          ? "provider-test-result ok"
                          : providerTestState[providerId]?.status === "error"
                            ? "provider-test-result error"
                            : "provider-test-result"
                      }
                    >
                      {providerTestState[providerId].message}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
          )}

          {activeSection === "danger" && (
          <section className="settings-section-card settings-section-wide">
            <div className="settings-block-title">Danger zone</div>
            <div className="danger-zone-copy">
              Delete all chats, plans and undo copies in every project in the sidebar, and all Cortex settings: memory, project
              notes, saved keys and the phone link. Your code and each project's audit trail are kept.
            </div>
            <div className="settings-actions">
              <button
                type="button"
                className="danger-button"
                onClick={() => setShowClearCacheConfirm(true)}
              >
                Delete chats and settings
              </button>
            </div>
          </section>
          )}
          </div>
        </div>
      </div>

      {showClearCacheConfirm && (
        <div className="confirm-overlay" onClick={() => setShowClearCacheConfirm(false)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-badge">Danger</div>
            <div className="confirm-title">Delete all chats and settings?</div>
            <div className="confirm-copy">
              Chats, plans and undo copies are deleted in {clearRoots.length === 1 ? "this project" : `these ${clearRoots.length} projects`}, and so are
              memory, project notes, saved keys and the phone link. Code and audit trails are kept. This cannot be undone.
            </div>
            <div className="confirm-path" style={{ maxHeight: 160, overflowY: "auto", whiteSpace: "pre-wrap" }}>{clearRoots.join("\n")}</div>
            <div className="confirm-actions">
              <button type="button" className="secondary-button" onClick={() => setShowClearCacheConfirm(false)}>
                Cancel
              </button>
              <button type="button" className="danger-button" onClick={onClearCache}>
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
      {showDeleteSettingsConfirm && (
        <div className="confirm-overlay" onClick={() => setShowDeleteSettingsConfirm(false)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-badge">Danger</div>
            <div className="confirm-title">Delete the local settings file?</div>
            <div className="confirm-copy">
              This removes the config file that stores saved API keys and local app settings.
              Project chat data and accepted workspace baselines are not deleted.
            </div>
            <div className="confirm-path">{configPath || "Unavailable"}</div>
            <div className="confirm-actions">
              <button type="button" className="secondary-button" onClick={() => setShowDeleteSettingsConfirm(false)}>
                Cancel
              </button>
              <button type="button" className="danger-button" onClick={onDeleteSettingsFile}>
                Delete file
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
