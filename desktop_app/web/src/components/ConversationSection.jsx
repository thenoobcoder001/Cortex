import { Bug, Compass, Copy, FlaskConical, ListChecks } from "lucide-react";
import ActivityLog from "./ActivityLog.jsx";
import MarkdownMessage from "./MarkdownMessage.jsx";
import TurnChangesSummary from "./TurnChangesSummary.jsx";

const STARTERS = [
  {
    icon: Compass,
    title: "Explain this codebase",
    prompt: "Give me a short tour of this codebase: what it does, the main folders, and where to start reading.",
  },
  {
    icon: Bug,
    title: "Find likely bugs",
    prompt: "Look for likely bugs in the most recently changed files. List each one with the file, line and why it's a problem.",
  },
  {
    icon: FlaskConical,
    title: "Write missing tests",
    prompt: "Find an important function that has no tests and write tests for it.",
  },
  {
    icon: ListChecks,
    title: "Plan a feature",
    prompt: "Help me plan a new feature for this project. Ask me what it is first.",
  },
];

export default function ConversationSection({
  activePendingTurn,
  copyText,
  displayMessages,
  onOpenAudit,
  onOpenTurnDiff,
  onPickStarter,
  openTurnId,
  projectName,
  scrollRef,
  waitingForApproval = false,
}) {
  return (
    <section className="conversation-scroll" ref={scrollRef}>
      {displayMessages.length === 0 ? (
        <div className="conversation-empty">
          <h2>{projectName ? `What should we work on in ${projectName}?` : "What should we work on?"}</h2>
          <p>Your coding agent works in this folder. Pick a starting point or describe what you need.</p>
          {onPickStarter && (
            <div className="starter-grid">
              {STARTERS.map(({ icon: Icon, title, prompt }) => (
                <button key={title} type="button" className="starter-card" onClick={() => onPickStarter(prompt)}>
                  <Icon size={18} className="starter-card-icon" aria-hidden="true" />
                  <span className="starter-card-title">{title}</span>
                  <span className="starter-card-prompt">{prompt}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        displayMessages.map((message, index) => (
          <div
            key={`${message.role}-${index}`}
            className={`message-row ${message.role}${message.pending ? " pending" : ""}`}
          >
            <div className="message-bubble">
              {message.role === "assistant" && message.activity && (
                <ActivityLog activity={message.activity} onOpenAudit={onOpenAudit} stopped={Boolean(message.incomplete) || message.live === false} waiting={waitingForApproval} />
              )}
              <div className="message-content">
                {message.role === "assistant" ? (
                  <MarkdownMessage content={message.content} />
                ) : (
                  <div className="message-user-text">{String(message.content || "")}</div>
                )}
              </div>
              {!message.pending && String(message.content || "").trim() && (
                <div className="message-footer">
                  {message.role === "assistant" && message.turnChanges && (
                    <TurnChangesSummary
                      turn={message.turnChanges}
                      active={openTurnId === message.turnChanges.id}
                      onOpen={onOpenTurnDiff}
                    />
                  )}
                  <button
                    type="button"
                    className="message-copy-btn"
                    onClick={() => void copyText(
                      String(message.content || ""),
                      message.role === "assistant" ? "Response copied" : "Message copied",
                    )}
                    title={message.role === "assistant" ? "Copy this reply" : "Copy this message"}
                  >
                    <Copy size={13} aria-hidden="true" />
                    Copy
                  </button>
                </div>
              )}
            </div>
          </div>
        ))
      )}
      {activePendingTurn?.running && !activePendingTurn?.assistantText && !activePendingTurn?.activity?.length && (
        <div className="message-row assistant">
          <div className="thinking-dots">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </div>
      )}
    </section>
  );
}
