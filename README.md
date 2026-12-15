<p align="center">
  <a href="https://github.com/Leevity/Ola">
    <img src="resources/icon.png" alt="Ola" width="120" height="120">
  </a>
  <h1 align="center">Ola</h1>
  <p align="center">
    <strong>A local-first desktop platform for multi-agent AI collaboration</strong><br>
    Unify autonomous coding, external CLI agents, SSH/remote desktop operations, scheduled automation, and cross-platform messaging into natural language workflows.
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
  <img src="https://img.shields.io/badge/Version-1.0.9-orange" alt="Version">
  <img src="https://img.shields.io/github/stars/Leevity/Ola?style=social" alt="Stars">
  <img src="https://img.shields.io/github/forks/Leevity/Ola?style=social" alt="Forks">
</p>

---

## 🚀 Why Ola?

Most AI chat interfaces are isolated from your actual work environment. You spend half the time copy-pasting code, terminal output, and logs between windows.

**Ola brings agents directly into your workspace:**

- **Direct filesystem & repository access** — Read, write, edit, inspect diffs, and manage Git worktrees directly in your project.
- **Local & remote execution** — Run local terminals, SSH sessions, SFTP transfers, and port forwards without leaving the app.
- **Process-isolated agent runtime** — The TypeScript agent runtime runs inside an Electron `utilityProcess` with MessagePack IPC and reverse-RPC capability guards.
- **Human-in-the-loop controls** — Transparent tool approvals, automation hooks, and permission modes keep you in control of every critical action.

---

## ✨ Key Features

### ⚙️ Isolated Runtime & Agent Modes

- **4-layer Electron architecture** — Electron Main process, narrow Preload `contextBridge`, React 19 + Zustand Renderer, and an isolated TypeScript Agent Runtime hosted in `utilityProcess`.
- **Work & Code Profiles + Modes** — Choose the right workflow for every task:

| Mode      | Purpose                                                                                                                                |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `chat`    | Default conversation mode for everyday Q&A, research, and quick assistance.                                                            |
| `clarify` | Ask grounded clarifying questions, resolve ambiguity, and produce a reviewable plan before making edits.                               |
| `execute` | Full autonomous agent with file I/O, code search, shell, browser, sub-agent delegation, and teams (normalizes legacy `cowork`/`code`). |

- **Plan Mode & Goal Tracking** — Structured `EnterPlanMode` → `ExitPlanMode` implementation plans plus session-level goals with token tracking.
- **Layered Memory** — Global `SOUL.md` / `USER.md` / `MEMORY.md` alongside project-level `.agents/` and `AGENTS.md` overrides.
- **Sub-Agents & Agent Teams** — Decompose tasks via `TaskCreate`/`TaskUpdate`, spawn parallel sub-agents, and coordinate Agent Teams with shared messaging.

### 🤖 External CLI Agents (ACP)

- **12-CLI Catalog** — Discover, configure, and run external CLI coding agents over Agent Client Protocol (ACP).
- **Multi-Session Lifecycle** — Switch between concurrent ACP sessions, resume prior sessions (`resumeSessionId`), inspect structured Markdown/code output, and fold CLI permission modes cleanly.

### 🛠️ Developer & Workspace Tooling

- **CodeGraph (TypeScript / WASM)** — Built-in multi-language AST indexing and symbol/reference graph powered by `web-tree-sitter` (zero .NET dependency).
- **Git & Worktree Lifecycle** — Built-in Git diff viewer, change review, and dedicated Worktree management panel with cleanliness audit, branch isolation, and one-click handoff to external agents.
- **Integrated Terminal** — `node-pty` + `xterm.js` workspace terminal dock with clickable file/line link resolution (`terminal-link-resolver`) and synchronized output buffering.
- **Usage & Billing Export** — Track token consumption and cost breakdowns by project and model across preset date ranges (7d / 30d / This month / Last month), with one-click CSV and HTML report export.

### 🌐 SSH Workbench & Remote Desktop

- **SSH & SFTP Workbench** — Multi-host connection manager (with ProxyJump and OpenSSH import/export), `xterm.js` interactive shells, and dual-pane SFTP browse/compare/resumable transfer tasks.
- **Live Port Forwarding (`-L` / `-R` / `-D`)** — Full runtime management directly in UI and main process for Local forwarding (`-L`), Remote forwarding (`-R`), and Dynamic RFC 1928 SOCKS5 proxies (`-D`) with automatic session teardown cleanup.
- **Remote Desktop & End-to-End Security**:
  - **WebRTC Screen Sharing & Control** — Live screen capture and mouse/keyboard control with macOS Screen Recording & Accessibility dual permission detection, display switching, and ICE restart recovery.
  - **RDP & noVNC Clients** — Built-in RDP bridge with TOFU SHA-256 certificate pinning, plus noVNC viewer supporting both authenticated and passwordless (`None`) VNC targets.
  - **P-256 End-to-End Pairing** — Persistent peer trust management (`RemoteE2ePeersCard`) with device ID display, paired peer listing, and one-click revocation.

### 🧩 Automation, Extensions & Ecosystem

- **MCP Client** — Connect stdio, SSE, and streamable-HTTP Model Context Protocol servers with OAuth loopback authentication, preflight checks, auto-connect, and large-result file offloading.
- **Skills & Custom Extensions** — Install skills from the Skills Market or build extensions with declarative HTTP tools and an isolated child-process JS sandbox (`ELECTRON_RUN_AS_NODE=1`, stripped environment, timeout enforcement).
- **Automation Hooks & Cron Agent** — Policy/audit tool hooks (`HooksService`) and background scheduled Cron tasks with retry tracking and multi-channel delivery.
- **WebDAV Sync & Credential Vault** — 3-way merge WebDAV state sync across devices with per-record conflict resolution, plus encrypted local credential storage.
- **Creative & Companion Surfaces** — Built-in Browser webview, Draw / Node Canvas image workflows, AI Translation, and configurable Desktop Pet.

### 💬 Messaging Channels (8 Platforms)

Reach your agents or receive Cron/execution deliveries directly across major messaging platforms:

| Platform      | Support | Platform            | Support |
| ------------- | ------- | ------------------- | ------- |
| Feishu / Lark | ✅      | Telegram            | ✅      |
| DingTalk      | ✅      | WeCom (WeChat Work) | ✅      |
| Discord       | ✅      | WeChat Official     | ✅      |
| QQ            | ✅      | WhatsApp            | ✅      |

### ⏰ Persistence & Internationalization

- **SQLite `BusinessRepository`** — Messages, sessions, projects, tasks, billing, and SSH configs persist locally with versioned, append-only migrations.
- **16 Languages via `i18next`** — Full English (`en`) and Simplified Chinese (`zh`) coverage alongside 14 additional locales.

---

## 🏗️ Architecture

```
Renderer (React 19 + Zustand)  ←── contextBridge / MessagePack IPC ──→  Main Process (Electron)
         │                                                                       │
   UI Surfaces (Chat, ACP, Git, SSH, Remote, Settings)                    IPC Handlers, Auth & Hardware
         │                                                                       │
         └──────────────────────────→  Isolated Agent Runtime (utilityProcess) ←─┴── Reverse RPC
                                              │
                                  Agent Loop · CodeGraph WASM · Scheduler · SQLite
```

```text
src/
├── main/           # Electron Main: IPC handlers, ACP, channels, cron, db, extensions, hooks, mcp, remote, ssh, sync
├── preload/        # Minimal contextBridge surface
├── runtime/        # Isolated TypeScript agent runtime, providers, storage, CodeGraph
├── renderer/src/   # React 19 UI (components, hooks, lib, locales, stores)
└── shared/         # Cross-process TypeScript contracts (IPC, ACP, Git Worktree, MessagePack)
```

---

## 🛠️ Quick Start

**Prerequisites:** Node.js ≥ 22 and npm ≥ 10. Native build tools are only needed to rebuild Electron native modules on `postinstall`; CodeGraph runs on TypeScript/WASM.

```bash
git clone https://github.com/Leevity/Ola.git
cd Ola
npm install
npm run dev
```

### Key Commands

| Command                       | Description                                                    |
| ----------------------------- | -------------------------------------------------------------- |
| `npm run dev`                 | Start Electron + Vite with hot reload                          |
| `npm run build`               | Typecheck then build Main, Preload, Renderer, and Runtime      |
| `npm run build:win`           | Build Windows installer (`electron-builder`)                   |
| `npm run build:mac`           | Build macOS `.dmg` / `.zip`                                    |
| `npm run build:linux`         | Build Linux `.AppImage` / `.deb`                               |
| `npm run lint`                | Static analysis with Biome                                     |
| `npm run format`              | Auto-format codebase with Biome                                |
| `npm run typecheck`           | TypeScript check (`tsconfig.node.json` & `tsconfig.web.json`)  |
| `npm run typecheck:runtime`   | TypeScript check for the isolated Agent runtime and tests      |
| `npm run test:runtime`        | Run Vitest behavioral & contract test suite (`tests/runtime/`) |
| `npm run verify:i18n`         | Strict i18n catalog audit across namespaces                    |
| `npm run verify:local-ci`     | Run the full CI quality + desktop-smoke gates locally          |
| `npm run verify:ts-codegraph` | Verify the TypeScript/WASM CodeGraph runtime                   |

> **Data directory:** `~/.ola/` — SQLite database, config, credentials, extensions, agents, skills, and logs (never commit its contents).

---

## 🌟 Use Cases

- **Autonomous coding & review** — Refactor codebases, isolate branches with Git Worktrees, or delegate tasks to external ACP CLI agents.
- **Server ops & remote desktop** — Manage Linux hosts over SSH (`-L`/`-R`/`-D` tunnels + dual-pane SFTP) or access remote desktops via WebRTC/RDP/noVNC.
- **Scheduled ops & team alerts** — Run Cron background agents to monitor workflows and report results to Feishu, DingTalk, WeCom, Discord, or Telegram.
- **Research & multi-step workflows** — Combine built-in Browser, MCP servers, sandboxed extensions, and billing exports in one local workspace.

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
