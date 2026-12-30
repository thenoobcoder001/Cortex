import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import SettingsPage from "./SettingsPage.jsx";
import AuditPage from "./AuditPage.jsx";
import { postJson as postJsonTo } from "./app/api.js";
import { PROMPT_PRESETS } from "./app/constants.js";
import { buildPaletteCommands } from "./app/paletteCommands.js";
import { needsYouChats } from "./app/sidebarLists.js";
import { buildDisplayMessages, followAfterScroll, normalizeProject, projectLabel, saveSavedProjects } from "./app/utils.js";
import AppNavbar from "./components/AppNavbar.jsx";
import BootScreen from "./components/BootScreen.jsx";
import ApprovalPanel from "./components/ApprovalPanel.jsx";
import CommandPalette from "./components/CommandPalette.jsx";
import { parseTypedCommand, runAppCommand } from "./app/voiceCommands.js";
import { topBar } from "./app/topBar.js";
import ChatErrorBoundary from "./components/ChatErrorBoundary.jsx";
import ComposerPanel from "./components/ComposerPanel.jsx";
import ConfirmDeleteChatDialog from "./components/ConfirmDeleteChatDialog.jsx";
import ConversationSection from "./components/ConversationSection.jsx";
import { ProjectFolder } from "./components/MarkdownMessage.jsx";
import DiffPanel from "./components/DiffPanel.jsx";
import useDiffPanel from "./hooks/useDiffPanel.js";
import PairingRequestsBanner from "./components/PairingRequestsBanner.jsx";
import PhoneProjectsBanner from "./components/PhoneProjectsBanner.jsx";
import PlanCard from "./components/PlanCard.jsx";
import ProjectContextMenu from "./components/ProjectContextMenu.jsx";
import ProjectSidebar from "./components/ProjectSidebar.jsx";
import ResourceDashboard from "./components/ResourceDashboard.jsx";
import TerminalPanelSection from "./components/TerminalPanelSection.jsx";
import DictationBar from "./components/DictationBar.jsx";
import VoiceBar, { VoiceAwayBar } from "./components/VoiceBar.jsx";
import useBackendStatus from "./hooks/useBackendStatus.js";
import useBootSplash from "./hooks/useBootSplash.js";
import useChats from "./hooks/useChats.js";
import useDisplayPrefs from "./hooks/useDisplayPrefs.js";
import useKeyboardShortcuts from "./hooks/useKeyboardShortcuts.js";
import useMenus from "./hooks/useMenus.js";
import useModelGroups from "./hooks/useModelGroups.js";
import usePairingRequests from "./hooks/usePairingRequests.js";
import useProjects from "./hooks/useProjects.js";
import { useSettingsActions, useSettingsDrafts } from "./hooks/useSettings.js";
import useApprovals from "./hooks/useApprovals.js";
import useUndo from "./hooks/useUndo.js";
import useStreamingSend from "./hooks/useStreamingSend.js";
import useTerminal from "./hooks/useTerminal.js";
import useDictation from "./hooks/useDictation.js";
import useStable from "./hooks/useStable.js";
import useStableActions from "./hooks/useStableActions.js";
import useVoiceCall from "./hooks/useVoiceCall.js";

// Matches the stylesheet breakpoint where the sidebar becomes a drawer.
const NARROW_WINDOW_QUERY = "(max-width: 1040px)";

export default function App() {
  const scrollRef = useRef(null);
  const [backendUrl, setBackendUrl] = useState("");
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState("");
  const [repoDraft, setRepoDraft] = useState("");
  const [currentScreen, setCurrentScreen] = useState("chat");
  // Audit entry to scroll to when the audit page opens from a chat step.
  const [auditFocusSeq, setAuditFocusSeq] = useState(null);
  // On a narrow window the sidebar is a drawer over the chat: closed until asked for.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => window.matchMedia(NARROW_WINDOW_QUERY).matches);
  useEffect(() => {
    const narrow = window.matchMedia(NARROW_WINDOW_QUERY);
    const sync = (event) => setSidebarCollapsed(event.matches);
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState("general");

  const postJson = (path, payload) => postJsonTo(backendUrl, path, payload);

  const displayPrefs = useDisplayPrefs();
  const { resolvedTheme, showResourceDashboard, uiPrefs } = displayPrefs;
  const boot = useBootSplash({ snapshot, error });

  const projects = useProjects({ backendUrl, snapshot });
  const { activeRepoRoot, fetchProjectChats, savedProjects, setSavedProjects, syncSavedProjects } = projects;

  const settingsDrafts = useSettingsDrafts({ snapshot });

  const { activeModelParent, modelGroups, modelGroupStates } = useModelGroups(snapshot);
  const menus = useMenus({ activeModelParent, modelGroups, modelGroupStates });
  const { closeAllMenus, projectMenuPath, setEditorMenuOpen, setHeaderMoreOpen, setProjectMenuPath } = menus;

  const pairing = usePairingRequests({ backendUrl, postJson, setError });

  const terminal = useTerminal({ backendUrl, snapshot, postJson, setError });
  const { terminalPanelOpen, terminalViewMode } = terminal;

  const typedQuestionRef = useRef(null);
  const approvals = useApprovals({ snapshot, postJson, setError });

  const streaming = useStreamingSend({
    backendUrl,
    snapshot,
    setSnapshot,
    setRepoDraft,
    setError,
    postJson,
    syncSavedProjects,
    fetchProjectChats,
    terminal,
    onStreamEvent: (event) => {
      approvals.handleApprovalEvent(event);
      voice.follow(event);
    },
    runTypedCommand: (text) => typedCommand(text),
  });
  const { activePendingTurn, sendingChatIds, setDraft, setPendingTurns, setSendingChatIds } = streaming;

  // Memoised so the fallback [] keeps one identity between renders.
  const runningChatIds = useMemo(() => snapshot?.runningChatIds || [], [snapshot?.runningChatIds]);
  const interruptedRuns = useMemo(() => snapshot?.interruptedRuns || [], [snapshot?.interruptedRuns]);

  const { applyDesktopConfig, refreshStatus } = useBackendStatus({
    backendUrl,
    setBackendUrl,
    setSnapshot,
    setRepoDraft,
    setError,
    setRemoteAccessEnabledDraft: settingsDrafts.setRemoteAccessEnabledDraft,
    setRemoteAccessUrls: settingsDrafts.setRemoteAccessUrls,
    syncSavedProjects,
    fetchProjectChats,
    refreshPairingRequests: pairing.refreshPairingRequests,
    runningChatIds,
    sendingChatIds,
    showResources: showResourceDashboard,
  });

  const interruptedRunByChat = useMemo(
    () =>
      new Map(
        interruptedRuns
          .filter((run) => run?.chatId)
          .map((run) => [run.chatId, run]),
      ),
    [interruptedRuns],
  );
  const activeInterruptedRun = useMemo(
    () => interruptedRunByChat.get(snapshot?.config?.activeChatId || "") || null,
    [interruptedRunByChat, snapshot?.config?.activeChatId],
  );
  const activeChatRunning = useMemo(
    () => runningChatIds.includes(snapshot?.config?.activeChatId || ""),
    [runningChatIds, snapshot?.config?.activeChatId],
  );

  const activeChatId = snapshot?.config?.activeChatId || "";
  const bar = topBar({
    pairing: pairing.pendingPairingDevices.length > 0,
    error,
    unsaved: snapshot?.unsavedChatIds?.includes(activeChatId),
    auditProblem: snapshot?.auditProblem,
    phoneProjects: pairing.phoneProjects.length > 0,
    interrupted: activeInterruptedRun,
  });
  const needsYou = useMemo(
    () => needsYouChats(approvals.pending, projects.chatsByRepo, activeChatId),
    [activeChatId, approvals.pending, projects.chatsByRepo],
  );
  // Hermes can't ask for approval, so Supervised can't hold it back.
  const voiceCanSupervise = !String(snapshot?.config?.model || "").startsWith("hermes:");
  const voiceSupervised = uiPrefs.voiceAccess === "supervised" && voiceCanSupervise;
  const voice = useVoiceCall({
    postJson,
    sendMessage: streaming.sendMessage,
    addToWork: streaming.addToWork,
    stopChat: streaming.stopChat,
    app: () => voiceApp(),
    context: {
      chatId: activeChatId,
      repoRoot: snapshot?.config?.repoRoot || "",
      isBusy: (chatId) => runningChatIds.includes(chatId) || sendingChatIds.includes(chatId),
      isWaiting: (chatId) => approvals.waitingChatIds.includes(chatId),
      // Settings and Audit hide the transcript, so don't listen there.
      visible: currentScreen === "chat",
      supervised: voiceSupervised,
      // For a chat that need not be the open one, whose agent may be another.
      superviseWork: uiPrefs.voiceAccess === "supervised",
      caution: uiPrefs.voiceAccess === "supervised" && !voiceCanSupervise ? "Hermes can't ask before it acts, so check this first." : "",
      autoSend: uiPrefs.voiceAutoSend,
      replies: uiPrefs.voiceReplies,
      interrupt: uiPrefs.voiceInterrupt,
      updates: uiPrefs.voiceUpdates,
      voiceName: uiPrefs.voiceName,
      voiceRate: uiPrefs.voiceRate,
      voiceQuality: uiPrefs.voiceQuality,
      microphone: uiPrefs.microphone,
    },
  });
  const dictation = useDictation({
    postJson,
    repoRoot: snapshot?.config?.repoRoot || "",
    visible: currentScreen === "chat",
    draftKey: streaming.activeDraftKey,
    setDraft,
    send: streaming.handleSend,
    microphone: uiPrefs.microphone,
  });
  // Starts the agent while the user is still writing or picking up the call.
  const getAgentReady = (extra = {}) => {
    const config = snapshot?.config;
    if (!config?.repoRoot || !config.keepAgentsReady) return;
    void postJson("/api/chat/warm", { chatId: config.activeChatId || null, repoRoot: config.repoRoot, model: config.model, permissionMode: config.permissionMode, ...extra }).catch(() => {});
  };
  // Every Stop button: a call goes quiet with it, not when the agent has ended.
  const stopAgent = () => {
    voice.quiet(snapshot?.config?.activeChatId || "");
    return streaming.handleInterruptChat();
  };
  // One use of the microphone at a time.
  const startVoiceCall = async () => {
    getAgentReady({ superviseTurn: voiceSupervised });
    await dictation.stop();
    return voice.start();
  };
  const toggleDictation = () => {
    if (voice.active) return undefined;
    return dictation.active ? dictation.stop() : dictation.start();
  };

  const activeModelId = snapshot?.config?.model || "";
  const activeModelShort = activeModelId.replace(/^codex:|^agy:|^claude:|^hermes:/, "");
  const activePlan = snapshot?.activePlan || null;

  const diffPanel = useDiffPanel({
    activeChatId: snapshot?.config?.activeChatId || "",
    repoRoot: snapshot?.config?.repoRoot || "",
  });

  const displayMessages = useMemo(
    () => buildDisplayMessages(snapshot?.messages, activePendingTurn),
    [activePendingTurn, snapshot?.messages],
  );

  // Follow new text while the reader is at the bottom. Scrolling up to read
  // stops that; scrolling back down, sending or switching chats starts it again.
  const followRef = useRef(true);
  const lastTopRef = useRef(0);
  const hasSnapshot = Boolean(snapshot);
  const sending = Boolean(activePendingTurn?.running);
  useLayoutEffect(() => {
    followRef.current = true;
  }, [activeChatId, currentScreen]);
  useLayoutEffect(() => {
    if (sending) followRef.current = true;
  }, [sending]);
  const handleConversationScroll = useStable(() => {
    const node = scrollRef.current;
    if (!node) return;
    const next = followAfterScroll({ follow: followRef.current, top: lastTopRef.current }, node);
    followRef.current = next.follow;
    lastTopRef.current = next.top;
  });
  useLayoutEffect(() => {
    if (scrollRef.current && followRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [displayMessages, activeChatId, currentScreen]);
  // The approval card, voice bar, terminal and a growing message box all make
  // the chat shorter: keep its last line in view.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => {
      if (followRef.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [currentScreen, hasSnapshot]);

  const handleConfigUpdate = async (patch) => {
    setError("");
    try {
      const nextSnapshot = await postJson("/api/config", patch);
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot);
      syncSavedProjects(nextSnapshot.config.repoRoot);
      void fetchProjectChats(nextSnapshot.config.repoRoot).catch(() => {});
      return nextSnapshot;
    } catch (nextError) {
      setError(String(nextError));
      throw nextError;
    }
  };

  const settingsActions = useSettingsActions({
    drafts: settingsDrafts,
    snapshot,
    setSnapshot,
    backendUrl,
    repoDraft,
    setRepoDraft,
    setError,
    postJson,
    handleConfigUpdate,
    applyDesktopConfig,
    refreshStatus,
    savedProjects,
    onCacheCleared: () => {
      setSavedProjects([]);
      projects.setProjectChats({});
      setPendingTurns({});
      setSendingChatIds([]);
      streaming.clearDrafts();
      setCurrentScreen("chat");
    },
  });

  const undo = useUndo();
  const chats = useChats({
    snapshot,
    setSnapshot,
    setRepoDraft,
    setError,
    postJson,
    activeRepoRoot,
    syncSavedProjects,
    fetchProjectChats,
    setProjectChats: projects.setProjectChats,
    setPendingTurns,
    setSendingChatIds,
    closeAllMenus,
    drafts: streaming.drafts,
    setDraft,
    offerUndo: undo.offer,
  });

  const handlePermissionModeChange = async (permissionMode) => {
    setError("");
    try {
      const nextSnapshot = await postJson("/api/chats/preferences", {
        chatId: snapshot?.config?.activeChatId || null,
        repoRoot: snapshot?.config?.repoRoot || "",
        permissionMode,
      });
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot);
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const handleSaveAgain = async () => {
    setError("");
    try {
      setSnapshot(await postJson("/api/chats/save-again", { chatId: activeChatId, repoRoot: snapshot?.config?.repoRoot || "" }));
    } catch (nextError) {
      setError(String(nextError?.message || nextError));
    }
  };

  const handlePromptPresetChange = async (promptPreset) => {
    await handleConfigUpdate({ promptPreset });
  };

  const handleOpenInEditor = async (editorId) => {
    const repoRoot = snapshot?.config?.repoRoot || "";
    if (!repoRoot) {
      setError("Select a project folder first.");
      setEditorMenuOpen(false);
      return;
    }
    setError("");
    try {
      await window.desktopApi?.openInEditor?.(editorId, repoRoot);
      setEditorMenuOpen(false);
    } catch (nextError) {
      setError(String(nextError));
      setEditorMenuOpen(false);
    }
  };

  const copyText = useStable(async (text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (nextError) {
      setError(String(nextError));
    }
  });
  const openAuditEntry = useStable((seq) => {
    setAuditFocusSeq(seq);
    setCurrentScreen("audit");
  });
  const pickStarter = useStable((prompt) => {
    setDraft(prompt);
    window.requestAnimationFrame(() => document.querySelector(".composer-panel textarea")?.focus());
  });

  const handleOpenLocalFile = async (filePath) => {
    setError("");
    try {
      await window.desktopApi?.openFile?.(filePath);
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const handleContinueWithPlan = async () => {
    if (!activePlan) {
      return;
    }
    const prompt = [
      `Continue by executing the approved plan from: ${activePlan.path}`,
      "",
      activePlan.content,
    ].join("\n");
    setDraft(prompt);
    if ((snapshot?.config?.promptPreset || "") !== "code") {
      await handleConfigUpdate({ promptPreset: "code" });
    }
  };

  const handleCopyWorkspacePath = async (repoRoot = snapshot?.config?.repoRoot || "") => {
    const normalizedRepoRoot = normalizeProject(repoRoot);
    if (!normalizedRepoRoot) {
      return;
    }
    setProjectMenuPath("");
    setHeaderMoreOpen(false);
    await copyText(normalizedRepoRoot, "Workspace path copied");
  };

  const handlePickRepo = async () => {
    const picked = await window.desktopApi?.pickRepoDirectory?.();
    if (!picked) return;
    setProjectMenuPath("");
    setRepoDraft(picked);
    syncSavedProjects(picked);
    await handleConfigUpdate({ repoRoot: picked });
  };

  const handleOpenSavedProject = async (repoRoot) => {
    if (!repoRoot || repoRoot === snapshot?.config?.repoRoot) {
      setProjectMenuPath("");
      return;
    }
    setProjectMenuPath("");
    setRepoDraft(repoRoot);
    await handleConfigUpdate({ repoRoot });
  };

  const handleRemoveSavedProject = async (repoRoot) => {
    const nextProjects = savedProjects.filter((project) => project.path !== repoRoot);
    saveSavedProjects(nextProjects);
    setSavedProjects(nextProjects);
    setProjectMenuPath("");

    // Removing the open project switches to another one whose folder exists.
    const fallback = nextProjects.find((project) => !projects.missingProjects.has(project.path));
    if (repoRoot === snapshot?.config?.repoRoot && fallback) {
      await handleConfigUpdate({ repoRoot: fallback.path });
    }
  };

  // ── Command palette + keyboard shortcuts ──────────────────────────────
  const focusComposer = () =>
    window.requestAnimationFrame(() => document.querySelector(".composer-panel textarea")?.focus());
  const openSettings = (section = "general") => {
    setSettingsSection(section);
    setCurrentScreen("settings");
  };
  const appActions = {
    newChat: async () => {
      setCurrentScreen("chat");
      await chats.handleNewChat();
      focusComposer();
    },
    toggleSidebar: () => {
      setCurrentScreen("chat");
      setSidebarCollapsed((collapsed) => !collapsed);
    },
    toggleTerminal: () => {
      setCurrentScreen("chat");
      return terminal.handleToggleTerminal();
    },
    openSettings,
    openAudit: () => setCurrentScreen("audit"),
    pickProject: handlePickRepo,
    activateChat: async (chatId, repoRoot) => {
      setCurrentScreen("chat");
      await chats.handleActivateChat(chatId, repoRoot);
    },
    openProject: (repoRoot) => {
      setCurrentScreen("chat");
      return handleOpenSavedProject(repoRoot);
    },
    setModel: (model) => handleConfigUpdate({ model }).catch(() => {}),
    setTheme: displayPrefs.setThemeMode,
    openInEditor: handleOpenInEditor,
    toggleVoiceCall: () => {
      setCurrentScreen("chat");
      return voice.active ? voice.end() : startVoiceCall();
    },
    toggleDictation: () => {
      setCurrentScreen("chat");
      return toggleDictation();
    },
  };
  // On a narrow window the sidebar is a drawer: put it away once a chat is picked.
  const closeDrawer = () => {
    if (window.matchMedia(NARROW_WINDOW_QUERY).matches) setSidebarCollapsed(true);
  };
  const sidebarActions = useStableActions({
    newChatHere: () => {
      closeDrawer();
      return appActions.newChat();
    },
    newChatIn: async (repoRoot) => {
      closeDrawer();
      await chats.handleNewChat(repoRoot);
      focusComposer();
    },
    openSearch: () => togglePalette(),
    openChat: (chatId, repoRoot) => {
      closeDrawer();
      return chats.handleActivateChat(chatId, repoRoot);
    },
    clickProject: (repoRoot, { isOpen, missing, expanded }) => {
      if (!isOpen && !missing) {
        void handleOpenSavedProject(repoRoot);
        if (expanded) return;
      }
      projects.toggleRepo(repoRoot);
    },
    expandProjects: projects.expandRepos,
    addProject: handlePickRepo,
    removeProject: handleRemoveSavedProject,
    openProjectMenu: menus.handleOpenMenu,
    settleChat: chats.handleSettleChat,
    pinChat: chats.handlePinChat,
    startRename: chats.handleStartRenameChat,
    setRenameDraft: chats.setRenameChatDraft,
    submitRename: chats.handleSubmitRenameChat,
    cancelRename: chats.handleCancelRenameChat,
    askDelete: (chat, repoRoot) => {
      const running = runningChatIds.includes(chat.chatId) || sendingChatIds.includes(chat.chatId);
      if (running || uiPrefs.confirmChatDelete) chats.setConfirmDeleteChat({ chatId: chat.chatId, repoRoot, running });
      else void chats.handleDeleteChat(null, chat.chatId, repoRoot);
    },
    undo: undo.undo,
    holdUndo: undo.hold,
    openSettings: () => openSettings(),
    openAudit: appActions.openAudit,
  });
  const searchMessages = useStable(async (query) =>
    (await postJson("/api/chats/search", { query, repoRoots: savedProjects.map((project) => project.path) })).chats);
  // A click on a Windows notice opens the chat it is about.
  const openChat = useStable(({ chatId, repoRoot }) => void appActions.activateChat(chatId, repoRoot));
  const openFoundChat = useStable((chatId, repoRoot) => appActions.activateChat(chatId, repoRoot));
  useEffect(() => window.desktopApi?.onOpenChat?.(openChat), [openChat]);
  const letGoOfMicrophone = useStable(() => {
    voice.end();
    void dictation.stop();
  });
  useEffect(() => window.desktopApi?.onToTray?.(letGoOfMicrophone), [letGoOfMicrophone]);
  const addProjects = (paths) => paths.forEach((path) => syncSavedProjects(path));
  // What can be done by voice during a call.
  const voiceApp = () => ({
    projects: savedProjects,
    models: (snapshot?.models || []).filter((model) => modelGroupStates.get(model.group)?.connected !== false),
    model: snapshot?.config?.model,
    addProjects,
    openProject: appActions.openProject,
    newChat: appActions.newChat,
    setModel: (model) => handleConfigUpdate({ model }),
    openSettings: () => openSettings(),
    openAudit: appActions.openAudit,
    setTerminal: (show) => (terminal.terminalPanelOpen === show ? undefined : terminal.handleToggleTerminal()),
    setSidebar: (show) => setSidebarCollapsed(!show),
  });
  const typedCommand = async (text) => {
    const command = parseTypedCommand(text, typedQuestionRef.current);
    typedQuestionRef.current = null;
    if (!command) return "";
    try {
      const result = await runAppCommand(command, {
        ...voiceApp(),
        importable: async () => (await postJson("/api/projects/importable", {})).folders,
        findProjects: async (names) => (await postJson("/api/projects/find", { names })).found,
      });
      typedQuestionRef.current = result?.asking || null;
      return result?.say || "";
    } catch {
      return "";
    }
  };
  const togglePalette = () => {
    if (!paletteOpen) {
      // Load chat lists for projects the sidebar hasn't fetched yet.
      savedProjects.forEach((project) => {
        if (normalizeProject(project.path) !== activeRepoRoot) void fetchProjectChats(project.path).catch(() => {});
      });
      closeAllMenus();
    }
    setPaletteOpen(!paletteOpen);
  };
  useKeyboardShortcuts(
    {
      palette: togglePalette,
      dictate: () => void appActions.toggleDictation(),
      voiceCall: () => void appActions.toggleVoiceCall(),
      newChat: () => void appActions.newChat(),
      toggleSidebar: appActions.toggleSidebar,
      toggleTerminal: () => void appActions.toggleTerminal(),
      settings: () => openSettings(),
      ...(undo.notice ? { undo: () => void undo.undo() } : {}),
      escape: () => {
        if (paletteOpen) return;
        closeAllMenus();
        void dictation.stop();
      },
    },
    { enabled: Boolean(snapshot) },
  );
  const paletteItems = paletteOpen
    ? buildPaletteCommands({
      activeChatId: snapshot?.config?.activeChatId || "",
      activeRepoRoot,
      activeModelId,
      voiceActive: voice.active,
      dictating: dictation.active,
      themeMode: displayPrefs.themeMode,
      projects: savedProjects,
      chatsForProject: projects.chatsForProject,
      models: snapshot?.models || [],
      isModelGroupConnected: (group) => modelGroupStates.get(group)?.connected !== false,
      actions: appActions,
    })
    : [];
  const palette = <CommandPalette open={paletteOpen} items={paletteItems} onClose={() => setPaletteOpen(false)} searchMessages={searchMessages} onOpenChat={openFoundChat} />;

  if (!snapshot) {
    return (
      <BootScreen
        appVersion={boot.appVersion}
        bootHeadline={boot.bootHeadline}
        bootMessage={boot.bootMessage}
        bootStatusText={boot.bootStatusText}
        error={error}
        snapshot={snapshot}
      />
    );
  }

  const callElsewhere = <VoiceAwayBar voice={voice} onBack={() => setCurrentScreen("chat")} onStopAgent={stopAgent} />;

  if (currentScreen === "settings") {
    return (
      <>
      <SettingsPage
        error={error}
        networkSettingsSaving={settingsDrafts.networkSettingsSaving}
        onBack={() => setCurrentScreen("chat")}
        onSave={settingsActions.handleSaveSettings}
        repoDraft={repoDraft}
        setRepoDraft={setRepoDraft}
        onPickRepo={handlePickRepo}
        promptPresets={PROMPT_PRESETS}
        settingsPromptPreset={settingsDrafts.settingsPromptPreset}
        setSettingsPromptPreset={settingsDrafts.setSettingsPromptPreset}
        activeRepoRoot={activeRepoRoot}
        assistantMemoryDraft={settingsDrafts.assistantMemoryDraft}
        setAssistantMemoryDraft={settingsDrafts.setAssistantMemoryDraft}
        contextCarryMessagesDraft={settingsDrafts.contextCarryMessagesDraft}
        setContextCarryMessagesDraft={settingsDrafts.setContextCarryMessagesDraft}
        themeMode={displayPrefs.themeMode}
        setThemeMode={displayPrefs.setThemeMode}
        resolvedTheme={resolvedTheme}
        showResourceDashboard={showResourceDashboard}
        setShowResourceDashboard={displayPrefs.setShowResourceDashboard}
        uiPrefs={uiPrefs}
        updateUiPref={displayPrefs.updateUiPref}
        onRestoreDisplayDefaults={displayPrefs.restoreDisplayDefaults}
        config={snapshot.config}
        updateConfig={(patch) => handleConfigUpdate(patch).catch(() => {})}
        remoteAccessEnabledDraft={settingsDrafts.remoteAccessEnabledDraft}
        setRemoteAccessEnabledDraft={settingsDrafts.setRemoteAccessEnabledDraft}
        remoteAccessUrls={settingsDrafts.remoteAccessUrls}
        providers={snapshot.providers}
        providerTestState={settingsDrafts.providerTestState}
        onTestProvider={settingsActions.handleTestProvider}
        showClearCacheConfirm={settingsDrafts.showClearCacheConfirm}
        setShowClearCacheConfirm={settingsDrafts.setShowClearCacheConfirm}
        onClearCache={settingsActions.handleClearCache}
        showDeleteSettingsConfirm={settingsDrafts.showDeleteSettingsConfirm}
        setShowDeleteSettingsConfirm={settingsDrafts.setShowDeleteSettingsConfirm}
        onDeleteSettingsFile={settingsActions.handleDeleteSettingsFile}
        configPath={snapshot?.config?.configPath || ""}
        backendUrl={backendUrl}
        savedProjects={savedProjects}
        onAddProjects={addProjects}
        activeSection={settingsSection}
        onSectionChange={setSettingsSection}
      />
      {callElsewhere}
      {palette}
      </>
    );
  }

  if (currentScreen === "audit") {
    return (
      <>
      <AuditPage
        backendUrl={backendUrl}
        repoRoot={snapshot.config.repoRoot}
        focusSeq={auditFocusSeq}
        onBack={() => {
          setAuditFocusSeq(null);
          setCurrentScreen("chat");
        }}
      />
      {callElsewhere}
      {palette}
      </>
    );
  }

  const workspaceShellStyle = {
    ...(resolvedTheme === "light" ? { "--sidebar-bg": "#f8f8f8" } : {}),
  };

  return (
    <>
      <div
        className={`workspace-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
        data-theme={resolvedTheme}
        style={workspaceShellStyle}
        onClick={closeAllMenus}
      >
        <AppNavbar
          snapshot={snapshot}
          activeModelId={activeModelId}
          activeModelShort={activeModelShort}
          activeChatRunning={activeChatRunning}
          sidebarCollapsed={sidebarCollapsed}
          setSidebarCollapsed={setSidebarCollapsed}
          headerInfoOpen={menus.headerInfoOpen}
          setHeaderInfoOpen={menus.setHeaderInfoOpen}
          headerMoreOpen={menus.headerMoreOpen}
          setHeaderMoreOpen={setHeaderMoreOpen}
          editorMenuOpen={menus.editorMenuOpen}
          setEditorMenuOpen={setEditorMenuOpen}
          terminalPanelOpen={terminalPanelOpen}
          setCurrentScreen={setCurrentScreen}
          needsYou={needsYou}
          handleActivateChat={chats.handleActivateChat}
          handleToggleTerminal={terminal.handleToggleTerminal}
          handleOpenInEditor={handleOpenInEditor}
          handleNewChat={chats.handleNewChat}
          handleInterruptChat={stopAgent}
          handleCopyWorkspacePath={handleCopyWorkspacePath}
        />

        <div className={`workspace-body${diffPanel.target ? " has-diff-panel" : ""}`}>
        <ProjectSidebar
          activeChatId={activeChatId}
          activeRepoRoot={activeRepoRoot}
          savedProjects={savedProjects}
          expandedRepos={projects.expandedRepos}
          chatsByRepo={projects.chatsByRepo}
          needsYou={needsYou}
          runningChatIds={runningChatIds}
          waitingChatIds={approvals.waitingChatIds}
          sendingChatIds={sendingChatIds}
          renamingChat={chats.renamingChat}
          renameChatDraft={chats.renameChatDraft}
          missingProjects={projects.missingProjects}
          undoNotice={undo.notice}
          hidden={sidebarCollapsed}
          actions={sidebarActions}
        />

        <main
          className="chat-area"
          onClick={closeDrawer}
        >

          <div className="chat-main">
          {bar === "error" && <div className="error-banner">{error}</div>}
          {bar === "pairing" && (
            <PairingRequestsBanner
              pendingPairingDevices={pairing.pendingPairingDevices}
              pairingActionLoading={pairing.pairingActionLoading}
              handleApprovePairingDevice={pairing.handleApprovePairingDevice}
              handleRejectPairingDevice={pairing.handleRejectPairingDevice}
            />
          )}
          <PhoneProjectsBanner
            projects={pairing.phoneProjects}
            shown={bar === "phone"}
            saveProject={syncSavedProjects}
            tellBackend={(paths) => postJson("/api/projects/told", { paths }).catch(() => {})}
          />
          {bar === "audit" && <div className="error-banner" role="alert">{snapshot.auditProblem}</div>}
          {bar === "interrupted" && (
            <div className="recovery-banner">
              Previous response was interrupted. Continue from the last saved turn.
            </div>
          )}
          {bar === "unsaved" && (
            <div className="recovery-banner unsaved-banner" role="alert">
              <span>
                The last reply is not in this chat&apos;s file yet: it can&apos;t be written. Another program may have it
                open (a backup, a sync tool or an editor). {snapshot.unsavedAtRisk?.includes(activeChatId)
                  ? "Until it is saved, closing Cortex loses the reply."
                  : "Cortex keeps a copy beside it, so closing Cortex doesn't lose the reply."}
              </span>
              <button type="button" className="tdiff-btn" onClick={() => void handleSaveAgain()}>Save again</button>
            </div>
          )}
          <ChatErrorBoundary chatId={activeChatId}>
          {activePlan && (
            <PlanCard
              key={activePlan.path}
              activePlan={activePlan}
              copyText={copyText}
              handleOpenLocalFile={handleOpenLocalFile}
              handleContinueWithPlan={handleContinueWithPlan}
            />
          )}

          {showResourceDashboard && (
            <ResourceDashboard resources={snapshot.resources} chats={snapshot.chats || []} />
          )}

          <ProjectFolder value={snapshot.config.repoRoot || ""}>
          <ConversationSection
            activePendingTurn={activePendingTurn}
            copyText={copyText}
            chatId={activeChatId}
            displayMessages={displayMessages}
            onOpenAudit={openAuditEntry}
            onOpenTurnDiff={diffPanel.openTurn}
            openTurnId={diffPanel.target?.turnId || ""}
            onPickStarter={pickStarter}
            projectName={snapshot.config.repoRoot ? projectLabel(snapshot.config.repoRoot) : ""}
            onScroll={handleConversationScroll}
            scrollRef={scrollRef}
            waitingForApproval={approvals.activeApprovals.length > 0}
          />
          </ProjectFolder>
          </ChatErrorBoundary>
          <TerminalPanelSection
            activeTerminalChatId={terminal.activeTerminalChatId}
            agentCliName={snapshot.providerName || "Agent"}
            backendUrl={backendUrl}
            liveTermWriteRef={terminal.liveTermWriteRef}
            onEndSession={terminal.handleCloseTerminal}
            onHide={terminal.handleToggleTerminal}
            onSwitchToLive={terminal.handleSwitchToLive}
            repoRoot={snapshot.config.repoRoot || ""}
            setTerminalViewMode={terminal.setTerminalViewMode}
            terminalPanelOpen={terminalPanelOpen}
            terminalSnapshot={terminal.terminalSnapshot}
            terminalViewMode={terminalViewMode}
          />
          </div>{/* chat-main */}

          <ApprovalPanel
            approvals={approvals.activeApprovals}
            answering={approvals.answering}
            onRespond={approvals.respond}
          />

          <VoiceBar
            voice={voice}
            supervised={voiceSupervised}
            onEdit={(text) => {
              setDraft((current) => (current.trim() ? `${current.trimEnd()} ${text}` : text));
              focusComposer();
            }}
            onStopAgent={stopAgent}
            onOpenSettings={() => openSettings("voice")}
          />
          <DictationBar dictation={dictation} onOpenSettings={() => openSettings("voice")} />

          <ComposerPanel
            activeModelParent={activeModelParent}
            draft={streaming.draft}
            hoveredModelGroup={menus.hoveredModelGroup}
            modelGroups={modelGroups}
            modelGroupStates={modelGroupStates}
            modelMenuOpen={menus.modelMenuOpen}
            modelMenuPos={menus.modelMenuPos}
            modelPickerRef={menus.modelPickerRef}
            onChangeDraft={(text) => {
              if (!streaming.draft.trim() && text.trim()) getAgentReady();
              setDraft(text);
            }}
            onChooseModel={(modelId) => {
              menus.setModelMenuOpen(false);
              menus.setHoveredModelGroup("");
              void handleConfigUpdate({ model: modelId });
            }}
            onHoverGroup={menus.setHoveredModelGroup}
            onPromptPresetChange={handlePromptPresetChange}
            onSend={dictation.finishAndSend}
            onStop={stopAgent}
            onToggleDictation={toggleDictation}
            dictating={dictation.active}
            onStartVoiceCall={startVoiceCall}
            onReadyVoiceCall={voice.getReady}
            voiceCallActive={voice.active}
            running={terminalViewMode === "chat" && activeChatRunning}
            enterToSend={uiPrefs.enterToSend}
            onToggleModelMenu={menus.toggleModelMenu}
            onPermissionModeChange={handlePermissionModeChange}
            promptPreset={snapshot.config.promptPreset}
            selectedModelId={snapshot.config.model}
            modelNote={snapshot.config.modelNote || ""}
            terminalPanelOpen={terminalPanelOpen}
            terminalViewMode={terminalViewMode}
            permissionMode={snapshot.config.permissionMode}
            permissionModeInfo={snapshot.config.permissionModeInfo}
          />
        </main>
        {diffPanel.target && (
          <DiffPanel
            key={`${diffPanel.target.chatId}:${diffPanel.target.turnId}`}
            backendUrl={backendUrl}
            chatId={diffPanel.target.chatId}
            repoRoot={diffPanel.target.repoRoot}
            turnId={diffPanel.target.turnId}
            onClose={diffPanel.close}
            onSnapshot={setSnapshot}
          />
        )}
        </div>{/* workspace-body */}
      </div>

      {projectMenuPath && (
        <ProjectContextMenu
          left={menus.projectMenuPos.left}
          onClose={() => setProjectMenuPath("")}
          onCopyPath={() => {
            void handleCopyWorkspacePath(projectMenuPath);
          }}
          onOpenFolder={() => {
            void handleOpenSavedProject(projectMenuPath);
            setProjectMenuPath("");
          }}
          onRemove={() => {
            void handleRemoveSavedProject(projectMenuPath);
            setProjectMenuPath("");
          }}
          top={menus.projectMenuPos.top}
        />
      )}

      {chats.confirmDeleteChat && (
        <ConfirmDeleteChatDialog
          confirmDeleteChat={chats.confirmDeleteChat}
          setConfirmDeleteChat={chats.setConfirmDeleteChat}
          handleDeleteChat={chats.handleDeleteChat}
        />
      )}

      {palette}

      {boot.splashVisible && (
        <BootScreen
          appVersion={boot.appVersion}
          bootDismissed={boot.bootDismissed}
          bootHeadline={boot.bootHeadline}
          bootMessage={boot.bootMessage}
          bootStatusText={boot.bootStatusText}
          error={error}
          overlay
          snapshot={snapshot}
          workspaceLabel={snapshot?.config?.repoRoot ? projectLabel(snapshot.config.repoRoot) : "PENDING"}
        />
      )}
    </>
  );
}
