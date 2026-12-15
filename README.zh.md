<p align="center">
  <a href="https://github.com/Leevity/Ola">
    <img src="resources/icon.png" alt="Ola" width="120" height="120">
  </a>
  <h1 align="center">Ola</h1>
  <p align="center">
    <strong>本地优先的多智能体 AI 协作桌面平台</strong><br>
    将自主编程、外部 CLI 智能体（ACP）、SSH / 远程桌面运维、定时自动化与多 IM 通道统一到自然语言工作流中。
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
  <img src="https://img.shields.io/badge/Version-1.0.9-orange" alt="Version">
  <img src="https://img.shields.io/github/stars/Leevity/Ola?style=social" alt="Stars">
  <img src="https://img.shields.io/github/forks/Leevity/Ola?style=social" alt="Forks">
</p>

---

## 🚀 为什么选择 Ola？

大多数 AI 对话工具与你的真实工作环境是割裂的，大量时间消耗在窗口间复制代码、日志和终端输出。

**Ola 将智能体直接放进你的本地与远程工作区：**

- **直连文件系统与代码仓库** — 在授权范围内直接读写文件、审查代码差异（Diff），并管理隔离的 Git Worktree 分支。
- **本地与远程一体化执行** — 内置本地终端、SSH 会话、双窗格 SFTP 传输与端口转发，无需离开应用即可完成运维。
- **进程隔离的 Agent 运行时** — TypeScript 运行时独立运行在 Electron `utilityProcess` 中，通过 MessagePack 二进制 IPC 与反向 RPC 严格管控桌面和凭证边界。
- **人在回路（Human-in-the-loop）** — 工具调用审批、自动化 Hooks 策略门禁与权限模式让你始终掌控每一步关键操作。

---

## ✨ 核心特性

### ⚙️ 隔离运行时与 Agent 模式

- **四层 Electron 架构** — Electron 主进程、极简 Preload 安全桥、React 19 + Zustand 渲染层，以及运行在 `utilityProcess` 中的独立 TypeScript Agent 运行时。
- **工作 / 代码场景与多模式切换** — 根据任务复杂度灵活选择执行方式：

| 模式      | 用途                                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------------------- |
| `chat`    | 默认对话模式，适合日常问答、检索与轻量协作。                                                               |
| `clarify` | 先提问澄清需求、消除歧义，在修改代码前生成可审阅的结构化方案。                                             |
| `execute` | 完整自主 Agent：代码检索、文件读写、Shell、浏览器、子智能体派发与团队协同（旧 `cowork`/`code` 自动归并）。 |

- **Plan Mode 与目标追踪** — 支持 `EnterPlanMode` → `ExitPlanMode` 结构化实施计划，以及带 Token 统计的会话级目标（Goals）追踪。
- **分层记忆系统** — 全局 `SOUL.md` / `USER.md` / `MEMORY.md`，叠加项目级 `.agents/` 与 `AGENTS.md` 规则覆盖。
- **子智能体与团队协同** — 通过 `TaskCreate`/`TaskUpdate` 拆解任务、并行派生子智能体，并通过共享消息机制协同多 Agent 团队。

### 🤖 外部 CLI 智能体接入（ACP）

- **12 种 CLI 目录支持** — 基于 Agent Client Protocol（ACP）自动发现、配置并调度外部编程 CLI 工具。
- **多会话生命周期管理** — 支持多会话并发切换、断点恢复（`resumeSessionId`）、Markdown 与代码块渲染，以及外部 CLI 权限模式折叠。

### 🛠️ 研发与工作区工具链

- **CodeGraph（TypeScript / WASM）** — 基于 `web-tree-sitter` 的多语言 AST 索引与代码图谱能力（零 .NET 运行时依赖）。
- **Git 与 Worktree 生命周期面板** — 内置 Git 变更对比与独立 Worktree 管理面板，支持工作区健康度审计、目录隔离与一键交接至外部 Agent。
- **集成终端体验** — 基于 `node-pty` + `xterm.js` 的工程终端停靠栏，支持文件路径/行列号链接点击跳转与同步输出防抖渲染。
- **用量与账单统计导出** — 按项目、按模型统计消耗与费用（支持近 7 天 / 近 30 天 / 本月 / 上月筛选），支持一键导出 CSV 与 HTML 账单报告。

### 🌐 SSH 工作台与远程桌面控制

- **SSH 与双窗格 SFTP** — 支持多主机与跳板机（ProxyJump）配置、OpenSSH 导入导出、`xterm.js` 交互终端，以及双窗格对比、断点续传与远程跨机拷贝。
- **完整端口转发运行时（`-L` / `-R` / `-D`）** — 主进程与 UI 全面打通本地转发（`-L`）、远程转发（`-R`）与动态 RFC 1928 SOCKS5 代理（`-D`），并在断开 SSH 时自动回收所有隧道资源。
- **远程桌面与端到端设备安全**：
  - **WebRTC 屏幕共享与键鼠操控** — 支持 macOS 屏幕录制与辅助功能双权限检测与一键跳转授权、多显示器切换同步坐标、控制端 ICE 重连恢复。
  - **RDP 与 noVNC 客户端** — 内置 RDP 桥接并支持 TOFU SHA-256 证书指纹固定（Pinning）；noVNC 查看器完整支持有密码与无密码（`None`）目标主机。
  - **P-256 端到端设备配对** — 在远控界面提供本机 P-256 设备指纹展示、已配对设备列表查看与一键撤销（`RemoteE2ePeersCard`）。

### 🧩 自动化、扩展生态与安全同步

- **MCP 客户端** — 支持 stdio、SSE 与 streamable-HTTP MCP 服务，内置 OAuth 回调、连接预检、自动重连及超长结果自动落盘读取。
- **技能市场与自定义扩展** — 支持从技能市场安装领域技能；自定义扩展同时支持声明式 HTTP 工具与独立子进程 JS 沙箱（`ELECTRON_RUN_AS_NODE=1`、剥离宿主环境变量、`require` 拦截与强杀超时控制）。
- **自动化 Hooks 与 Cron 定时任务** — 默认开启工具调用前后的策略拦截与审计 Hooks，并支持 Cron 周期性/一次性后台 Agent 任务与失败重试交付。
- **WebDAV 跨设备同步与凭据保险箱** — 基于三方合并与逐条冲突解决的 WebDAV 状态同步，搭配本地加密凭据存储。
- **多模态与桌面伙伴** — 内置浏览器 Webview、绘图与节点画布（Node Canvas）、AI 翻译及可自定义的桌面宠物。

### 💬 多 IM 通讯通道（8 大平台）

支持在主流通讯软件中直接交互或接收 Cron / 后台任务的执行结果推送：

| 平台        | 支持 | 平台       | 支持 |
| ----------- | ---- | ---------- | ---- |
| 飞书 / Lark | ✅   | Telegram   | ✅   |
| 钉钉        | ✅   | 企业微信   | ✅   |
| Discord     | ✅   | 微信公众号 | ✅   |
| QQ          | ✅   | WhatsApp   | ✅   |

### ⏰ 数据持久化与国际化

- **SQLite `BusinessRepository`** — 会话、消息、项目、任务、账单与 SSH 配置全部本地持久化，并通过版本化台账严格执行安全迁移。
- **16 种语言支持（`i18next`）** — 简体中文（`zh`）与英文（`en`）全覆盖，同时提供其余 14 种语言词典。

---

## 🏗️ 系统架构

```
渲染进程 (React 19 + Zustand)  ←── contextBridge / MessagePack IPC ──→  Electron 主进程
         │                                                                       │
   UI 视图（对话 / ACP / Git / SSH / 远控 / 设置）                      IPC 路由、凭据授权与系统硬件交互
         │                                                                       │
         └──────────────────────────→  独立 Agent 运行时 (utilityProcess) ←──────┴── 反向 RPC
                                              │
                                  Agent 循环 · CodeGraph WASM · 调度器 · SQLite
```

```text
src/
├── main/           # Electron 主进程：IPC、ACP、多平台通道、Cron、数据库、扩展、Hooks、MCP、远控、SSH、同步
├── preload/        # 最小暴露面 contextBridge 安全桥接
├── runtime/        # 独立 TypeScript Agent 运行时、模型提供商、存储与 CodeGraph
├── renderer/src/   # React 19 UI（components / hooks / lib / locales / stores）
└── shared/         # 跨进程共享契约（IPC 通道、ACP、Git Worktree、MessagePack）
```

---

## 🛠️ 快速开始

**环境要求：** Node.js ≥ 22、npm ≥ 10；原生构建工具链仅用于 `postinstall` 阶段重建 Electron 原生模块，CodeGraph 基于 TypeScript / WASM 运行，无需额外桌面后端环境。

```bash
git clone https://github.com/Leevity/Ola.git
cd Ola
npm install
npm run dev
```

### 常用命令

| 命令                          | 说明                                                  |
| ----------------------------- | ----------------------------------------------------- |
| `npm run dev`                 | 启动 Electron + Vite 热重载开发环境                   |
| `npm run build`               | 类型检查并构建主进程、Preload、渲染进程与独立 Runtime |
| `npm run build:win`           | 构建 Windows 安装包（`electron-builder`）             |
| `npm run build:mac`           | 构建 macOS `.dmg` / `.zip`                            |
| `npm run build:linux`         | 构建 Linux `.AppImage` / `.deb`                       |
| `npm run lint`                | 使用 Biome 执行静态代码检查                           |
| `npm run format`              | 使用 Biome 自动格式化代码                             |
| `npm run typecheck`           | TypeScript 类型检查（主进程 & 渲染进程）              |
| `npm run typecheck:runtime`   | 独立 Agent 运行时与测试集类型检查                     |
| `npm run test:runtime`        | 运行 Vitest 行为与契约测试集（`tests/runtime/`）      |
| `npm run verify:i18n`         | 执行严格的 i18n 词条完整性审计                        |
| `npm run verify:local-ci`     | 本地运行 CI 全部门禁（quality + desktop-smoke）       |
| `npm run verify:ts-codegraph` | 验证 TypeScript/WASM CodeGraph 运行时                 |

> **数据目录：** `~/.ola/` — 本地 SQLite 数据库、配置、加密凭据、扩展、智能体与运行日志（请勿提交至版本库）。

---

## 🌟 典型使用场景

- **自主编程与代码审查** — 直接在工程内重构与调试，借助 Git Worktree 隔离分支风险，或一键委派给外部 ACP CLI 工具协作完成。
- **服务器运维与远程协助** — 通过 SSH 交互终端、双窗格 SFTP 与 `-L`/`-R`/`-D` 隧道管理主机，或使用 WebRTC / RDP / noVNC 进行带安全校验的远程桌面操作。
- **定时巡检与团队推送** — 用 Cron 智能体定时巡检任务与日志，并将结论自动推送到飞书、钉钉、企业微信、Discord 或 Telegram。
- **研究分析与本地化工作流** — 将内置浏览器、MCP 服务、沙箱扩展与用量账单导出组合成一站式本地 AI 工作台。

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
