<p align="center">
  <a href="https://github.com/Leevity/Ola">
    <img src="resources/icon.png" alt="Ola" width="120" height="120">
  </a>
  <h1 align="center">Ola</h1>
  <p align="center">
    <strong>本地优先的多智能体 AI 协作桌面平台</strong><br>
    将 5 种对话执行模式、原生桌面操控、端侧小模型诊断、外部 CLI 编排（ACP）、SSH / 远程桌面运维、定时自动化与多 IM 通道统一到自然语言工作流中。
  </p>
</p>

<p align="center">
  <a href="README.md">English</a> •
  <a href="#为什么选择-ola">为什么选择</a> •
  <a href="#核心特性">核心特性</a> •
  <a href="#系统架构">系统架构</a> •
  <a href="#快速开始">快速开始</a> •
  <a href="https://lbxai.cn/">主页</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-Apache_2.0-green" alt="License">
  <img src="https://img.shields.io/badge/Version-1.1.3-orange" alt="Version">
  <img src="https://img.shields.io/github/stars/Leevity/Ola?style=social" alt="Stars">
  <img src="https://img.shields.io/github/forks/Leevity/Ola?style=social" alt="Forks">
</p>

<p align="center">
  <img src="docs/screenshots/hero-workbench.png" alt="Ola 主工作台" width="100%">
</p>

---

## 🚀 为什么选择 Ola？

大多数 AI 对话工具与你的真实工作环境是割裂的，大量时间消耗在窗口间复制代码、日志和终端输出。

**Ola 将智能体直接放进你的本地与远程工作区：**

- **直连文件系统与代码仓库** — 在授权范围内直接读写文件、审查代码差异（Diff），并管理隔离的 Git Worktree 分支。
- **跨应用桌面操控与语音交互** — 内置原生桌面引擎（Swift / Rust）与本地/云端语音管线，既能操作本机界面，也能通过语音自然下达指令。
- **本地与远程一体化执行** — 内置工程终端、SSH、双窗格 SFTP、端口转发，以及 RDP / VNC / WebRTC 远程桌面与移动节点接入。
- **进程隔离与人在回路（Human-in-the-loop）** — TypeScript Agent 运行时独立运行在 Electron `utilityProcess` 中，通过 MessagePack 二进制 IPC、工具审批、Hooks 门禁与 5 种模式权限边界守护每一步关键操作。

---

## ✨ 核心特性

### ⚙️ 隔离运行时与 5 种对话模式

- **四层 Electron 架构** — Electron 主进程、极简 Preload 安全桥、React 19 + Zustand 渲染层，以及运行在 `utilityProcess` 中的独立 TypeScript Agent 运行时。
- **5 种模式按场景精准控权** — 在输入框底部随时切换，并支持设为新会话默认：

| 模式      | 界面名称 | 用途与权限边界                                                                               |
| --------- | -------- | -------------------------------------------------------------------------------------------- |
| `chat`    | 问答     | 只读问答、信息检索、读屏与轻量分析，不自动写入或修改本地文件。                               |
| `execute` | 通用执行 | 面向日常办公与跨工具自动化的自主 Agent：文件、浏览器、原生桌面操控、MCP 与扩展，保留审批。   |
| `code`    | 编程     | 面向软件工程的自主编程模式：代码检索、CodeGraph、文件修改、差异审查、终端构建测试与 Git 流。 |
| `plan`    | 计划     | 先做只读调研与澄清，仅允许在 `.plan/*.md` 内起草可审阅的实施计划，不直接修改业务代码。       |
| `acp`     | ACP 编排 | 由 Ola 总控只读调研，通过 `@agent` 提及与 `Task`/`Agent` 将任务委派给外部 ACP CLI 与子代理。 |

<p align="center">
  <img src="docs/screenshots/modes-and-dev.png" alt="Ola 五种对话模式切换" width="88%">
</p>

- **目标追踪与分层记忆** — 支持带 Token 统计的会话级目标（Goals）追踪，以及全局 `SOUL.md` / `USER.md` / `MEMORY.md` 叠加项目级 `.agents/` 与 `AGENTS.md` 规则覆盖。
- **子智能体与团队协同** — 内置 25 个预设子智能体、19 个快捷指令、19 个内置技能与 Souls 人格配置；支持 `@agent` 点名调度、`TaskCreate`/`TaskUpdate` 拆解与多 Agent 团队协作。

### 🧠 端侧小模型引擎与「小欧助理」（Ola Core）

- **独立居中诊断弹窗（`⌘⇧O`）** — 与主对话完全隔离，支持一键环境体检、报错排查、MCP 连接诊断与每日 18:00 定时简报。
- **端侧 0.5B 推理 + 云端自动兜底** — 内置本地模型管理中心（基于 `llama.cpp` 生态），本地未启用时自动回退至已配置的云端模型或已登录 Ola 账号的托管额度模型，并提供一键跳转修复引导。

<p align="center">
  <img src="docs/screenshots/ola-core-modal.png" alt="小欧助理（Ola Core）居中弹窗" width="88%">
</p>

### 🖥️ 原生桌面操控引擎与语音管线

- **原生桌面操控（Desktop Engine）** — 集成 Swift / Rust 原生核心、300Hz 键鼠输入通道、桌面 HUD 实时悬浮反馈、操作回放与统一控制中心，打通 GUI 视觉理解与安全键鼠执行。
- **本地 + 云端语音管线（Voice）** — 集成 `sherpa-onnx` 本地离线语音能力与云端语音接口，支持在对话与日常操作中直接语音输入与播报。

### 🤖 外部 CLI 编排（ACP）与研发工具链

- **12 种外部 CLI 智能体（ACP）** — 基于 Agent Client Protocol（ACP）自动发现并编排外部编程 CLI，支持多会话并发、断点恢复（`resumeSessionId`）与权限模式折叠。
- **CodeGraph（TypeScript / WASM）与 Code Wiki** — 基于 `web-tree-sitter` 的多语言 AST 索引、符号引用图谱与代码知识库（零 .NET 运行时依赖）。
- **Git 与 Worktree 生命周期面板** — 内置 Git 变更对比、分支隔离 Worktree 管理、工作区健康度审计与一键交接至外部 Agent。
- **集成工程终端与账单统计** — 基于 `node-pty` + `xterm.js` 的停靠终端（支持文件路径/行列号点击跳转）；支持按项目、按模型统计消耗与费用，并一键导出 CSV / HTML 账单报告。

### 🌐 SSH 工作台、远程桌面与移动节点

- **统一远程工作台** — 在 Ola 内一站式管理 **SSH**、**协议直连（Windows RDP / macOS VNC）**、**Ola 远程设备（WebRTC）** 与 **移动节点**，无需切换外部远控软件：
  - **SSH 与双窗格 SFTP** — 支持多主机、跳板机（ProxyJump）、OpenSSH 导入导出、交互终端、双窗格对比与断点续传。
  - **完整端口转发（`-L` / `-R` / `-D`）** — 主进程与 UI 打通本地转发、远程转发与动态 RFC 1928 SOCKS5 代理，断开时自动回收隧道。
  - **安全远控与端到端配对** — WebRTC 屏幕共享支持 macOS 双权限检测与多屏切换；RDP 支持 TOFU SHA-256 证书指纹固定；noVNC 支持有密码/无密码目标；支持 P-256 端到端设备指纹配对与一键撤销。

<p align="center">
  <img src="docs/screenshots/ssh-remote.png" alt="SSH、协议直连与远程设备工作台" width="88%">
</p>

### 🧩 自动化、扩展生态与多模态工作台

- **MCP 客户端** — 支持 stdio、SSE 与 streamable-HTTP MCP 服务，内置 OAuth 回调、连接预检、自动重连及超长结果落盘读取。
- **扩展宿主与内置场景插件** — 支持声明式 HTTP 工具与独立子进程 JS 沙箱（`ELECTRON_RUN_AS_NODE=1`、剥离宿主环境变量、`require` 拦截与超时强杀），并允许扩展注册独立工作台页面与工具桥接；内置本地模型中心、求职投递助手、**紫微运势（独立排盘、防哄反测对话与每日系统通知推送）**等开箱即用扩展。
- **自动化 Hooks 与 Cron 定时任务** — 默认开启工具调用前后的策略拦截与审计 Hooks；支持 Cron 周期性/一次性后台 Agent 任务与失败重试交付。
- **WebDAV 同步、凭据保险箱与多模态工具** — 基于三方合并与逐条冲突解决的 WebDAV 跨设备同步、本地加密凭据库，以及内置浏览器 Webview、节点绘图画布（Draw / Node Canvas）、AI 翻译与可自定义桌面宠物。

<p align="center">
  <img src="docs/screenshots/extensions-multimodal.png" alt="内置扩展独立工作台示例（紫微运势）" width="88%">
</p>

### 💬 多 IM 通讯通道（8 大平台）

支持在主流通讯软件中直接交互或接收 Cron / 后台任务的执行结果推送：

| 平台        | 支持 | 平台       | 支持 |
| ----------- | ---- | ---------- | ---- |
| 飞书 / Lark | ✅   | Telegram   | ✅   |
| 钉钉        | ✅   | 企业微信   | ✅   |
| Discord     | ✅   | 微信公众号 | ✅   |
| QQ          | ✅   | WhatsApp   | ✅   |

### ⏰ 数据持久化与国际化

- **SQLite `BusinessRepository`** — 会话、消息、项目、任务、账单与 SSH/远控配置全部本地持久化，并通过版本化台账执行安全迁移。
- **16 种语言支持（`i18next`）** — 简体中文（`zh`）与英文（`en`）全覆盖，同时内置其余 14 种语言词典。

---

## 🏗️ 系统架构

```
渲染进程 (React 19 + Zustand)  ←── contextBridge / MessagePack IPC ──→  Electron 主进程
         │                                                                       │
   UI 视图（5 模式对话 / 小欧助理 / ACP / Git / SSH / 远控 / 扩展页）      IPC、桌面引擎、端侧模型、语音、凭据与硬件
         │                                                                       │
         └──────────────────────────→  独立 Agent 运行时 (utilityProcess) ←──────┴── 反向 RPC
                                              │
                                  Agent 循环 · CodeGraph WASM · 调度器 · SQLite
```

```text
src/
├── main/           # Electron 主进程：IPC、ACP、桌面引擎、端侧模型、语音、多平台通道、Cron、DB、扩展、Hooks、MCP、远控、SSH、同步、Wiki
├── preload/        # 最小暴露面 contextBridge 安全桥接
├── runtime/        # 独立 TypeScript Agent 运行时、模型提供商、存储与 CodeGraph
├── renderer/src/   # React 19 UI（components / hooks / lib / locales / stores）
└── shared/         # 跨进程共享契约（IPC 通道、5 模式策略、ACP、Git Worktree、MessagePack）
```

---

## 🛠️ 快速开始

**环境要求：** Node.js ≥ 22、npm ≥ 10；原生构建工具链仅用于 `postinstall` 重建 Electron 原生模块及编译桌面操控原生核心，CodeGraph 基于 TypeScript / WASM 运行，无需额外桌面后端环境。

```bash
git clone https://github.com/Leevity/Ola.git
cd Ola
npm install
npm run dev
```

### 常用命令

| 命令                           | 说明                                                        |
| ------------------------------ | ----------------------------------------------------------- |
| `npm run dev`                  | 启动 Electron + Vite 热重载开发环境                         |
| `npm run build`                | 类型检查并构建主进程、Preload、渲染进程与独立 Runtime       |
| `npm run build:desktop-native` | 编译 Swift / Rust 原生桌面操控核心                          |
| `npm run build:win`            | 构建 Windows 安装包（`electron-builder`）                   |
| `npm run build:mac`            | 构建 macOS `.dmg` / `.zip`                                  |
| `npm run build:linux`          | 构建 Linux `.AppImage` / `.deb`                             |
| `npm run lint`                 | 使用 Biome 执行静态代码检查                                 |
| `npm run format`               | 使用 Biome 自动格式化代码                                   |
| `npm run typecheck`            | TypeScript 类型检查（主进程 & 渲染进程）                    |
| `npm run typecheck:runtime`    | 独立 Agent 运行时与测试集类型检查                           |
| `npm run test:runtime`         | 运行 Vitest 行为与契约测试集（`tests/runtime/`）            |
| `npm run test:desktop-engine`  | 运行原生桌面操控引擎与权限授权测试                          |
| `npm run verify:i18n`          | 执行严格的 i18n 词条完整性审计                              |
| `npm run verify:local-ci`      | 本地运行完整 CI 门禁（快速校验可用 `verify:local-ci:fast`） |

> **数据目录：** `~/.ola/` — 本地 SQLite 数据库、配置、加密凭据、扩展、智能体、端侧模型与运行日志（请勿提交至版本库）。

---

## 🌟 典型使用场景

- **自主编程与多代理协作** — 在 `plan` / `code` / `acp` 模式间按需切换，借助 Git Worktree 隔离分支风险，或通过 `@agent` 委派外部 ACP CLI 协同重构与审查。
- **跨应用桌面自动化与端侧自检** — 用原生桌面引擎完成跨软件操作，并通过「小欧助理」随时做本地环境体检、MCP 排障与每日简报汇总。
- **服务器运维与跨设备远控** — 在同一工作台内通过 SSH、双窗格 SFTP、`-L`/`-R`/`-D` 隧道管理主机，或直连 Windows RDP、macOS VNC、WebRTC 远程设备与移动节点。
- **定时巡检、团队推送与个人工作流** — 用 Cron 后台 Agent 定时巡检并将结论推送至飞书、钉钉、企业微信、Discord 或 Telegram，同时通过沙箱扩展与多模态画布定制个人效率工具。

## 📖 文档与参与贡献

- 完整文档站点：**[lbxai.cn](https://lbxai.cn/)**
- 开发规范、架构边界与 Conventional Commits 提交格式请参阅：[AGENTS.md](AGENTS.md)
- 本地 CI 镜像与提交前验证说明请参阅：[docs/local-ci-mirror.md](docs/local-ci-mirror.md)

## 📜 许可证

[Apache License 2.0](LICENSE)

---

<div align="center">

⭐ 如果这个项目对你有帮助，欢迎点亮一颗 Star。

由 **Ola** 团队倾情打造 ❤️

</div>
