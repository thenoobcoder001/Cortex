import { useState } from "react";
import { draftKey } from "../app/drafts.js";
import { normalizeProject } from "../app/utils.js";

// Create / switch / rename / delete chats, including the inline rename and
// delete-confirmation state used by the sidebar.
export default function useChats({
  snapshot,
  setSnapshot,
  setRepoDraft,
  setError,
  postJson,
  activeRepoRoot,
  syncSavedProjects,
  fetchProjectChats,
  setProjectChats,
  setPendingTurns,
  setSendingChatIds,
  closeAllMenus,
  drafts,
  setDraft,
  offerUndo,
}) {
  const [renamingChat, setRenamingChat] = useState(null);
  const [renameChatDraft, setRenameChatDraft] = useState("");
  const [confirmDeleteChat, setConfirmDeleteChat] = useState(null); // { chatId, repoRoot }

  const handleNewChat = async (repoRoot = snapshot?.config?.repoRoot || "") => {
    setError("");
    try {
      const nextSnapshot = await postJson("/api/chats/new", { repoRoot });
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot);
      syncSavedProjects(nextSnapshot.config.repoRoot);
      void fetchProjectChats(nextSnapshot.config.repoRoot).catch(() => {});
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const handleActivateChat = async (chatId, repoRoot = snapshot?.config?.repoRoot || "") => {
    setError("");
    try {
      const nextSnapshot = await postJson("/api/chats/activate", { chatId, repoRoot });
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot);
      syncSavedProjects(nextSnapshot.config.repoRoot);
      void fetchProjectChats(nextSnapshot.config.repoRoot).catch(() => {});
    } catch (nextError) {
      setError(String(nextError?.message || nextError));
    }
  };

  const handleDeleteChat = async (event, chatId, repoRoot = snapshot?.config?.repoRoot || "") => {
    event?.stopPropagation();
    const wasOpen = chatId === snapshot?.config?.activeChatId;
    setConfirmDeleteChat(null);
    setError("");
    try {
      const nextSnapshot = await postJson("/api/chats/delete", { chatId, repoRoot, undo: true });
      setSnapshot(nextSnapshot);
      const typed = drafts[draftKey(repoRoot, chatId)] || "";
      setDraft("", draftKey(repoRoot, chatId));
      setPendingTurns((current) => {
        const next = { ...current };
        delete next[chatId];
        return next;
      });
      setSendingChatIds((current) => current.filter((id) => id !== chatId));
      const normalizedRepoRoot = normalizeProject(repoRoot);
      if (normalizedRepoRoot && normalizedRepoRoot !== activeRepoRoot) {
        setProjectChats((current) => ({
          ...current,
          [normalizedRepoRoot]: (current[normalizedRepoRoot] || []).filter(
            (chat) => chat.chatId !== chatId,
          ),
        }));
      } else {
        void fetchProjectChats(repoRoot).catch(() => {});
      }
      // stopPropagation prevents workspace-shell onClick from clearing open menus/dropdowns.
      // Explicitly close all of them so nothing can block the textarea after delete.
      closeAllMenus();
      offerUndo("Chat deleted", async () => {
        try {
          const restored = await postJson("/api/chats/restore", { chatId, repoRoot });
          setSnapshot(restored);
          if (typed) setDraft(typed, draftKey(repoRoot, chatId));
          void fetchProjectChats(repoRoot).catch(() => {});
          // Back to it, unless another chat has been opened since.
          if (wasOpen && !restored.config.activeChatId) await handleActivateChat(chatId, repoRoot);
        } catch (nextError) {
          setError(String(nextError));
        }
      });
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const handleStartRenameChat = (chat, repoRoot = snapshot?.config?.repoRoot || "") => {
    setRenamingChat({
      chatId: chat.chatId,
      repoRoot: normalizeProject(repoRoot),
    });
    setRenameChatDraft(chat?.title || "Untitled chat");
  };

  const handleCancelRenameChat = () => {
    setRenamingChat(null);
    setRenameChatDraft("");
  };

  const handleSubmitRenameChat = async (chat, repoRoot = snapshot?.config?.repoRoot || "") => {
    const currentTitle = chat?.title || "Untitled chat";
    const trimmedTitle = renameChatDraft.replace(/\s+/g, " ").trim();
    if (!trimmedTitle || trimmedTitle === currentTitle) {
      handleCancelRenameChat();
      return;
    }
    setError("");
    try {
      const nextSnapshot = await postJson("/api/chats/rename", {
        chatId: chat.chatId,
        repoRoot,
        title: trimmedTitle,
      });
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot);

      const normalizedRepoRoot = normalizeProject(repoRoot);
      if (normalizedRepoRoot && normalizedRepoRoot !== activeRepoRoot) {
        setProjectChats((current) => ({
          ...current,
          [normalizedRepoRoot]: (current[normalizedRepoRoot] || []).map((item) =>
            item.chatId === chat.chatId ? { ...item, title: trimmedTitle } : item,
          ),
        }));
      } else {
        void fetchProjectChats(repoRoot).catch(() => {});
      }
      handleCancelRenameChat();
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const handlePinChat = async (chat, pinned, repoRoot) => {
    setError("");
    try {
      setSnapshot(await postJson("/api/chats/pin", { chatId: chat.chatId, repoRoot, pinned }));
      void fetchProjectChats(repoRoot).catch(() => {});
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  // Settle (move out of the main list) or bring back a chat. Nothing is deleted.
  const handleSettleChat = async (chat, settled, repoRoot = snapshot?.config?.repoRoot || "") => {
    setError("");
    try {
      const nextSnapshot = await postJson("/api/chats/settle", {
        chatId: chat.chatId,
        repoRoot,
        settled,
      });
      setSnapshot(nextSnapshot);
      const normalizedRepoRoot = normalizeProject(repoRoot);
      if (normalizedRepoRoot && normalizedRepoRoot !== activeRepoRoot) {
        setProjectChats((current) => ({
          ...current,
          [normalizedRepoRoot]: (current[normalizedRepoRoot] || []).map((item) =>
            item.chatId === chat.chatId ? { ...item, settled, settledAt: settled ? item.settledAt || "" : "" } : item,
          ),
        }));
      }
      void fetchProjectChats(repoRoot).catch(() => {});
      if (settled) offerUndo("Chat settled", () => handleSettleChat(chat, false, repoRoot));
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  return {
    confirmDeleteChat,
    handleSettleChat,
    handleActivateChat,
    handleCancelRenameChat,
    handleDeleteChat,
    handleNewChat,
    handlePinChat,
    handleStartRenameChat,
    handleSubmitRenameChat,
    renameChatDraft,
    renamingChat,
    setConfirmDeleteChat,
    setRenameChatDraft,
  };
}
