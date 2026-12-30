import { useState } from "react";
import { autoSettled } from "../app/chatGroups.js";

const SEEN_KEY = "cortex.settledNoticeSeen";

function wasSeen() {
  try {
    return window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

// Said once, the first time chats settle by themselves: otherwise they seem to
// have vanished from the list.
export default function SettledNotice({ projects, chatsByRepo, onShow }) {
  const [seen, setSeen] = useState(wasSeen);
  const { count, paths } = seen ? { count: 0 } : autoSettled(projects, chatsByRepo);
  if (!count) return null;
  const done = () => {
    setSeen(true);
    try {
      window.localStorage.setItem(SEEN_KEY, "1");
    } catch { /* it is said again next time */ }
  };
  return (
    <div className="side-notice" role="status">
      <p>
        {count === 1 ? "A chat that was quiet for 14 days is" : `${count} chats that were quiet for 14 days are`} now
        under &ldquo;Settled&rdquo; in {paths.length === 1 ? "the project" : "their projects"}. Nothing was deleted, and a new message brings a chat back.
      </p>
      <div>
        <button type="button" onClick={() => { done(); onShow(paths); }}>Show {count === 1 ? "it" : "them"}</button>
        <button type="button" onClick={done}>OK</button>
      </div>
    </div>
  );
}
