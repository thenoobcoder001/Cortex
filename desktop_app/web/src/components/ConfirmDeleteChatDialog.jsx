// Confirmation dialog shown before deleting a chat.
export default function ConfirmDeleteChatDialog({
  confirmDeleteChat,
  setConfirmDeleteChat,
  handleDeleteChat,
}) {
  return (
    <div className="confirm-overlay" onClick={() => setConfirmDeleteChat(null)} onKeyDown={(e) => e.key === "Escape" && setConfirmDeleteChat(null)}>
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-label="Delete this chat?" onClick={(e) => e.stopPropagation()}>
        <div className="confirm-badge">Danger</div>
        <div className="confirm-title">Delete this chat?</div>
        <div className="confirm-copy">
          {confirmDeleteChat.running ? "Its agent is still working. Deleting the chat stops the agent, and Undo does not start it again." : "You can undo this for ten seconds. After that the chat is gone for good."}
        </div>
        <div className="confirm-actions">
          <button type="button" className="secondary-button" onClick={() => setConfirmDeleteChat(null)}>Cancel</button>
          <button
            type="button"
            autoFocus
            className="danger-button"
            onClick={(e) => handleDeleteChat(e, confirmDeleteChat.chatId, confirmDeleteChat.repoRoot)}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}
