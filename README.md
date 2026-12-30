<div align="center">

<img src="https://img.shields.io/badge/CORTEX-AI%20Desktop-6C63FF?style=for-the-badge&logoColor=white&labelColor=1a1a2e" height="42" alt="Cortex"/>

### Control every AI coding assistant from one desktop app

[![Release](https://img.shields.io/github/v/release/thenoobcoder001/Cortex?style=flat-square&color=6C63FF&label=latest)](https://github.com/thenoobcoder001/Cortex/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0d1117?style=flat-square&logo=windows&logoColor=white)](https://github.com/thenoobcoder001/Cortex/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-0d1117?style=flat-square)](LICENSE)

**Claude · Codex · Antigravity · Hermes** — one window, your code, all your AI tools.

**⬇ Download** — [click here](https://thenoobcoder001.github.io/Cortex/) or go to [GitHub Releases](https://github.com/thenoobcoder001/Cortex/releases/latest)

**📱 Mobile companion** — control Cortex from your phone via the Cortex relay

[<img src="https://play.google.com/intl/en_us/badges/static/images/badges/en_badge_web_generic.png" height="56" alt="Get it on Google Play"/>](https://play.google.com/store/apps/details?id=com.bchirag.pocketai)

</div>

---

## What is Cortex?

Cortex is a desktop app that runs AI coding agents — Claude CLI, OpenAI Codex, Antigravity CLI (`agy`), and Hermes — directly against your local code repositories. No browser tab, no copy-pasting file paths. Open a project folder, pick a model, and start building.

> **Think of it as a universal remote control for AI coding assistants.**

- The AI runs **in context of your repo** — it reads, edits, and reasons about real files on disk
- All providers stream responses **live, token by token** with stop-anytime support
- Chat history is **saved per project** and restored automatically on next launch
- A built-in **PTY terminal** and **file diff viewer** are wired directly into the app
- Optional **Cortex relay** lets you drive the desktop AI from your phone

---

## Supported Providers

<table>
<thead>
<tr>
<th width="160">Provider</th>
<th>Connection</th>
<th>Models</th>
</tr>
</thead>
<tbody>
<tr>
<td><img src="https://cdn.simpleicons.org/anthropic/D97757" height="14">&nbsp; <b>Claude</b></td>
<td><code>claude</code> CLI · streaming JSON</td>
<td>Claude Fable 5.2 &nbsp;·&nbsp; Opus 5.6 &nbsp;·&nbsp; Sonnet 5.6 &nbsp;·&nbsp; Haiku 5.5 &nbsp;·&nbsp; Opus 5.5 &nbsp;·&nbsp; Sonnet 5.5</td>
</tr>
<tr>
<td><img src="https://cdn.simpleicons.org/openai/white" height="14">&nbsp; <b>Codex</b></td>
<td><code>codex app-server</code> · JSON-RPC</td>
<td>Live list from Codex — e.g. GPT-6-Luna, GPT-5.6-Luna<br><sub>Each model: Low / Medium / High / Extra High / Max effort</sub></td>
</tr>
<tr>
<td><img src="https://cdn.simpleicons.org/google/4285F4" height="14">&nbsp; <b>Antigravity</b></td>
<td><code>agy</code> CLI · stream-json (replaces Gemini CLI)</td>
<td>Live list from <code>agy models</code> — e.g. Gemini Neon, Carbon, Helium and Hydrogen, Claude Opus 5.5, Claude Sonnet 5.5, each with effort levels<br><sub>Supervised / Auto-accept edits ask through Cortex approval cards</sub></td>
</tr>
</tbody>
</table>

---

## Features

<table>
<tr>
<td valign="top" width="50%">

### 🤖 Multi-provider AI
Run Claude, Codex, Antigravity, or Hermes from a single UI. Switch model or provider mid-project without restarting.

### 🎙️ Voice calls
Talk to your agent and hear it answer. Listening and speaking run on your PC, so no audio is uploaded. Approvals always stay a click.

### 🛡️ Approvals and audit trail
Risky commands wait for you, wiping a drive is always blocked, and a tamper-evident trail records what agents did.

### 📂 Project workspaces
Pick any folder as a workspace. The AI runs in context of that repo — not a blank sandbox.

### 💬 Persistent chat
History saved per project, restored on next launch. Each project keeps its own conversation.

### ⚡ Live streaming
Responses stream token by token as they arrive. Interrupt generation at any point.

</td>
<td valign="top" width="50%">

### 🗂️ File diff viewer
See exactly which files the AI changed. Accept or revert changes per file.

### 📺 Built-in terminal
Full PTY terminal panel inside the app — no context switching.

### 📱 Mobile access via Cortex relay
Control the desktop AI from your phone over the internet. Cortex relay proxies requests securely.

### 🚀 Open in editor
Launch your project directly in VS Code, Visual Studio, Cursor, or File Explorer.

</td>
</tr>
</table>

### Codex effort tiers

The model picker shows one row per model with its effort levels beside it:

```
Codex
 ├─ GPT-6-Luna    Low  /  Medium  /  High  /  Extra High  /  Max
 └─ GPT-5.6-Luna  Low  /  Medium  /  High  /  Extra High  /  Max
```

---

## ⚠️ Security warning (first launch)

> **Windows:** SmartScreen may block the installer. Click **"More info" → "Run anyway"**.
>
> **macOS:** Gatekeeper may block the app. Go to **System Settings → Privacy & Security → Open Anyway**.

Code signing certificates are not yet purchased. Full source is available here for review.

---

## Download

<table>
<tr>
<th width="180">Platform</th>
<th>File</th>
<th>Notes</th>
</tr>
<tr>
<td><img src="https://cdn.simpleicons.org/windows/0078D4" height="13">&nbsp; Windows 10 / 11</td>
<td><code>Cortex-Setup-x.x.x.exe</code></td>
<td>Run as normal installer</td>
</tr>
<tr>
<td><img src="https://cdn.simpleicons.org/apple/white" height="13">&nbsp; macOS (Apple Silicon)</td>
<td><code>Cortex-Mac-x.x.x-arm64.dmg</code></td>
<td>Open Anyway in Privacy settings</td>
</tr>
<tr>
<td><img src="https://cdn.simpleicons.org/linux/white" height="13">&nbsp; Linux (x64)</td>
<td><code>.deb</code> or <code>.AppImage</code></td>
<td><code>chmod +x Cortex-Linux-*.AppImage</code></td>
</tr>
</table>

Get the latest build from [**Releases →**](https://github.com/thenoobcoder001/Cortex/releases/latest)

---

## Development

```bash
cd desktop_app
npm install
npm run dev        # Vite dev server (5173) + Electron + Node backend
```

```bash
npm run build      # Production Electron package for current platform
```

```bash
npm test           # All tests
npm run lint
```

---

## Architecture

<details>
<summary><b>Show architecture</b></summary>

<br>

```
Electron main.js
  └─ Node HTTP backend  (127.0.0.1:8765)
       └─ DesktopSessionService
            ├─ AppConfigStore       — global config (API keys, model, repoRoot)
            ├─ ProjectChatStore     — per-repo chat history
            ├─ RepoFileService      — file snapshots + diffs
            ├─ VoiceEngine          — listening and speaking, on this PC
            ├─ AuditStore           — hash-chained trail of what agents did
            └─ Providers            — Codex · Claude · Agy (Antigravity) · Hermes

React renderer  (Vite in dev,  dist/ in prod)
  └─ fetches /api/status, /api/chat/send-stream, /api/config, …

Cortex relay  (optional)
  └─ Mobile app → cloud WebSocket → desktop backend
```

| File | Role |
|---|---|
| `desktop_app/electron/main.js` | Electron boot, IPC handlers, auto-updater |
| `desktop_app/backend/server.js` | HTTP routes, auth, rate limiting, CORS |
| `desktop_app/backend/sessionService.js` | Core state: repo, chat, model, streaming |
| `desktop_app/backend/providers.js` | All provider implementations |
| `desktop_app/web/src/App.jsx` | Main React UI |

</details>

---

## Config storage

| What | Location |
|---|---|
| Settings | `%LOCALAPPDATA%\cortex\config.json` |
| Chats, plans and audit trail of each project | `%LOCALAPPDATA%\cortex\projects\` |
| Speech models | `%LOCALAPPDATA%\cortex\speech\` |
| Relay audit log | `%LOCALAPPDATA%\cortex\relay-audit.log` |

---

<div align="center">

Cortex's code is MIT. The installers also contain GPL-3.0 software (eSpeak NG): see [third-party notices](desktop_app/THIRD_PARTY_NOTICES.md).

Made by [noobcoder](https://github.com/thenoobcoder001)

</div>
