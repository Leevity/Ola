<p align="center">
  <a href="https://github.com/Leevity/Ola">
    <img src="resources/icon.png" alt="Ola" width="120" height="120">
  </a>
  <h1 align="center">Ola</h1>
  <p align="center">
    <strong>A local-first desktop platform for multi-agent AI collaboration</strong><br>
    Unify 5-mode agent execution, native desktop automation, on-device small-model diagnostics, external CLI orchestration (ACP), SSH/remote desktop operations, scheduled automation, and cross-platform messaging into natural language workflows.
  </p>
</p>

<p align="center">
  <a href="README.zh.md">中文文档</a> •
  <a href="#why-ola">Why</a> •
  <a href="#key-features">Features</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#quick-start">Quick Start</a> •
  <a href="https://lbxai.cn/">Homepage</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-Apache_2.0-green" alt="License">
  <img src="https://img.shields.io/badge/Version-1.1.3-orange" alt="Version">
  <img src="https://img.shields.io/github/stars/Leevity/Ola?style=social" alt="Stars">
  <img src="https://img.shields.io/github/forks/Leevity/Ola?style=social" alt="Forks">
</p>

<p align="center">
  <img src="docs/screenshots/hero-workbench.png" alt="Ola Main Workbench" width="100%">
</p>

---

## 🚀 Why Ola?

Most AI chat interfaces are isolated from your actual work environment. You spend half your time copy-pasting code, terminal output, and logs between windows.

**Ola brings agents directly into your local and remote workspaces:**

- **Direct filesystem & repository access** — Read, write, edit, inspect diffs, and manage isolated Git worktrees directly inside your project.
- **Native desktop control & voice interaction** — Built-in Swift/Rust desktop engine and local/cloud voice pipeline let agents inspect screens, drive native apps, and respond to voice commands.
- **Local & remote execution in one place** — Run integrated terminals, SSH sessions, dual-pane SFTP, port forwards, RDP/VNC/WebRTC remote desktops, and mobile nodes without leaving the app.
- **Process-isolated & human-in-the-loop** — The TypeScript agent runtime runs inside an Electron `utilityProcess` with MessagePack IPC, tool approvals, automation hooks, and 5-mode capability guards.

---

## ✨ Key Features

### ⚙️ Isolated Runtime & 5 Conversation Modes

- **4-layer Electron architecture** — Electron Main process, minimal Preload `contextBridge`, React 19 + Zustand Renderer, and an isolated TypeScript Agent Runtime hosted in `utilityProcess`.
- **5 Purpose-Built Modes with Capability Gating** — Switch modes right from the composer bar and set any mode as default for new sessions:

| Mode      | UI Label        | Purpose & Capability Boundary                                                                                                    |
| --------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `chat`    | Chat            | Read-only Q&A, research, screen inspection, and lightweight analysis without modifying local files.                              |
| `execute` | Execute         | General-purpose autonomous agent for files, browser, native desktop control, MCP, and extensions with approval gates.            |
| `code`    | Code            | Software engineering mode with code search, CodeGraph, file edits, diff review, integrated terminal, and Git/Worktree flows.     |
| `plan`    | Plan            | Read-only investigation and clarification; writes reviewable implementation plans strictly inside `.plan/*.md`.                  |
| `acp`     | ACP Orchestrate | Read-only Ola coordinator that delegates implementation and verification to external ACP CLI agents and sub-agents via `@agent`. |

<p align="center">
  <img src="docs/screenshots/modes-and-dev.png" alt="Ola 5 Conversation Modes" width="88%">
</p>

- **Goal Tracking & Layered Memory** — Session-level goals with token tracking, plus global `SOUL.md` / `USER.md` / `MEMORY.md` layered with project-level `.agents/` and `AGENTS.md` overrides.
- **Sub-Agents, Asset Catalog & Teams** — Ships with 25 built-in sub-agents, 19 slash commands, 19 skills, and Souls personas; supports `@agent` mentions, `TaskCreate`/`TaskUpdate` decomposition, and coordinated Agent Teams.

### 🧠 On-Device Local LLM & Ola Core Assistant

- **Centered Diagnostics Modal (`⌘⇧O`)** — Isolated from main chats for one-click environment checks, runtime error triage, MCP health diagnostics, and scheduled daily 18:00 briefings.
- **Local 0.5B Engine + Managed Cloud Fallback** — Built-in local model manager (`llama.cpp` ecosystem) with automatic fallback to configured cloud providers or logged-in Ola account managed models, plus structured diagnostic cards with one-click jump actions.

<p align="center">
  <img src="docs/screenshots/ola-core-modal.png" alt="Ola Core Centered Diagnostics Modal" width="88%">
</p>

### 🖥️ Native Desktop Engine & Voice Pipeline

- **Native Desktop Automation (Desktop Engine)** — Bundled Swift/Rust native core with a 300Hz input channel, real-time Desktop HUD overlay, action replay, and unified Control Center for safe cross-app GUI automation.
- **Local & Cloud Voice Pipeline** — Combines `sherpa-onnx` offline speech processing with cloud voice providers for natural voice-driven workflows.

### 🤖 External CLI Orchestration (ACP) & Developer Tooling

- **12-CLI ACP Catalog** — Discover, configure, and orchestrate external CLI coding agents over Agent Client Protocol (ACP) with concurrent sessions, session resume (`resumeSessionId`), and folded CLI permission modes.
- **CodeGraph (TypeScript / WASM) & Code Wiki** — Built-in multi-language AST indexing, symbol/reference graph powered by `web-tree-sitter` (zero .NET dependency), and workspace Code Wiki.
- **Git & Worktree Lifecycle** — Built-in Git diff viewer, change review, dedicated Worktree management panel with cleanliness audit, branch isolation, and one-click handoff to external agents.
- **Integrated Terminal & Usage Export** — `node-pty` + `xterm.js` workspace terminal dock with clickable file/line links, plus token and cost breakdowns by project and model with CSV and HTML report export.

### 🌐 SSH Workbench, Remote Desktop & Mobile Nodes

- **Unified Remote Workspace** — Manage **SSH**, **Direct Protocols (Windows RDP / macOS VNC)**, **Ola Remote Devices (WebRTC)**, and **Mobile Nodes** directly inside Ola:
  - **SSH & Dual-Pane SFTP** — Multi-host manager with ProxyJump, OpenSSH import/export, `xterm.js` interactive shells, dual-pane comparison, and resumable transfers.
  - **Live Port Forwarding (`-L` / `-R` / `-D`)** — Full main-process and UI lifecycle for Local, Remote, and Dynamic RFC 1928 SOCKS5 tunnels with automatic cleanup on disconnect.
  - **Secure Remote Control & E2E Pairing** — WebRTC screen sharing with macOS Screen Recording & Accessibility checks and multi-display switching; RDP with TOFU SHA-256 certificate pinning; noVNC supporting authenticated and passwordless targets; P-256 device pairing and revocation.

<p align="center">
  <img src="docs/screenshots/ssh-remote.png" alt="SSH, Direct Protocols, and Remote Devices Workbench" width="88%">
</p>

### 🧩 Automation, Extensions & Multimodal Surfaces

- **MCP Client** — Connect stdio, SSE, and streamable-HTTP Model Context Protocol servers with OAuth loopback auth, preflight checks, auto-connect, and large-result file offloading.
- **Extension Host & Built-In Plugins** — Supports declarative HTTP tools and isolated child-process JS sandboxes (`ELECTRON_RUN_AS_NODE=1`, stripped environment, timeout enforcement) with dedicated workbench pages and tool bridges. Ships with built-in extensions including Local Model Hub (`ola-local-model-hub`), Job Apply Assistant (`ola-job-apply`), and **Ziwei Fortune (`ola-ziwei`, standalone chart workbench + daily push notifications)**.
- **Automation Hooks & Cron Agent** — Policy/audit tool hooks (`HooksService`) and background scheduled Cron tasks with retry tracking and multi-channel delivery.
- **WebDAV Sync, Credential Vault & Creative Surfaces** — 3-way merge WebDAV state sync with per-record conflict resolution, encrypted local credential vault, built-in Browser webview, Draw / Node Canvas, AI Translation, and configurable Desktop Pet.

<p align="center">
  <img src="docs/screenshots/extensions-multimodal.png" alt="Built-in Extension Standalone Workbench Example" width="88%">
</p>

### 💬 Messaging Channels (8 Platforms)

Interact with your agents or receive Cron/execution deliveries directly across major messaging platforms:

| Platform      | Support | Platform            | Support |
| ------------- | ------- | ------------------- | ------- |
| Feishu / Lark | ✅      | Telegram            | ✅      |
| DingTalk      | ✅      | WeCom (WeChat Work) | ✅      |
| Discord       | ✅      | WeChat Official     | ✅      |
| QQ            | ✅      | WhatsApp            | ✅      |

### ⏰ Persistence & Internationalization

- **SQLite `BusinessRepository`** — Messages, sessions, projects, tasks, billing, and SSH/remote configs persist locally with versioned, append-only migrations.
- **16 Languages via `i18next`** — Full English (`en`) and Simplified Chinese (`zh`) coverage alongside 14 additional locales.

---

## 🏗️ Architecture

```
Renderer (React 19 + Zustand)  ←── contextBridge / MessagePack IPC ──→  Main Process (Electron)
         │                                                                       │
   UI Surfaces (5-Mode Chat, Ola Core, ACP, Git, SSH, Remote, Extensions)  IPC, Desktop Engine, Local LLM, Voice, Auth & Hardware
         │                                                                       │
         └──────────────────────────→  Isolated Agent Runtime (utilityProcess) ←─┴── Reverse RPC
                                              │
                                  Agent Loop · CodeGraph WASM · Scheduler · SQLite
```

```text
src/
├── main/           # Electron Main: IPC, ACP, Desktop Engine, Local LLM, Voice, Channels, Cron, DB, Extensions, Hooks, MCP, Remote, SSH, Sync, Wiki
├── preload/        # Minimal contextBridge surface
├── runtime/        # Isolated TypeScript agent runtime, providers, storage, CodeGraph
├── renderer/src/   # React 19 UI (components, hooks, lib, locales, stores)
└── shared/         # Cross-process TypeScript contracts (IPC, 5-Mode Policy, ACP, Git Worktree, MessagePack)
```

---

## 🛠️ Quick Start

**Prerequisites:** Node.js ≥ 22 and npm ≥ 10. Native build tools are only needed to rebuild Electron native modules on `postinstall` and compile the native desktop engine; CodeGraph runs on TypeScript/WASM.

```bash
git clone https://github.com/Leevity/Ola.git
cd Ola
npm install
npm run dev
```

### Key Commands

| Command                        | Description                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `npm run dev`                  | Start Electron + Vite with hot reload                                         |
| `npm run build`                | Typecheck then build Main, Preload, Renderer, and Runtime                     |
| `npm run build:desktop-native` | Build the bundled Swift / Rust native desktop engine                          |
| `npm run build:win`            | Build Windows installer (`electron-builder`)                                  |
| `npm run build:mac`            | Build macOS `.dmg` / `.zip`                                                   |
| `npm run build:linux`          | Build Linux `.AppImage` / `.deb`                                              |
| `npm run lint`                 | Static analysis with Biome                                                    |
| `npm run format`               | Auto-format codebase with Biome                                               |
| `npm run typecheck`            | TypeScript check (`tsconfig.node.json` & `tsconfig.web.json`)                 |
| `npm run typecheck:runtime`    | TypeScript check for the isolated Agent runtime and tests                     |
| `npm run test:runtime`         | Run Vitest behavioral & contract test suite (`tests/runtime/`)                |
| `npm run test:desktop-engine`  | Run native desktop engine and authorization test suites                       |
| `npm run verify:i18n`          | Strict i18n catalog audit across namespaces                                   |
| `npm run verify:local-ci`      | Run the full CI quality + desktop-smoke gates locally (`:fast` for quick run) |

> **Data directory:** `~/.ola/` — SQLite database, config, credentials, extensions, agents, skills, local models, and logs (never commit its contents).

---

## 🌟 Use Cases

- **Autonomous coding & multi-agent orchestration** — Switch seamlessly across `plan`, `code`, and `acp` modes, isolate branches with Git Worktrees, or delegate tasks to external ACP CLI agents via `@agent`.
- **Desktop automation & on-device diagnostics** — Automate cross-app desktop workflows with the native desktop engine and run instant environment checks, MCP diagnostics, or daily briefings via Ola Core.
- **Server ops & cross-device remote access** — Manage Linux hosts over SSH (`-L`/`-R`/`-D` tunnels + dual-pane SFTP) or connect directly to Windows RDP, macOS VNC, WebRTC remote devices, and mobile nodes.
- **Scheduled ops, team alerts & personal workflows** — Run Cron background agents that deliver updates to Feishu, DingTalk, WeCom, Discord, or Telegram, and extend your workspace with sandboxed plugins and multimodal tools.

## 📖 Documentation & Contributing

- Full documentation site: **[lbxai.cn](https://lbxai.cn/)**
- Developer guide, module rules, and Conventional Commits specification: [AGENTS.md](AGENTS.md)
- Local CI mirror and pre-push verification guide: [docs/local-ci-mirror.md](docs/local-ci-mirror.md)

## 📜 License

[Apache License 2.0](LICENSE)

---

<div align="center">

⭐ If this project helps you, please consider giving it a star.

Made with ❤️ by the **Ola** Team

</div>
