import { ChevronDown, SquareTerminal, X } from "lucide-react";
import XtermPanel from "../XtermPanel.jsx";
import { projectLabel } from "../app/utils.js";

// The chat's terminal, docked under the conversation. It is one real
// terminal in both modes:
//   Shell      a shell in the project folder; type straight into it.
//   Agent CLI  the provider's own CLI started in that shell; the message
//              box types into it too.
export default function TerminalPanelSection({
  activeTerminalChatId,
  agentCliName,
  backendUrl,
  liveTermWriteRef,
  onEndSession,
  onHide,
  onSwitchToLive,
  repoRoot,
  setTerminalViewMode,
  terminalPanelOpen,
  terminalSnapshot,
  terminalViewMode,
}) {
  if (!terminalPanelOpen) {
    return null;
  }

  const running = terminalSnapshot?.status === "running";

  return (
    <section className="terminal-panel" aria-label="Terminal">
      <div className="terminal-header">
        <div className="terminal-header-left">
          <SquareTerminal size={14} aria-hidden="true" />
          <span className="terminal-kicker">Terminal</span>
          <span className={running ? "terminal-status running" : "terminal-status"}>
            <span className="terminal-status-dot" aria-hidden="true" />
            {running ? "Running" : "Starting"}
          </span>
          <span className="terminal-title" title={repoRoot}>{projectLabel(repoRoot)}</span>
        </div>
        <div className="terminal-actions">
          <div className="terminal-view-toggle" role="group" aria-label="Terminal mode">
            <button
              type="button"
              className={terminalViewMode === "chat" ? "terminal-view-btn active" : "terminal-view-btn"}
              aria-pressed={terminalViewMode === "chat"}
              onClick={() => setTerminalViewMode("chat")}
              title="A shell in the project folder. The message box still talks to the chat."
            >
              Shell
            </button>
            <button
              type="button"
              className={terminalViewMode === "live" ? "terminal-view-btn active" : "terminal-view-btn"}
              aria-pressed={terminalViewMode === "live"}
              onClick={() => void onSwitchToLive()}
              title={`Start the ${agentCliName} CLI here. The message box types into it.`}
            >
              {agentCliName} CLI
            </button>
          </div>
          <button
            type="button"
            className="icon-button terminal-icon-btn"
            onClick={() => void onEndSession()}
            title="End this terminal session and close the panel"
            aria-label="End terminal session"
          >
            <X size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-button terminal-icon-btn"
            onClick={() => void onHide()}
            title="Hide the terminal (it keeps running)"
            aria-label="Hide terminal"
          >
            <ChevronDown size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      {activeTerminalChatId && (
        <XtermPanel
          backendUrl={backendUrl}
          chatId={activeTerminalChatId}
          repoRoot={repoRoot || ""}
          onReady={(writeFn) => {
            liveTermWriteRef.current = writeFn;
          }}
          onUnmount={() => {
            liveTermWriteRef.current = null;
          }}
        />
      )}
    </section>
  );
}
