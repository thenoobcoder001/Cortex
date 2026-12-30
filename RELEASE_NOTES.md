## Cortex v0.1.0 — Voice Calls, Approvals You Can Trust, and Clean Projects

The biggest Cortex release so far. You can now talk to your coding agents and hear them answer, risky steps wait for you, and Cortex leaves nothing behind in your projects.

> ⚠️ **Windows SmartScreen warning:** Windows may block the installer on first run. Click **"More info" → "Run anyway"**. This happens because the installer is not code signed yet.

### Talk to your agents
- **Voice calls:** press the phone in the message box, say what you want, and the agent does it and tells you the result. You can interrupt, say "stop", or ask it to explain more
- **Runs on your PC:** listening and speaking both work locally, so no audio is uploaded. The models are one-time downloads in Settings → Voice, English only
- **Natural voices:** four voices, with a Full version for the best sound and a Light one that starts sooner
- **Dictation:** speak instead of typing, and send when you are ready
- **By voice or by click:** switch chats, projects, models and effort levels by voice. Approvals are never given by voice; they stay a click

### You stay in control
- **Permission modes:** Read-only, Supervised, Auto-accept edits and Full access, for each chat
- **Approval cards** show the real command and why Cortex asks. Claude now asks Cortex before every tool call
- **Always blocked:** commands that would wipe a drive or your home folder, in Claude and Codex, whatever the mode
- **Audit trail:** a tamper-evident record of commands, edits and web requests, with search and a check for missing entries
- **Diffs and revert:** see what each turn changed, take it back, and undo that too

### Your agents
- **Claude, Codex, Antigravity and Hermes.** Antigravity is back, and the Groq and Gemini API providers are gone
- Current models, with effort levels from low to max
- Agents know your project notes and recent chats, and switching agent keeps the conversation

### Cleaner projects
- **Nothing in your folders:** chats, plans and the audit trail moved from your projects to Cortex's own folder. Existing ones are moved the first time you open a project
- Import projects from T3 Code and Claude Code

### Better to live with
- New sidebar with search, settled chats, and Settings and Update at the bottom
- Command palette (Ctrl+K), a real terminal under the chat, and a light theme by default
- Agents can keep working after you close the window (turn it on in Settings), and Cortex tells you when they are done
- Cortex opens in the chat you left, keeps unsent text, and protects chats from damaged files and crashes

### Good to know
- Built and tested mainly on Windows. Voice is new on macOS and Linux and has had little testing there
- New chats start in Full access, where only risky steps ask. Pick Supervised to approve every command and change
- Hermes has no approval cards and always runs with full access, and Antigravity doesn't ask in Full access
- After updating, chats are in the new place, so version 0.0.9 no longer shows them

**Downloads:**
- Windows installer — `Cortex-Setup-0.1.0.exe`
- macOS (Apple Silicon) — `Cortex-Mac-0.1.0-arm64.dmg`
- Linux AppImage — `Cortex-Linux-0.1.0-x86_64.AppImage`
- Linux Debian package — `Cortex-Linux-0.1.0-amd64.deb`

---

## Cortex v0.0.7 — Antigravity Removed, CI Fixes, Landing Page

> ⚠️ **Windows SmartScreen warning:** Windows may block the installer on first run. Click **"More info" → "Run anyway"** — the app is safe to run. This happens because the installer is not yet code signed.

### Provider changes
- **Removed Antigravity (AGY) as a chat provider** — the `agy` CLI always runs a full agentic workspace investigation before answering (5+ minutes per response, no flag to disable). It is not suitable for interactive chat. The Antigravity *editor launcher* (open repo in Antigravity IDE) is unaffected
- AGY no longer appears in the provider status list or model picker

### CI / build fixes
- Set `EP_GH_IGNORE_TIME` so electron-builder correctly uploads artifacts to existing GitHub releases
- Release artifacts now publish as `release` instead of `draft`
- Added manual `workflow_dispatch` trigger to the release workflow
- Fixed Linux AppImage filename to use the correct `x86_64` suffix

### Landing page & docs
- Redesigned landing page with monochrome palette, equal CTA buttons, and window mockups
- Removed Gemini API and Groq from landing page — providers not actively supported
- Simplified README download links and added GitHub Pages link

**Downloads:**
- Windows installer — `Cortex-Setup-0.0.7.exe`
- macOS (Apple Silicon) — `Cortex-Mac-0.0.7-arm64.dmg`
- Linux AppImage — `Cortex-Linux-0.0.7-x86_64.AppImage`
- Linux Debian package — `Cortex-Linux-0.0.7-amd64.deb`

---

## Cortex v0.0.6 — Relay Stability, Light Theme, and Error Handling

> ⚠️ **Windows SmartScreen warning:** Windows may block the installer on first run. Click **"More info" → "Run anyway"** — the app is safe to run. This happens because the installer is not yet code signed.

### Relay stability
- Auto-reconnect after relay WebSocket drops post-auth — no more permanent disconnects from network blips
- In-flight chat streams are cleanly aborted when the relay drops instead of silently hanging
- Reduced relay auth timeout from 60s to 10s for faster failure detection

### Light theme fixes
- Boot screen background, text, hex spinner, and progress bar are now fully themed (were hardcoded dark)
- Linked devices and pairing request rows no longer show a dark background in light theme

### Error handling
- API rate limit and quota errors (429, "usage limit reached", etc.) are now shown as clear user-facing messages per provider (e.g. "API limits reached for Claude.")
- Interrupt now releases the chat lock immediately so a new chat can start without waiting

### Editor & settings
- Fixed Antigravity editor launcher — command corrected from `agy` to `antigravity`
- `curl` unblocked in Claude's per-repo settings — allows network reachability checks in chat sessions

### 🚀 Antigravity desktop integration
- Antigravity (AGY) is now available directly in the desktop model picker on Windows
- AGY runs through a real PTY, so responses stream correctly instead of returning an empty result
- Added clean ANSI handling and interrupt support for AGY terminal sessions
- Gemini CLI and AGY readiness checks now return immediately without launching an agent turn

---

## Cortex v0.0.5 — Antigravity CLI, Codex Model Tiers, Editor Launcher & UI Polish

> ⚠️ **Windows SmartScreen warning:** Windows may block the installer on first run. Click **"More info" → "Run anyway"** — the app is safe to run. This happens because the installer is not yet code signed.

### Antigravity (AGY) CLI provider
- Added Antigravity as a new provider alongside Claude, Codex, and Gemini CLI
- Antigravity is shown as **Coming Soon** on Windows until the CLI fixes its stdout/PTY issue
- AGY models are excluded from the mobile model list

### Codex model tiers
- Updated Codex model list to gpt-5.5, gpt-5.4, gpt-5.4-mini, gpt-5.3-codex (removed unsupported gpt-5.2-codex)
- Each model now has four reasoning effort tiers: **Extra High**, **High**, **Medium**, **Low**
- Model picker is now a **3-level flyout**: provider → model name → effort tier

### Editor launcher
- Added **Visual Studio**, **File Explorer**, and **Terminal** to the open-in-editor menu
- Removed Git Bash and WSL entries
- All editor icons replaced with official brand SVGs (VS Code, Visual Studio, Cursor, Git, Ubuntu, Windows Terminal)
- Terminal and File Explorer auto-detect the OS (Windows Terminal / explorer on Windows, Terminal.app / open on macOS, x-terminal-emulator / xdg-open on Linux)

### UI fixes
- Fixed black screen on launch caused by missing ModelPicker import and undefined handler references
- Removed model picker from top navbar — model selection is now only in the composer
- Navbar now spans full width across sidebar and main content on all screen sizes

### Relay & linked devices fixes
- Linked devices now stay visible in Settings regardless of relay connection state (were hidden when relay was disconnected)
- Approved devices no longer disappear after relay session expiry — device approvals persist until explicitly removed
- Fixed stale polling in Settings that caused the device list to not refresh after the initial load
- Reduced relay auth timeout from 60s to 10s — connection failures are reported immediately instead of hanging

### Light theme fixes
- Boot screen background and text now follow the active theme (was hardcoded dark `#050505` / `#fff`)
- Boot screen hex spinner, progress bar, and pulse animation use themed accent colors (warm brown in light, white in dark)
- Linked devices and pairing request rows no longer show a dark background in light theme

---

## Cortex v0.0.4 — Desktop Startup, Relay, and Mobile Workspace Fixes

> ⚠️ **Windows SmartScreen warning:** Windows may block the installer on first run. Click **"More info" → "Run anyway"** — the app is safe to run. This happens because the installer is not yet code signed.
Previous release notes are preserved below.

### Startup and desktop stability
- Backend now runs as a child process instead of blocking the Electron main process
- Fixed "Startup interrupted" by using the actual bound backend port in the renderer URL
- Fixed startup hangs and "Not Responding" cases caused by repeated synchronous config/provider checks
- Removed the extra standalone backend from the dev command so Electron owns the backend lifecycle

### Cortex relay and mobile
- Fixed Cortex relay re-pairing loops after reconnects by preserving signed relay sessions
- Fixed the desktop sign-in form flash during relay reconnect
- Mobile status/config calls now use lite snapshots that skip expensive file trees, workspace diffs, and message payloads
- Mobile chat actions now return lite snapshots, fixing workspace opens for large repos such as `mobile-coapp`
- Relay-proxied localhost requests are now treated as mobile/remote requests, not desktop-local requests

### Workspace and chat fixes
- Fixed chat rename UI behavior and persistence
- Added faster project chat loading through lightweight `/api/chats` responses
- Cached CLI availability checks for Codex, Gemini CLI, and Claude CLI
- Improved boot screen text contrast
- Auto-written `.claudeignore` files are included for repo confinement and secret exclusion

---

## Cortex v0.0.2 — Security & Stability

> ⚠️ **Windows SmartScreen warning:** Windows may block the installer on first run. Click **"More info" → "Run anyway"** — the app is safe to run. This happens because the installer is not yet code signed.

### Security hardening
- Mobile/relay callers can no longer overwrite API keys or sensitive config
- Device pairing guard — mobile devices must be explicitly approved before controlling the desktop
- Rate limiting on all endpoints (30/min chat, 10/min config, 60/min default)
- Relay audit log with 10 MB rotation
- CLI child processes no longer inherit host environment variables (GitHub tokens, AWS keys, etc.)
- Terminal access blocked for remote/relay callers — desktop only
- Auto-written `.claudeignore`, `.claude/settings.json`, `AGENTS.md`, `GEMINI.md` per repo for AI confinement

### Fixes
- Fixed Windows spawn crash for Node.js installed in paths with spaces
- Fixed CORS blocking Vite dev renderer on `127.0.0.1:5173`
- Fixed `spawn cmd.exe ENOENT` caused by missing PATH in clean environment

### Refactoring
- Backend routes split into `routes/` folder
- Constants split into `constants/` folder with separate `tools.js`
- AI context files (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`) added to repo root

---

## Cortex v0.0.1 — Initial Release

Cortex is a desktop chat interface that brings your AI coding assistants — Claude, Gemini CLI, and OpenAI Codex — into a single app.

### Features
- **Multiple AI providers** — Claude CLI, Gemini CLI, and OpenAI Codex from one window
- **Project workspaces** — pick any folder as a project; the AI runs in context of that repo
- **Persistent chat sessions** — history saved per project, restored on next launch
- **Live streaming** — responses stream token by token as they arrive
- **Stop anytime** — interrupt a running response mid-generation
- **Prompt presets** — Chat, Code, Plan, Debug, Refactor, Explain modes
- **Tool safety toggle** — write-enabled or read-only mode for CLI tools
- **File diff viewer** — see what files the AI changed, accept or revert
- **Open in editor** — launch project in VS Code, Cursor, or Antigravity

### Requirements
- Windows 10/11
- At least one provider installed:
  - [Claude CLI](https://claude.ai/code)
  - [Gemini CLI](https://github.com/google-gemini/gemini-cli)
  - [OpenAI Codex CLI](https://github.com/openai/codex)

### Installation
Download `Cortex Setup 0.0.1.exe` below and run it.
