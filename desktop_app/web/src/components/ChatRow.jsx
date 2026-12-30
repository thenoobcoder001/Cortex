import { memo } from "react";
import { AlertCircle, Archive, ArchiveRestore, Check, MoreHorizontal, ShieldAlert, X } from "lucide-react";
import { parseBackendTime, relativeTime } from "../app/time.js";

const STATUS_TEXT = {
  approval: "waiting for your approval",
  running: "working",
  interrupted: "interrupted, can be resumed",
};

function StatusIcon({ status }) {
  if (status === "approval") return <span className="chat-approval-indicator" title="Waiting for your approval"><ShieldAlert size={14} aria-hidden="true" /></span>;
  if (status === "running") return <span className="chat-loading-spinner" aria-hidden="true"></span>;
  if (status === "interrupted") return <span className="chat-recovery-indicator" title="Previous response was interrupted and can be resumed from this chat."><AlertCircle size={14} aria-hidden="true" /></span>;
  return null;
}

// One chat in the sidebar. Settle is one click; the rest is in the ⋯ menu.
// `projectName` is shown where the row stands outside its project.
export default memo(function ChatRow({ chat, projectPath, projectName = "", active, status, menuOpen, renameDraft, actions }) {
  const title = chat.title || "Untitled chat";
  if (renameDraft !== null) {
    const submit = () => void actions.submitRename(chat, projectPath);
    return (
      <div className={active ? "chat-sidebar-row active" : "chat-sidebar-row"}>
        <input
          className="chat-rename-input"
          aria-label="Chat name"
          value={renameDraft}
          autoFocus
          onFocus={(event) => event.target.select()}
          onChange={(event) => actions.setRenameDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
            if (event.key === "Escape") actions.cancelRename();
          }}
          onBlur={submit}
        />
        <button type="button" className="chat-rename-confirm-btn" onMouseDown={(event) => event.preventDefault()} onClick={submit} title="Confirm rename" aria-label="Confirm rename"><Check size={14} /></button>
        <button type="button" className="chat-rename-cancel-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => actions.cancelRename()} title="Cancel rename" aria-label="Cancel rename"><X size={14} /></button>
      </div>
    );
  }
  const openMenu = (event, left, top) => {
    event.preventDefault();
    event.stopPropagation();
    actions.openChatMenu({ chat, projectPath, left, top });
  };
  return (
    <div
      className={["chat-sidebar-row", active && "active", chat.settled && "settled", menuOpen && "menu-open"].filter(Boolean).join(" ")}
      onContextMenu={(event) => openMenu(event, event.clientX, event.clientY)}
    >
      <button
        type="button"
        className="chat-sidebar-item"
        title={projectName ? `${title}\n${projectName}` : title}
        aria-current={active ? "true" : undefined}
        onClick={() => actions.openChat(chat.chatId, projectPath)}
      >
        <span className={status === "approval" ? "chat-dot waiting" : "chat-dot"}></span>
        <span className="chat-truncate">{title}</span>
        {projectName && <span className="chat-project">{projectName}</span>}
        {STATUS_TEXT[status] && <span className="sr-only">, {STATUS_TEXT[status]}</span>}
      </button>
      <StatusIcon status={status} />
      {!STATUS_TEXT[status] && !projectName && (
        <time className="chat-time" dateTime={chat.updatedAt} title={`Last activity ${parseBackendTime(chat.updatedAt)?.toLocaleString() || ""}`}>
          {relativeTime(chat.updatedAt)}
        </time>
      )}
      {/* A running chat cannot be settled, so the button is left out. */}
      {(chat.settled || status !== "running") && (
        <button
          type="button"
          className="chat-settle-btn"
          onClick={() => actions.settleChat(chat, !chat.settled, projectPath)}
          title={chat.settled ? "Move back to the list" : "Settle: move it out of the way"}
          aria-label={`${chat.settled ? "Unsettle" : "Settle"} ${title}`}
        >
          {chat.settled ? <ArchiveRestore size={14} /> : <Archive size={14} />}
        </button>
      )}
      <button
        type="button"
        className="chat-more-btn"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (menuOpen) actions.openChatMenu(null);
          else openMenu(event, rect.left, rect.bottom + 4);
        }}
        title="Pin, rename or delete"
        aria-label={`Options for ${title}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
});
