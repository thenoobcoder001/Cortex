import { useEffect, useRef, useState } from "react";
import { draftKey, loadDrafts, saveDrafts, withDraft } from "../app/drafts.js";

const SAVE_AFTER_MS = 300;

// The message box of every chat: what is typed stays with its chat when
// another one is opened, and across a reload or restart, until it is sent.
export default function useDrafts({ repoRoot, chatId }) {
  const [drafts, setDrafts] = useState(loadDrafts);
  const activeKey = draftKey(repoRoot, chatId);
  const activeKeyRef = useRef(activeKey);
  const latest = useRef(drafts);

  useEffect(() => {
    activeKeyRef.current = activeKey;
  }, [activeKey]);

  useEffect(() => {
    if (latest.current === drafts) return undefined;
    latest.current = drafts;
    const timer = window.setTimeout(() => saveDrafts(drafts), SAVE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [drafts]);

  useEffect(() => {
    const save = () => saveDrafts(latest.current);
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);

  // `key` for a chat that may not be the open one by now; see draftKey.
  const setDraft = (next, key = activeKeyRef.current) => setDrafts((current) => withDraft(current, key, next));

  return {
    activeKey,
    draft: drafts[activeKey] || "",
    drafts,
    setDraft,
    clearDrafts: () => setDrafts({}),
    // Typed in a new chat's box while the chat was being made: it goes along.
    moveDraft: (from, to) => setDrafts((current) => (current[from] ? withDraft(withDraft(current, from, ""), to, (text) => text + current[from]) : current)),
  };
}
