import { memo, useMemo, useState } from "react";
import { ChevronRight, Folder, FolderPlus, MoreHorizontal, SquarePen, Trash2 } from "lucide-react";
import ChatRow from "./ChatRow.jsx";
import SettledNotice from "./SettledNotice.jsx";
import SidebarFooter from "./SidebarFooter.jsx";
import SidebarMenu from "./SidebarMenu.jsx";
import SidebarTop from "./SidebarTop.jsx";
import { splitSettledChats } from "../app/chatGroups.js";
import { pinnedChats, previewChats } from "../app/sidebarLists.js";
import { normalizeProject } from "../app/utils.js";

function flipped(set, value) {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

// Left sidebar: what to start, what waits for the person, pinned chats, then the projects with their chats. Settled
// chats sit in a folded group per project.
// Memoised: typing a message must not redraw it, so `actions` never changes.
export default memo(function ProjectSidebar({
  activeChatId,
  activeRepoRoot,
  savedProjects,
  expandedRepos,
  chatsByRepo,
  needsYou,
  runningChatIds,
  sendingChatIds,
  waitingChatIds,
  renamingChat,
  renameChatDraft,
  missingProjects,
  undoNotice,
  hidden,
  actions,
}) {
  // Projects whose Settled group is open. Not persisted.
  const [openSettled, setOpenSettled] = useState(() => new Set());
  const [openLong, setOpenLong] = useState(() => new Set()); // projects showing every chat
  const [menu, setMenu] = useState(null); // { chat, projectPath, left, top }
  const rowActions = useMemo(() => ({ ...actions, openChatMenu: setMenu }), [actions]);
  const busy = useMemo(() => new Set([...runningChatIds, ...sendingChatIds]), [runningChatIds, sendingChatIds]);

  const pinned = useMemo(() => pinnedChats(savedProjects, chatsByRepo), [savedProjects, chatsByRepo]);

  const renderRow = (chat, projectPath, projectName = "") => {
    const status = waitingChatIds.includes(chat.chatId) ? "approval"
      : busy.has(chat.chatId) ? "running"
        : chat.interrupted ? "interrupted" : "";
    const renaming = renamingChat?.chatId === chat.chatId && renamingChat?.repoRoot === normalizeProject(projectPath);
    return (
      <ChatRow
        key={chat.chatId}
        chat={chat}
        projectPath={projectPath}
        projectName={projectName}
        active={chat.chatId === activeChatId && normalizeProject(projectPath) === activeRepoRoot}
        status={status}
        menuOpen={menu?.chat.chatId === chat.chatId}
        renameDraft={renaming ? renameChatDraft : null}
        actions={rowActions}
      />
    );
  };

  const renderChats = (project) => {
    const path = project.path;
    const chats = chatsByRepo[normalizeProject(path)] || [];
    const { open, settled, activeIsSettled } = splitSettledChats(chats.filter((chat) => !chat.pinned), normalizeProject(path) === activeRepoRoot ? activeChatId : "");
    const long = previewChats(open, { keepIds: [activeChatId, ...busy, ...waitingChatIds] });
    const showAll = openLong.has(path);
    // The open chat stays visible: if it is settled, its group is shown open.
    const showSettled = activeIsSettled || openSettled.has(path);
    return (
      <div className="project-detail-list">
        {chats.length === 0 && <div className="rail-empty">No chats yet.</div>}
        {(showAll ? open : long.shown).map((chat) => renderRow(chat, path))}
        {long.hidden > 0 && (
          <button type="button" className="side-more" aria-expanded={showAll} onClick={() => setOpenLong((current) => flipped(current, path))}>
            {showAll ? "Show less" : `Show ${long.hidden} more`}
          </button>
        )}
        {settled.length > 0 && (
          <button
            type="button"
            className="chat-settled-toggle"
            aria-expanded={showSettled}
            onClick={() => { if (!activeIsSettled) setOpenSettled((current) => flipped(current, path)); }}
            title={activeIsSettled ? "The open chat is settled, so this group stays open" : `${showSettled ? "Hide" : "Show"} settled chats. A chat quiet for 14 days settles by itself.`}
          >
            <ChevronRight size={13} className={showSettled ? "chat-settled-chevron expanded" : "chat-settled-chevron"} aria-hidden="true" />
            <span>Settled ({settled.length})</span>
          </button>
        )}
        {showSettled && settled.map((chat) => renderRow(chat, path))}
      </div>
    );
  };

  const renderProject = (project) => {
    const missing = missingProjects.has(project.path);
    const isOpen = normalizeProject(project.path) === activeRepoRoot;
    const expanded = expandedRepos.has(project.path);
    return (
      <div key={project.path} className="project-group">
        <div className={["project-item", isOpen && "active", missing && "missing"].filter(Boolean).join(" ")}>
          <button
            type="button"
            className="project-main"
            aria-expanded={expanded}
            // Clicking another project opens it (and shows its chats);
            // clicking the open one just folds or unfolds its chats.
            onClick={() => actions.clickProject(project.path, { isOpen, missing, expanded })}
            title={missing ? `Folder not found: ${project.path}` : project.path}
          >
            <span className="project-name">
              <Folder size={15} className="project-folder-icon" aria-hidden="true" />
              <span className="chat-truncate">{project.name}</span>
              <ChevronRight size={14} className={expanded ? "project-disclosure expanded" : "project-disclosure"} aria-hidden="true" />
            </span>
            {missing && <span className="project-missing-label">Folder not found</span>}
          </button>
          <div className="project-actions">
            {missing ? (
              <button type="button" className="project-action-btn project-remove-btn" onClick={() => actions.removeProject(project.path)} title="Remove from the list (nothing on disk is touched)" aria-label={`Remove ${project.name} from the list`}>
                <Trash2 size={15} />
              </button>
            ) : (
              <button type="button" className="project-action-btn" onClick={() => actions.newChatIn(project.path)} title={`New chat in ${project.name}`} aria-label={`New chat in ${project.name}`}>
                <SquarePen size={15} />
              </button>
            )}
            <button type="button" className="project-menu-trigger" onClick={(event) => actions.openProjectMenu(event, project.path)} title="Project options" aria-label={`Options for ${project.name}`} aria-haspopup="menu">
              <MoreHorizontal size={16} />
            </button>
          </div>
        </div>
        {expanded && renderChats(project)}
      </div>
    );
  };

  return (
    <aside className="sidebar" aria-label="Chats and projects" inert={hidden}>
      <SidebarTop needsYou={needsYou} actions={actions} />
      <div className="side-scroll">
        {pinned.length > 0 && (
          <section className="side-shelf" aria-label="Pinned chats">
            <h2 className="side-heading">Pinned</h2>
            {pinned.map(({ chat, project }) => renderRow(chat, project.path, project.name))}
          </section>
        )}
        <section className="side-shelf" aria-label="Projects">
          <h2 className="side-heading">
            Projects
            <button type="button" className="project-add" onClick={() => actions.addProject()} title="Add project" aria-label="Add project"><FolderPlus size={15} /></button>
          </h2>
          {savedProjects.length === 0 && <div className="rail-empty">Add a folder or project to start exploring files.</div>}
          {savedProjects.map(renderProject)}
        </section>
      </div>
      <SettledNotice
        projects={savedProjects}
        chatsByRepo={chatsByRepo}
        onShow={(paths) => {
          actions.expandProjects(paths);
          setOpenSettled((current) => new Set([...current, ...paths]));
        }}
      />
      <SidebarFooter onOpenSettings={actions.openSettings} onOpenAudit={actions.openAudit} chatsRunning={runningChatIds.length > 0} undoNotice={undoNotice} actions={actions} />
      {menu && (
        <SidebarMenu
          label={`Options for ${menu.chat.title || "Untitled chat"}`}
          left={menu.left}
          top={menu.top}
          onClose={() => setMenu(null)}
          items={[
            { label: menu.chat.pinned ? "Unpin" : "Pin", run: () => actions.pinChat(menu.chat, !menu.chat.pinned, menu.projectPath) },
            { label: "Rename", run: () => actions.startRename(menu.chat, menu.projectPath) },
            { label: "Delete", danger: true, run: () => actions.askDelete(menu.chat, menu.projectPath) },
          ]}
        />
      )}
    </aside>
  );
});
