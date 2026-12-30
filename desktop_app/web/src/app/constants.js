export const QUICK_COMMANDS = [
  {
    patterns: [
      /\b(list|show|what)\s+(emulators?|avds?)\b/i,
      /\bwhich\s+emulators?\b/i,
    ],
    type: "list-avds",
    buildCommand: () => null,
  },
  {
    patterns: [
      /\b(open|start|launch)\s+(the\s+)?emulator\b/i,
      /\b(open|start|launch)\s+avd\b/i,
    ],
    type: "launch-emulator",
    buildCommand: (message) => {
      const avdMatch =
        message.match(/(?:emulator|avd)\s+((?!emulator|avd|the\b)[\w-]+)/i) ||
        message.match(/([\w-]+(?:_api\d+)?)\s+(?:emulator|avd)/i);
      const avd = avdMatch?.[1] || "";
      const triggerWords = new Set(["open", "start", "launch", "the", "emulator", "avd"]);
      const resolvedAvd = triggerWords.has(avd.toLowerCase()) ? "" : avd;
      return { avd: resolvedAvd };
    },
  },
];

export const PROMPT_PRESETS = [
  { value: "chat", label: "Chat" },
  { value: "code", label: "Code" },
  { value: "plan", label: "Plan" },
  { value: "debug", label: "Debug" },
  { value: "refactor", label: "Refactor" },
  { value: "explain", label: "Explain" },
];

// Per-chat permission modes (backend/permissionModes.js).
export const PERMISSION_MODE_OPTIONS = [
  { value: "read-only", label: "Read-only", hint: "Reads and searches only. No edits or commands." },
  { value: "supervised", label: "Supervised", hint: "Asks before every edit and every command." },
  { value: "auto-accept-edits", label: "Auto-accept edits", hint: "Edits run; asks before commands." },
  { value: "full-access", label: "Full access", hint: "Works in any folder and online without asking. Deleting folders, force pushes, publishing and uploads still ask." },
];

export const EXTERNAL_EDITOR_OPTIONS = [
  { id: "vscode",       label: "VS Code" },
  { id: "visualstudio", label: "Visual Studio" },
  { id: "cursor",       label: "Cursor" },
  { id: "antigravity",  label: "Antigravity" },
  { id: "fileexplorer", label: "File Explorer" },
  { id: "terminal",     label: "Terminal" },
];

// Settings → Providers: display names, and how to install a missing CLI.
export const PROVIDER_LABELS = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  hermes: "Hermes",
};

export const PROVIDER_INSTALL_HINTS = {
  claude: "Install Claude Code: npm install -g @anthropic-ai/claude-code, then run claude once to sign in.",
  codex: "Install the Codex CLI: npm install -g @openai/codex, then run codex login.",
  hermes: "Install the Hermes Agent CLI so that the hermes command is on your PATH, then restart Cortex.",
  antigravity: "Install the Antigravity CLI (agy) from antigravity.google (Windows: winget install Google.AntigravityCLI), then run agy once to sign in.",
};

// Settings page sections; `icon` is a key into SettingsPage's NAV_ICONS.
export const SETTINGS_SECTIONS = [
  // `saves`: the section has fields that only apply after "Save settings".
  { id: "general", label: "General", icon: "sliders", description: "How Cortex looks, how a new chat starts and what happens while you are away. Changes apply right away." },
  { id: "workspace", label: "Workspace", icon: "folder", description: "The project folder and the default prompt mode.", saves: true },
  { id: "voice", label: "Voice", icon: "mic", description: "Dictate messages, or talk to the agent and hear its answers. Your voice is recognised on this PC and never uploaded." },
  { id: "memory", label: "Memory", icon: "brain", description: "Notes the agent always sees, and how much of a chat carries over.", saves: true },
  { id: "connections", label: "Connections", icon: "link", description: "Reach this desktop from your phone: relay, Tailscale or local network.", saves: true },
  { id: "providers", label: "Providers", icon: "bot", description: "The coding agents installed on this machine and whether they are signed in." },
  { id: "updates", label: "Updates", icon: "refresh", description: "The installed version and new releases." },
  { id: "danger", label: "Danger zone", icon: "alert", description: "Delete chats and settings. This cannot be undone." },
];

export const FALLBACK_APP_VERSION = "0.0.9";
export const THEME_MODE_STORAGE_KEY = "cortex.theme-mode";
export const SAVED_PROJECTS_KEY = "cortex.saved-projects";
export const RESOURCE_DASHBOARD_STORAGE_KEY = "cortex.show-resource-dashboard";
export const UI_PREFS_STORAGE_KEY = "cortex.ui-prefs";

// Keys used before the rename from "gpt-tui" to "cortex", mapped to their new
// names. migrateLegacyStorageKeys() moves them over once on startup.
export const LEGACY_STORAGE_KEYS = {
  "gpt-tui.theme-mode": THEME_MODE_STORAGE_KEY,
  "gpt-tui.saved-projects": SAVED_PROJECTS_KEY,
  "gpt-tui.show-resource-dashboard": RESOURCE_DASHBOARD_STORAGE_KEY,
  "gpt-tui.ui-prefs": UI_PREFS_STORAGE_KEY,
};

export const DEFAULT_UI_PREFS = {
  codeWrap: false,
  enterToSend: true,
  confirmChatDelete: true,
  voiceAccess: "chat", // spoken requests use the chat's mode, or "supervised" to always ask first
  voiceAutoSend: true,
  voiceInterrupt: true,
  voiceUpdates: false, // "Running a command", "Still working on it" during a call
  voiceReplies: "summary", // "summary" | "full" | "off"
  voiceName: "",
  microphone: "", // a deviceId; empty is the one Windows uses
  voiceRate: 1,
  // The natural voice: "full" sounds best, "light" starts sooner.
  voiceQuality: "full",
};
