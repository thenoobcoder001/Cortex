import { memo, useLayoutEffect, useRef, useState } from "react";
import { Bug, Compass, Copy, FlaskConical, ListChecks } from "lucide-react";
import ActivityLog from "./ActivityLog.jsx";
import MarkdownMessage from "./MarkdownMessage.jsx";
import TurnChangesSummary from "./TurnChangesSummary.jsx";
import { sameMessage } from "../app/utils.js";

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

// `message` can be a new object with the same content: status polls resend the
// whole chat every few seconds while an agent works.
const MessageRow = memo(function MessageRow({ message, copyText, onOpenAudit, onOpenTurnDiff, turnOpen, waiting }) {
  return (
    <div className={`message-row ${message.role}${message.pending ? " pending" : ""}`}>
      <div className="message-bubble">
        {message.role === "assistant" && message.activity && (
          <ActivityLog activity={message.activity} onOpenAudit={onOpenAudit} stopped={Boolean(message.incomplete) || message.live === false} waiting={waiting} />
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
              <TurnChangesSummary turn={message.turnChanges} active={turnOpen} onOpen={onOpenTurnDiff} />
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
  );
}, (before, after) => (
  before.copyText === after.copyText
  && before.onOpenAudit === after.onOpenAudit
  && before.onOpenTurnDiff === after.onOpenTurnDiff
  && before.turnOpen === after.turnOpen
  && before.waiting === after.waiting
  && sameMessage(before.message, after.message)
));

// How many messages a chat opens with, and how many each "Show earlier" adds.
const OPEN_WITH = 40;
const SHOW_MORE = 100;

export default memo(function ConversationSection({
  activePendingTurn,
  chatId,
  copyText,
  displayMessages,
  onOpenAudit,
  onOpenTurnDiff,
  onPickStarter,
  onScroll,
  openTurnId,
  projectName,
  scrollRef,
  waitingForApproval = false,
}) {
  // The first row drawn: fixed while the chat is open, so rows never vanish
  // from the top as new messages arrive.
  const [from, setFrom] = useState({ chatId: "", index: 0 });
  const total = displayMessages.length;
  let first = from.index;
  if (from.chatId !== chatId || first > total) {
    first = Math.max(0, total - OPEN_WITH);
    if (from.chatId !== chatId || from.index !== first) setFrom({ chatId, index: first });
  }
  // Keeps the message being read in place when earlier ones appear above it.
  const heightBefore = useRef(0);
  const showEarlier = (count) => {
    heightBefore.current = scrollRef.current.scrollHeight - scrollRef.current.scrollTop;
    setFrom({ chatId, index: Math.max(0, first - count) });
  };
  useLayoutEffect(() => {
    if (!heightBefore.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight - heightBefore.current;
    heightBefore.current = 0;
    // The button that was pressed may be gone, and the focus with it.
    if (document.activeElement === document.body) scrollRef.current.focus({ preventScroll: true });
  }, [first, scrollRef]);

  return (
    <section className="conversation-scroll" ref={scrollRef} onScroll={onScroll} tabIndex={-1}>
      {first > 0 && (
        <div className="show-earlier">
          <button type="button" className="ghost-button" onClick={() => showEarlier(SHOW_MORE)}>
            Show earlier messages ({first})
          </button>
          {first > SHOW_MORE && (
            <button type="button" className="ghost-button" onClick={() => showEarlier(first)}>Show all</button>
          )}
        </div>
      )}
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
        displayMessages.slice(first).map((message, index) => (
          <MessageRow
            key={`${chatId}-${message.role}-${first + index}`}
            message={message}
            copyText={copyText}
            onOpenAudit={onOpenAudit}
            onOpenTurnDiff={onOpenTurnDiff}
            turnOpen={Boolean(message.turnChanges) && openTurnId === message.turnChanges.id}
            waiting={waitingForApproval && Boolean(message.activity?.live)}
          />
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
});
