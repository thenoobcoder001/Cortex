import { Search, ShieldAlert, SquarePen } from "lucide-react";
import { isMacPlatform, shortcutText } from "../app/shortcuts.js";

function TopRow({ icon: Icon, label, shortcut, onClick }) {
  const keys = shortcutText(shortcut, isMacPlatform());
  return (
    <button type="button" className="side-row" onClick={onClick} aria-keyshortcuts={keys.replace("Ctrl", "Control")}>
      <Icon size={16} aria-hidden="true" />
      <span className="side-row-label">{label}</span>
      <kbd aria-hidden="true">{keys}</kbd>
    </button>
  );
}

// The two things a person starts from anywhere, each with its shortcut, and
// under them the chats that wait for an approval. That row only opens the one
// that has waited longest: approving happens on its card.
export default function SidebarTop({ needsYou, actions }) {
  const [next] = needsYou;
  return (
    <div className="side-top">
      <TopRow icon={SquarePen} label="New chat" shortcut="newChat" onClick={() => actions.newChatHere()} />
      <TopRow icon={Search} label="Search" shortcut="palette" onClick={() => actions.openSearch()} />
      {/* Always there, so a screen reader hears it when the row appears. */}
      <div role="status">
        {next && (
          <button type="button" className="side-row side-needs" onClick={() => actions.openChat(next.chatId, next.repoRoot)} title={`Go to "${next.title}", which waits for your approval`}>
            <ShieldAlert size={16} aria-hidden="true" />
            <span className="side-two">
              <span>Needs you ({needsYou.length})</span>
              <span className="side-sub">{next.title} · {next.project}</span>
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
