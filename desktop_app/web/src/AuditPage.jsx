import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft, Ban, CircleAlert, Download, FilePen, FilePlus, FileSearch, FileUp, FileX, FolderPlus, Globe, History,
  Mic, Plug, RefreshCw, Replace, Search, ShieldAlert, ShieldCheck, ShieldOff, ShieldQuestion, ShieldX, SlidersHorizontal, Square, SquareTerminal, TriangleAlert, Undo2,
} from "lucide-react";
import {
  AUDIT_ACTIONS, AUDIT_STATUS_BADGES, auditActionInfo, auditEntryLabel, auditEntryStatus, displayCommand, groupAuditByDay,
  matchesAuditSearch, middleTruncate,
} from "./app/auditActions.js";
import { postJson } from "./app/api.js";
import "./audit.css";

const ICONS = { Ban, FilePen, FilePlus, FileSearch, FileUp, FileX, FolderPlus, Globe, Mic, Plug, Replace, ShieldCheck, ShieldOff, ShieldQuestion, ShieldX, SlidersHorizontal, Square, SquareTerminal, TriangleAlert, Undo2 };
const STATUS_ICONS = { blocked: Ban, failed: CircleAlert, incomplete: TriangleAlert };
const PATH_MAX = 72;

function PathText({ value }) {
  const short = middleTruncate(value, PATH_MAX);
  return <span title={short === value ? undefined : value}>{short}</span>;
}

function EntrySubject({ entry }) {
  if (entry.old_path || entry.new_path) {
    return (
      <>
        <PathText value={entry.old_path || "?"} />
        {" → "}
        <PathText value={entry.new_path || "?"} />
      </>
    );
  }
  if (entry.path) return <PathText value={entry.path} />;
  return <span>{entry.detail || "No additional details"}</span>;
}

// One event on the timeline. A command shows what the agent meant to run;
// clicking it shows the exact line that was recorded, shell wrapper included.
function AuditEvent({ entry, focused }) {
  const [expanded, setExpanded] = useState(false);
  const entryStatus = auditEntryStatus(entry);
  const Icon = ICONS[auditActionInfo(entry.action)?.icon];
  const StatusIcon = STATUS_ICONS[entryStatus];
  const command = entry.command ? displayCommand(entry.command) : null;
  const hasSubject = Boolean(entry.path || entry.command || entry.old_path || entry.new_path);
  // "failed" under a Failed badge says nothing new.
  const detail = hasSubject && entry.detail && String(entry.detail).trim().toLowerCase() !== entryStatus ? entry.detail : "";
  const when = new Date(entry.ts);
  const meta = [
    entry.source,
    entry.provider,
    entry.model,
    command?.shell ? `via ${command.shell}` : "",
    entry.exit_code != null ? `exit ${entry.exit_code}` : "",
  ].filter(Boolean);
  return (
    <article
      className={`audit-event audit-event--${entryStatus}${focused ? " audit-event--focused" : ""}`}
      id={`audit-entry-${entry.seq}`}
    >
      <div className={`audit-event-marker audit-event-marker--${entryStatus === "ok" ? "success" : "failure"}`} />
      <div className="audit-event-body">
        <div className="audit-event-heading">
          <strong className="audit-event-title">
            {Icon && <Icon size={15} aria-hidden="true" />}
            {auditEntryLabel(entry)}
            {StatusIcon && (
              <span className={`audit-status-badge audit-status-badge--${entryStatus}`}>
                <StatusIcon size={12} aria-hidden="true" />
                {AUDIT_STATUS_BADGES[entryStatus]}
              </span>
            )}
          </strong>
          <time dateTime={entry.ts} title={when.toLocaleString()}>
            {when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })}
          </time>
        </div>
        {command ? (
          <button
            type="button"
            className={expanded ? "audit-subject audit-subject--command expanded" : "audit-subject audit-subject--command"}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            title={expanded ? "Show less" : "Show the full command as it was recorded"}
          >
            <code>{command.text}</code>
            {expanded && command.raw !== command.text && (
              <span className="audit-subject-raw">
                <span>Recorded as</span>
                <code>{command.raw}</code>
              </span>
            )}
          </button>
        ) : (
          <code className="audit-subject"><EntrySubject entry={entry} /></code>
        )}
        {detail && <p className="audit-detail">{detail}</p>}
        <div className="audit-meta">
          {meta.map((item) => <span key={item}>{item}</span>)}
          <span className="audit-meta-seq">#{entry.seq}</span>
        </div>
      </div>
    </article>
  );
}

function chainLabel({ ok, brokenAtSeq, acknowledgedAt }) {
  if (ok) return "Chain verified";
  if (acknowledgedAt) return `Gap acknowledged on ${new Date(acknowledgedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}`;
  return brokenAtSeq == null ? "Trail incomplete" : `Chain broken at #${brokenAtSeq}`;
}

// `focusSeq`: an entry to scroll to and highlight (opened from a chat step).
export default function AuditPage({ backendUrl, repoRoot, onBack, focusSeq = null }) {
  const [entries, setEntries] = useState([]);
  const [chain, setChain] = useState({ ok: true, brokenAtSeq: null });
  const [action, setAction] = useState("");
  const [provider, setProvider] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadEntries = useCallback(async () => {
    if (!backendUrl || !repoRoot) return;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ repoRoot, limit: "500" });
      if (action) params.set("action", action);
      if (provider) params.set("provider", provider);
      const response = await fetch(`${backendUrl}/api/audit?${params}`);
      if (!response.ok) throw new Error((await response.json()).detail || "Unable to load audit trail");
      const data = await response.json();
      setEntries(data.entries || []);
      setChain(data.chain || { ok: true, brokenAtSeq: null });
    } catch (nextError) {
      setError(String(nextError?.message || nextError));
    } finally {
      setLoading(false);
    }
  }, [action, backendUrl, provider, repoRoot]);

  useEffect(() => { void loadEntries(); }, [loadEntries]);

  useEffect(() => {
    if (loading || !Number.isInteger(focusSeq)) return;
    document.getElementById(`audit-entry-${focusSeq}`)?.scrollIntoView({ block: "center" });
  }, [entries, focusSeq, loading]);

  const providers = useMemo(
    () => [...new Set(entries.map((entry) => entry.provider).filter(Boolean))].sort(),
    [entries],
  );

  // The API filters by action and provider; outcome and search are filtered here.
  const visibleEntries = useMemo(
    () => entries.filter((entry) => (
      (!status || (auditEntryStatus(entry) === "ok") === (status === "ok")) && matchesAuditSearch(entry, query)
    )),
    [entries, query, status],
  );
  const dayGroups = useMemo(() => groupAuditByDay(visibleEntries), [visibleEntries]);

  // Says so in the trail; the gap stays named here.
  const acknowledge = async () => {
    try {
      await postJson(backendUrl, "/api/audit/acknowledge", { repoRoot, gaps: chain.gaps });
      await loadEntries();
    } catch (nextError) {
      setError(String(nextError?.message || nextError));
    }
  };

  const exportJsonl = async () => {
    const params = new URLSearchParams({ repoRoot });
    const response = await fetch(`${backendUrl}/api/audit/export?${params}`);
    if (!response.ok) {
      setError("Unable to export the audit trail");
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `cortex-audit-${new Date().toISOString().slice(0, 10)}.jsonl`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="audit-screen">
      <header className="audit-header">
        <div>
          <button type="button" className="settings-nav-back" onClick={onBack}>
            <ArrowLeft size={16} aria-hidden="true" />
            Back
          </button>
          <h1>Audit trail</h1>
          <p title={repoRoot}>{repoRoot}</p>
        </div>
        <div className="audit-header-actions">
          <span className={`audit-chain audit-chain--${chain.ok ? "ok" : chain.acknowledgedAt ? "known" : "broken"}`}>
            {chain.ok ? <ShieldCheck size={14} aria-hidden="true" /> : <ShieldAlert size={14} aria-hidden="true" />}
            {chainLabel(chain)}
          </span>
          <button type="button" className="secondary-button audit-button" onClick={() => void exportJsonl()} disabled={!entries.length && !action && !provider}>
            <Download size={15} aria-hidden="true" />
            Export JSONL
          </button>
        </div>
      </header>

      <section className="audit-toolbar" aria-label="Audit filters">
        <label className="audit-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search commands, files, #number…"
            aria-label="Search the audit trail"
          />
        </label>
        <select value={action} onChange={(event) => setAction(event.target.value)}>
          <option value="">All actions</option>
          {AUDIT_ACTIONS.map((item) => <option key={item.id} value={item.id}>{item.filter}</option>)}
        </select>
        <select value={provider} onChange={(event) => setProvider(event.target.value)}>
          <option value="">All providers</option>
          {providers.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Outcome">
          <option value="">All outcomes</option>
          <option value="ok">Succeeded</option>
          <option value="problem">Blocked or failed</option>
        </select>
        <button type="button" className="icon-button" onClick={() => void loadEntries()} title="Refresh" aria-label="Refresh">
          <RefreshCw size={16} aria-hidden="true" />
        </button>
        <span className="audit-count">{visibleEntries.length} {visibleEntries.length === 1 ? "event" : "events"}</span>
      </section>

      {error && <div className="error-banner">{error}</div>}
      {chain.problem && (chain.acknowledgedAt ? <p className="audit-chain-note">{chain.problem}</p> : (
        <div className="error-banner audit-problem" role="alert">
          <span>{chain.problem}</span>
          {chain.gaps?.length > 0 && (
            <button type="button" className="secondary-button" onClick={() => void acknowledge()} title="Writes to the trail that you know. The gap stays listed.">
              I know about this
            </button>
          )}
        </div>
      ))}
      {chain.note && <p className="audit-chain-note">{chain.note}</p>}
      <section className="audit-timeline" aria-live="polite">
        {loading && <div className="audit-empty">Loading audit events…</div>}
        {!loading && !visibleEntries.length && (
          <div className="audit-empty">
            <History size={28} className="audit-empty-icon" aria-hidden="true" />
            {action || provider || status || query ? (
              <>
                <h2>No events match</h2>
                <p>{query ? "Try a shorter search, or clear the filters." : 'Try "All actions", "All providers" and "All outcomes".'}</p>
              </>
            ) : (
              <>
                <h2>No agent actions yet</h2>
                <p>
                  Every command an agent runs shows up here, in every permission mode, along with file changes from each finished
                  chat turn (Cortex compares the project before and after the turn), approvals, and commands from the built-in
                  terminal. Blocked attempts are logged too. Each event is chained to the one before it, so any later edit to the
                  log is detected.
                </p>
              </>
            )}
          </div>
        )}
        {!loading && dayGroups.map((group) => (
          <div className="audit-day" key={`${group.label}-${group.entries[0].seq}`}>
            <h2 className="audit-day-label">
              {group.label}
              <span>{group.entries.length} {group.entries.length === 1 ? "event" : "events"}</span>
            </h2>
            {group.entries.map((entry) => (
              <AuditEvent key={entry.hash || `${entry.ts}-${entry.seq}`} entry={entry} focused={entry.seq === focusSeq} />
            ))}
          </div>
        ))}
      </section>
    </main>
  );
}
