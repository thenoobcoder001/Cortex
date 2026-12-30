import { useEffect, useState } from "react";
import { CircleArrowUp, RefreshCw, Settings as SettingsIcon, ShieldCheck, Undo2 } from "lucide-react";
import { isMacPlatform, shortcutText } from "../app/shortcuts.js";
import { nextUpdateStatus, updateButton } from "../app/updateButton.js";

const NOTE_MS = 6000;

// Bottom of the sidebar: Settings, the audit trail, and a small button that
// checks for an update, then downloads it, then restarts into it. For ten
// seconds after a chat is deleted or settled, Undo stands above them.
export default function SidebarFooter({ onOpenSettings, onOpenAudit, chatsRunning, undoNotice, actions }) {
  const [status, setStatus] = useState(null);
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    const api = window.desktopApi;
    if (!api?.updaterGetStatus) return undefined;
    let alive = true;
    const follow = (event) => setStatus((before) => nextUpdateStatus(before, event));
    api.updaterGetStatus().then((now) => alive && setStatus((before) => ({ ...now, ...before }))).catch(() => {});
    api.onUpdateStatus?.(follow);
    return () => {
      alive = false;
      api.offUpdateStatus?.(follow);
    };
  }, []);

  const button = updateButton(status);
  useEffect(() => {
    if (!asked || !button.note) return undefined;
    const timer = window.setTimeout(() => setAsked(false), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [asked, button.note]);

  const act = async () => {
    const api = window.desktopApi;
    setAsked(true);
    try {
      if (button.action === "check") {
        const now = await api.updaterCheck();
        setStatus((before) => ({ ...before, ...now }));
      } else if (button.action === "download") {
        await api.updaterDownload();
      } else if (button.action === "install") {
        if (chatsRunning && !window.confirm("An agent is still working. Restarting stops it. Restart now?")) return;
        await api.updaterInstall();
      }
    } catch { /* the updater reports its errors as a status */ }
  };

  const Icon = button.tone === "busy" ? RefreshCw : CircleArrowUp;
  return (
    <div className="sidebar-footer">
      {/* Always there, so a screen reader hears it when text appears. */}
      <div role="status">
        {undoNotice && (
          <div
            className="side-undo"
            onMouseEnter={() => actions.holdUndo(true)}
            onMouseLeave={() => actions.holdUndo(false)}
            onFocus={() => actions.holdUndo(true)}
            onBlur={() => actions.holdUndo(false)}
          >
            <span className="chat-truncate">{undoNotice.text}</span>
            <button type="button" onClick={() => actions.undo()} title={`Undo (${shortcutText("undo", isMacPlatform())})`}>
              <Undo2 size={14} aria-hidden="true" />
              Undo
            </button>
          </div>
        )}
      </div>
      {asked && button.note && <div className="sidebar-footer-note" role="status">{button.note}</div>}
      <div className="sidebar-footer-row">
        <button type="button" className="ghost-button sidebar-settings" onClick={onOpenSettings}>
          <SettingsIcon size={16} className="ui-icon" aria-hidden="true" />
          Settings
        </button>
        <button type="button" className="ghost-button sidebar-settings" onClick={onOpenAudit} title="Everything the agents did, and what you approved">
          <ShieldCheck size={16} className="ui-icon" aria-hidden="true" />
          Audit
        </button>
        {status && (
          <button
            type="button"
            className={`sidebar-update ${button.tone}`}
            onClick={() => void act()}
            disabled={!button.action}
            title={button.title}
            aria-label={button.title}
          >
            <Icon size={16} aria-hidden="true" />
            {button.label}
          </button>
        )}
      </div>
    </div>
  );
}
