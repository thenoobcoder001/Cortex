import { useEffect, useRef, useState } from "react";
import { SAVED_PROJECTS_KEY } from "../app/constants.js";
import { keepEdit, normalizeProject, projectsToClear } from "../app/utils.js";

const savedSettings = (config) => ({
  openaiApiKey: config.openaiApiKey || "",
  assistantMemory: config.assistantMemory || "",
  contextCarryMessages: String(config.contextCarryMessages ?? 5),
  promptPreset: config.promptPreset || "code",
  remoteAccessEnabled: Boolean(config.remoteAccessEnabled),
});

// Editable copies of the backend config shown on the Settings page, saved on
// "Save". The status poll brings the config again every few seconds; a field
// follows it only while it hasn't been edited.
export function useSettingsDrafts({ snapshot }) {
  const [openaiApiKeyDraft, setOpenaiApiKeyDraft] = useState("");
  const [assistantMemoryDraft, setAssistantMemoryDraft] = useState("");
  const [contextCarryMessagesDraft, setContextCarryMessagesDraft] = useState("5");
  const [settingsPromptPreset, setSettingsPromptPreset] = useState("code");
  const [remoteAccessEnabledDraft, setRemoteAccessEnabledDraft] = useState(false);
  const [remoteAccessUrls, setRemoteAccessUrls] = useState([]);
  const [networkSettingsSaving, setNetworkSettingsSaving] = useState(false);
  const [showClearCacheConfirm, setShowClearCacheConfirm] = useState(false);
  const [showDeleteSettingsConfirm, setShowDeleteSettingsConfirm] = useState(false);
  const [providerTestState, setProviderTestState] = useState({});

  const lastSaved = useRef(savedSettings({}));

  useEffect(() => {
    if (!snapshot?.config) {
      return;
    }
    const before = lastSaved.current;
    const saved = savedSettings(snapshot.config);
    lastSaved.current = saved;
    setOpenaiApiKeyDraft((draft) => keepEdit(draft, before.openaiApiKey, saved.openaiApiKey));
    setAssistantMemoryDraft((draft) => keepEdit(draft, before.assistantMemory, saved.assistantMemory));
    setContextCarryMessagesDraft((draft) => keepEdit(draft, before.contextCarryMessages, saved.contextCarryMessages));
    setSettingsPromptPreset((draft) => keepEdit(draft, before.promptPreset, saved.promptPreset));
    setRemoteAccessEnabledDraft((draft) => keepEdit(draft, before.remoteAccessEnabled, saved.remoteAccessEnabled));
  }, [snapshot?.config]);

  return {
    openaiApiKeyDraft,
    setOpenaiApiKeyDraft,
    assistantMemoryDraft,
    setAssistantMemoryDraft,
    contextCarryMessagesDraft,
    setContextCarryMessagesDraft,
    settingsPromptPreset,
    setSettingsPromptPreset,
    remoteAccessEnabledDraft,
    setRemoteAccessEnabledDraft,
    remoteAccessUrls,
    setRemoteAccessUrls,
    networkSettingsSaving,
    setNetworkSettingsSaving,
    showClearCacheConfirm,
    setShowClearCacheConfirm,
    showDeleteSettingsConfirm,
    setShowDeleteSettingsConfirm,
    providerTestState,
    setProviderTestState,
  };
}

// Save / clear cache / delete settings file / test provider actions.
export function useSettingsActions({
  drafts,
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
  onCacheCleared,
}) {
  const handleSaveSettings = async () => {
    setError("");
    drafts.setNetworkSettingsSaving(true);
    try {
      await handleConfigUpdate({
        // Opening a project again would close the chat that is open in it.
        ...(normalizeProject(repoDraft) === normalizeProject(snapshot?.config?.repoRoot || "") ? {} : { repoRoot: repoDraft }),
        openaiApiKey: drafts.openaiApiKeyDraft,
        promptPreset: drafts.settingsPromptPreset,
        assistantMemory: drafts.assistantMemoryDraft,
        contextCarryMessages: Number.parseInt(drafts.contextCarryMessagesDraft || "5", 10) || 0,
        // The desktop switches this itself, below, and undoes it if that fails.
        ...(window.desktopApi?.setRemoteAccess ? {} : { remoteAccessEnabled: drafts.remoteAccessEnabledDraft }),
      });
      if (window.desktopApi?.setRemoteAccess) {
        const nextDesktopConfig = await window.desktopApi.setRemoteAccess(drafts.remoteAccessEnabledDraft);
        applyDesktopConfig(nextDesktopConfig);
        await refreshStatus(nextDesktopConfig?.backendUrl || backendUrl);
      }
    } catch (nextError) {
      setError(String(nextError));
      // Not asked for again by the next, unrelated save.
      drafts.setRemoteAccessEnabledDraft(Boolean(snapshot?.config?.remoteAccessEnabled));
    } finally {
      drafts.setNetworkSettingsSaving(false);
    }
  };

  const handleClearCache = async () => {
    setError("");
    try {
      const repoRoots = projectsToClear(snapshot?.config?.repoRoot || "", savedProjects);
      const nextSnapshot = await postJson("/api/cache/clear", { repoRoots });
      window.localStorage.removeItem(SAVED_PROJECTS_KEY);
      onCacheCleared();
      drafts.setShowClearCacheConfirm(false);
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot);
      drafts.setOpenaiApiKeyDraft("");
      drafts.setAssistantMemoryDraft("");
      drafts.setContextCarryMessagesDraft("5");
      drafts.setSettingsPromptPreset("code");
      drafts.setRemoteAccessEnabledDraft(false);
      drafts.setRemoteAccessUrls([]);
    } catch (nextError) {
      setError(String(nextError));
      drafts.setShowClearCacheConfirm(false);
    }
  };

  const handleDeleteSettingsFile = async () => {
    setError("");
    try {
      const nextSnapshot = await postJson("/api/config/delete", {});
      setSnapshot(nextSnapshot);
      setRepoDraft(nextSnapshot.config.repoRoot || "");
      drafts.setOpenaiApiKeyDraft("");
      drafts.setAssistantMemoryDraft("");
      drafts.setContextCarryMessagesDraft(String(nextSnapshot.config.contextCarryMessages ?? 5));
      drafts.setSettingsPromptPreset(nextSnapshot.config.promptPreset || "code");
      drafts.setRemoteAccessEnabledDraft(Boolean(nextSnapshot.config.remoteAccessEnabled));
      drafts.setShowDeleteSettingsConfirm(false);
    } catch (nextError) {
      setError(String(nextError));
    }
  };

  const handleTestProvider = async (providerId) => {
    setError("");
    drafts.setProviderTestState((current) => ({
      ...current,
      [providerId]: { status: "running", message: "Testing..." },
    }));
    try {
      const result = await postJson("/api/providers/test", {
        providerId,
        openaiApiKey: drafts.openaiApiKeyDraft,
      });
      drafts.setProviderTestState((current) => ({
        ...current,
        [providerId]: { status: "ok", message: result.message || "Connection looks good." },
      }));
    } catch (nextError) {
      const message = String(nextError?.message || nextError);
      drafts.setProviderTestState((current) => ({
        ...current,
        [providerId]: { status: "error", message },
      }));
    }
  };

  return { handleClearCache, handleDeleteSettingsFile, handleSaveSettings, handleTestProvider };
}
