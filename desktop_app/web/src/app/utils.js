import {
  DEFAULT_UI_PREFS,
  LEGACY_STORAGE_KEYS,
  RESOURCE_DASHBOARD_STORAGE_KEY,
  SAVED_PROJECTS_KEY,
  THEME_MODE_STORAGE_KEY,
  UI_PREFS_STORAGE_KEY,
} from "./constants.js";

/**
 * One-time move of the old "gpt-tui.*" localStorage keys to "cortex.*".
 * A legacy value is copied only when the new key is not set yet, then the
 * legacy key is removed. Safe to call on every startup.
 */
export function migrateLegacyStorageKeys(storage = typeof window !== "undefined" ? window.localStorage : null) {
  if (!storage) {
    return;
  }
  for (const [legacyKey, nextKey] of Object.entries(LEGACY_STORAGE_KEYS)) {
    try {
      const legacyValue = storage.getItem(legacyKey);
      if (legacyValue === null || storage.getItem(nextKey) !== null) {
        continue;
      }
      storage.setItem(nextKey, legacyValue);
      storage.removeItem(legacyKey);
    } catch {
      // Storage can be unavailable or full; keep the legacy key so nothing is lost.
    }
  }
}

function prefersWindowsPaths() {
  if (typeof navigator === "undefined") {
    return false;
  }
  return navigator.userAgent.includes("Windows");
}

export function stripAnsi(str) {
  return String(str || "")
    .replace(/\x1b\[[^\x40-\x7e]*[\x40-\x7e]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b[^[\]]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "");
}

export function providerCliCommand(modelId) {
  if (!modelId) return "claude";
  if (modelId.startsWith("agy:")) return "agy";
  if (modelId.startsWith("codex:")) return "codex";
  if (modelId.startsWith("hermes:")) return "hermes";
  return "claude";
}

export function providerCliLaunchCommand(snapshot) {
  const resumeCommand = String(snapshot?.liveTerminalCommand || "").trim();
  if (resumeCommand) {
    return resumeCommand;
  }
  return providerCliCommand(snapshot?.config?.model || "");
}

export function loadThemeMode() {
  try {
    const stored = window.localStorage.getItem(THEME_MODE_STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  } catch {
    // ignore
  }
  return "dark";
}

export function saveThemeMode(mode) {
  try {
    window.localStorage.setItem(THEME_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore
  }
}

export function loadShowResourceDashboard() {
  try {
    return window.localStorage.getItem(RESOURCE_DASHBOARD_STORAGE_KEY) === "true";
  } catch {
    // ignore
  }
  return false;
}

export function saveShowResourceDashboard(show) {
  try {
    window.localStorage.setItem(RESOURCE_DASHBOARD_STORAGE_KEY, show ? "true" : "false");
  } catch {
    // ignore
  }
}

export function loadUiPrefs() {
  try {
    const raw = window.localStorage.getItem(UI_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return { ...DEFAULT_UI_PREFS, ...parsed };
      }
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_UI_PREFS };
}

export function saveUiPrefs(prefs) {
  try {
    window.localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export function groupedModels(models) {
  const grouped = new Map();
  for (const model of models) {
    const items = grouped.get(model.group) || [];
    items.push(model);
    grouped.set(model.group, items);
  }
  return [...grouped.entries()];
}

export function subGroupedModels(models) {
  // Returns Map<subGroup, model[]> for models that have a subGroup field
  const grouped = new Map();
  for (const model of models) {
    const key = model.subGroup || "__default__";
    const items = grouped.get(key) || [];
    items.push(model);
    grouped.set(key, items);
  }
  return grouped;
}

export function parentModelLabel(modelId, modelGroups) {
  for (const [group, items] of modelGroups) {
    if (items.some((model) => model.id === modelId)) {
      return group;
    }
  }
  // Saved ids can omit the effort suffix (e.g. "codex:gpt-5.4" vs "codex:gpt-5.4:high").
  for (const [group, items] of modelGroups) {
    if (modelId && items.some((model) => model.id.startsWith(`${modelId}:`))) {
      return group;
    }
  }
  return "Choose model";
}

export function providerStateForGroup(group, providers) {
  if (group === "Claude") {
    return providers?.claude || { available: false, connected: false };
  }
  if (group === "Gemini") {
    return providers?.gemini || { available: false, connected: false };
  }
  if (group === "Antigravity") {
    return providers?.antigravity || { available: false, connected: false };
  }
  if (group === "Codex") {
    return providers?.codex || { available: false, connected: false };
  }
  if (group === "Hermes") {
    return providers?.hermes || { available: false, connected: false };
  }
  if (group === "Groq") {
    return providers?.groq || { available: false, connected: false };
  }
  return { available: false, connected: false };
}

export function stripPresetPrefix(text) {
  return text.replace(/^\[Mode:[^\]]+\][^\n]*\n\n/, "").trim();
}

export function cleanResponse(text) {
  if (!text) return "";

  let cleaned = text.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,10}(?:;[0-9]{0,10})*)?[0-9A-ORZcf-nqry=><]/g, "");
  const metadataPatterns = [
    /^(workdir|model|provider|approval|sandbox|reasoning|session id|tokens used):.*$/gim,
    /^OpenAI Codex v[\d.]+.*$/gim,
    /^Conversation context:.*$/gim,
    /^Latest request:.*$/gim,
    /^-{2,}$/gm,
  ];

  metadataPatterns.forEach((pattern) => {
    cleaned = cleaned.replace(pattern, "");
  });

  cleaned = cleaned.replace(/OpenAI Codex[\s\S]*?(-{2,}|Latest request:)/gim, "");
  cleaned = cleaned.replace(/^(user|assistant|codex|system)\s*$/gim, "");
  cleaned = cleaned.replace(/\[Mode: [^\]]+\][^\n]*/gi, "");
  cleaned = cleaned.replace(/\[\d+m/g, "");
  cleaned = cleaned.replace(/\[0m/g, "");

  return cleaned.trim().replace(/\n{3,}/g, "\n\n");
}

// Messages shown in the conversation: saved snapshot messages (cleaned up for
// display) followed by the active chat's in-flight turn, if any.
export function buildDisplayMessages(messages, pendingTurn) {
  const visible = (messages || [])
    .filter((message) => ["user", "assistant", "system"].includes(message.role))
    .filter((message) => String(message.content || "").trim().length > 0)
    .map((message) => ({
      ...message,
      content:
        message.role === "assistant"
          ? cleanResponse(String(message.content || ""))
          : message.role === "user"
            ? stripPresetPrefix(String(message.content || ""))
            : String(message.content || "").trim(),
    }));

  // Once the backend has saved the user's message (the `user_message` stream
  // event and status polls both carry it), the snapshot already ends with it.
  // Only show the optimistic copy until then, or it appears twice.
  const lastVisible = visible.at(-1);
  const pendingUserAlreadySaved =
    lastVisible?.role === "user" &&
    lastVisible.content === stripPresetPrefix(String(pendingTurn?.userMessage || ""));
  if (pendingTurn?.userMessage && !pendingUserAlreadySaved) {
    visible.push({ role: "user", content: pendingTurn.userMessage, pending: true });
  }
  const pendingSteps = Array.isArray(pendingTurn?.activity) ? pendingTurn.activity : [];
  if (pendingTurn?.assistantText || pendingSteps.length) {
    visible.push({
      role: "assistant",
      content: pendingTurn.assistantText || "",
      // `live`: the step log shows "Working for …" and the current step.
      // Once stopped, it shows the time up to the Stop click.
      activity: pendingSteps.length
        ? {
          steps: pendingSteps,
          startedAt: pendingTurn.startedAt,
          live: Boolean(pendingTurn.running),
          durationMs: pendingTurn.running ? undefined : (pendingTurn.stoppedAt || Date.now()) - (pendingTurn.startedAt || Date.now()),
        }
        : undefined,
      live: Boolean(pendingTurn.running),
    });
  }
  return visible;
}

export function projectLabel(repoRoot) {
  if (!repoRoot) {
    return "Workspace";
  }
  return repoRoot.split(/[/\\]/).filter(Boolean).at(-1) || repoRoot;
}

export function normalizeProject(repoRoot) {
  const trimmed = String(repoRoot || "").trim();
  if (!trimmed) {
    return "";
  }
  if (prefersWindowsPaths()) {
    return trimmed.replaceAll("/", "\\");
  }
  return trimmed.replaceAll("\\", "/");
}

export function loadSavedProjects() {
  try {
    const stored = window.localStorage.getItem(SAVED_PROJECTS_KEY);
    const parsed = stored ? JSON.parse(stored) : [];
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map((item) => normalizeProject(item?.path || item))
      .filter(Boolean)
      .map((path) => ({ path, name: projectLabel(path) }));
  } catch {
    return [];
  }
}

export function saveSavedProjects(projects) {
  window.localStorage.setItem(SAVED_PROJECTS_KEY, JSON.stringify(projects));
}

export function upsertProject(projects, repoRoot) {
  const path = normalizeProject(repoRoot);
  if (!path) {
    return projects;
  }
  if (projects.some((project) => project.path === path)) {
    return projects;
  }
  return [...projects, { path, name: projectLabel(path) }];
}

export async function readDesktopConfig() {
  if (window.desktopApi?.getConfig) {
    return window.desktopApi.getConfig();
  }
  return {
    backendUrl: import.meta.env.VITE_BACKEND_URL || "http://127.0.0.1:8765",
    remoteAccessEnabled: false,
    remoteAccessUrls: [],
  };
}

export async function readNdjsonStream(response, onEvent) {
  if (!response.body) {
    throw new Error("Streaming response body is not available.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      onEvent(JSON.parse(trimmed));
    }
  }

  const tail = buffer.trim();
  if (tail) {
    onEvent(JSON.parse(tail));
  }
}
