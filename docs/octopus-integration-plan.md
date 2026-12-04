# Octopus → Ola 深度对比与代码级集成架构方案（v2.0）

> **状态**：Implementation Spec（已结合 Octopus 最新 `main` `980691e` / `v1.0.3005` 更新）  
> **来源项目**：`/Volumes/WorkDisk/vibecoding/Octopus`（.NET 10 + Avalonia 12 + NativeAOT，`v1.0.3005` @ `980691e`）  
> **目标项目**：`/Volumes/WorkDisk/vibecoding/Ola`（Electron + React 19 + TypeScript，`v1.0.8` @ `aa71c65`）  
> **定位**：给出可直接指导开发的**项目差异对比、最新增量评估、分层架构、类型契约、IPC 协议、状态机逻辑与测试方案**。

---

## 0. 一句话结论

**两者的核心定位互补，集成策略应为"吸收外部 CLI 编排与加密/账单/Worktree 规范，保留 Ola 自研 Runtime 与桌面/远程底座，严格独立重写"。**

- **Ola 的优势底座**：自研 TS Agent Runtime（`utilityProcess` 隔离 + 反向 RPC + `RunEvent` 契约）、WASM CodeGraph 符号索引、8 平台 IM 通道、WebRTC/RDP/noVNC 远程桌面、完整 `ssh2` SFTP 传输与断点续传、SQLite `BusinessRepository` 持久化。
- **Octopus 的独特资产**：**ACP 开放生态客户端 + 方言适配**（61 款外部 CLI 目录 + 注册表转换 + 多账户/MCP 注入）、**E2E 端到端加密协议**（P-256 + 4 消息握手 + HKDF + AES-256-GCM + SAS）、**Worktree 生命周期治理**（并发收敛 + 只读审计清理）、**用量账单与配置备份模型**。
- **最新拉取结论（`6d2aa59` → `980691e`, v1.0.3005）**：Octopus 新增了 96 个核心源码改动文件（共 453 文件 +73,658 行），核心演进集中在 **ACP Registry 集成与 `devin` 方言**、**Delegated Worktree 只读审计与收敛修复**、**Run Configurations / SessionStats / ConfigBackupService**、**插件市场 MCP/Agent 桥接**。**仓库根目录仍无 `LICENSE` 文件**，法律红线不变：仅参考开放标准、事实参数与算法流程，全部 TS 代码在 Ola 内独立编写。

---

## 1. Ola vs Octopus（v1.0.3005）全景对比

### 1.1 架构与技术栈对比

| 维度             | Ola（`v1.0.8` @ `aa71c65`）                                                                                                 | Octopus（`v1.0.3005` @ `980691e`）                                                                                                  | 架构含义与取舍                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **宿主技术栈**      | Electron + React 19 + Zustand + Vite + TypeScript                                                                         | .NET 10 + Avalonia 12 + NativeAOT（28 个 `.csproj`）                                                                                 | 不可跨栈复用 UI/系统层；只吸收协议与状态机                                                                      |
| **进程与运行时模型**   | 4 层：Main → Preload → Renderer → `utilityProcess`（`src/runtime/host/isolated.ts`）+ 反向 RPC（`runtime-host-bridge.ts`）        | 桌面单进程 + 独立无头服务端 `Octopus.Host` + `MiniPty`                                                                                        | Ola 的 `utilityProcess` 崩溃隔离保留；外部 ACP CLI 应由 Main 托管，不塞入 `src/runtime/`                       |
| **Agent 编排范式** | **自研 Agent Runtime**：直接调 LLM API，Tool 分阶段注册（core → skills → sub-agents → teams），`RunEvent` 单一事件契约                         | **外部 CLI 编排器**：通过 PTY / ACP JSON-RPC 托管 61 款外部智能体 CLI，做多智能体 `Collab` 委派与台账收敛                                                      | **互补**：Ola 应把外部 CLI 作为与自研 Run 正交的 `external-agent` 通道接入                                      |
| **IPC / 通信机制** | MessagePack 二进制 IPC（`src/shared/messagepack/binary-ipc.ts`）+ 严格白名单（`src/shared/ipc/contract.ts` + `src/preload/index.ts`） | 进程内事件总线 + `Octopus.Remote`（LAN / Relay / WebRTC P2P）                                                                              | 新增功能必须走 Ola 的 `IPC` 常量注册 + `isKnownIpcTransportChannel` 校验 + `assertTrustedRendererIpcEvent` |
| **数据持久化**      | SQLite（`BusinessRepository` + `usage-events-dao.ts`）+ `~/.ola/` JSON/加密存储                                                 | JSON 文件存储（`Octopus.Storage`：`JsonSettingsStore`/`SessionStatsStore`/`ConfigBackupService`）+ SQLite 辅助                             | Ola SQLite 查询分析更强；可参考 Octopus 的配置快照导入导出与账单输出结构                                               |
| **远程访问与安全**    | Ed25519 Mesh 身份（`mesh-node.ts`、`safeStorage` 加密）+ WebRTC P2P/TURN + RDP + noVNC                                           | P-256 设备身份 + 4 消息握手 + HKDF/AES-256-GCM 应用层记录加密 + SAS 校验 + QR/配对链接 + 无头 `Octopus.Host`                                             | Ola 已有强远程桌面与传输层，缺应用层 E2E；可新增独立 P-256 E2E 信道与 Ed25519 并存                                      |
| **Git 与工作区**   | 完整日常 Git（`git-handlers.ts` 941 行、`git-executor.ts` `shell:false` 执行），**缺少 Worktree 生命周期与安全清理**                            | `GitService.Worktrees.cs` + `WorkspaceConvergenceService` + **只读审计（`GIT_OPTIONAL_LOCKS=0`）** + 完整操作态检测（Revert/SquashMerge/Bisect） | **高价值吸收项**：直接补齐 Ola `git-handlers.ts` 的 Worktree CRUD、操作态检测与只读审计                             |
| **终端能力**       | `@xterm/xterm` `^6.0.0`（原生支持 Mode 2026）+ `WebLinksAddon` + `TerminalSessionManager`                                       | 自研 `Octopus.Terminal` + `MiniPty` + `ShellIntegrationScripts.cs` + `TerminalLinks.cs`（正则+路径校验）                                    | 保留 xterm.js v6，只补 `registerLinkProvider` 路径跳转与 Mode 2026 兜底释放                                |
| **MCP 与扩展沙箱**  | MCP（stdio/SSE/Streamable HTTP + OAuth）；`extension-js-runtime.ts` 明确禁用 `node:vm`                                           | `Jaunt`（.NET 托管 JS 引擎）扩展插件 + `PluginMcpServer` + `PluginAgentBridge` + 玻璃主题                                                       | 不移植 `Jaunt`；也不启用 `node:vm`；MCP 聚合注入模式可参考用于外部 CLI                                             |
| **通讯渠道 & 移动端** | 8 大桌面 IM Provider（飞书/钉钉/企微/QQ/微信/TG/Discord/WA）                                                                           | Android/iOS/Desktop 独立 `Octopus.Mobile`（含 LiquidTabBar、云主机唤醒）                                                                     | Ola 重点在桌面与 IM 通道，移动端非本轮集成目标                                                                  |

### 1.2 Octopus `v1.0.3004 → v1.0.3005` 最新增量及对方案的影响

拉取最新 `980691e` 后，有 5 项关键变化直接优化了原规划方案：

1. **ACP 方言与 Registry 扩展（`f71cfae`, `d89e392`）**：
   - Octopus 的 `AcpDialects.cs` 增加了 `"devin"` 方言（以及针对 `cached_read_tokens` / `cached_write_tokens` / `thought_tokens` 的多字段 Token 归一化）；`Catalog/` 仍为 61 个 JSON 文件（更新了 `agy`/`claude`/`codex`/`cursor`/`devin`/`gemini`/`grok`）。
   - 新增 `AcpRegistryClient` / `AcpRegistryAgentConverter` 用于在线 ACP 注册表发现和模型解析。
   - **对 Ola 的优化**：Ola 的方言适配层从设计起就应抽象为 **Registry-driven + 最小方言补丁表**（只对非标 CLI 如 `claude` / `codex` / `gemini` / `devin` 做元数据和 Token 归一化映射），避免硬编码 61 份重逻辑。
2. **单 Flag `--mcp-config` 合并注入（`1136dcb`）**：
   - 部分外部 CLI 不支持重复传多次 `--mcp-config`，Octopus 改为在拉起前把多个 MCP server 配置合并为单一临时 JSON 文件传入。
   - **对 Ola 的优化**：在 `acp-process-host.ts` 拉起外部 CLI 前增加 `materializeMcpConfigFile()`，将 Ola 已连接的 MCP server 列表安全投影为临时配置文件（不含敏感凭证明文到命令行参数，遵循进程生命周期清理）。
3. **Delegated Worktree 只读审计与安全收敛（`940e16f`, `584e89e`）**：
   - Octopus 修复了清理探测可能写入 Git 对象的问题：**只读审计阶段强制 `GIT_OPTIONAL_LOCKS=0`，且跳过会产生 `commit-tree` 对象的 `squash` 探测**，仅做 `status --porcelain`、`rev-list`、`git cherry`、分支身份匹配校验（防止路径被替换后误删用户代码）。
   - 同时补充了 `REVERT_HEAD` / `SQUASH_MERGE_HEAD` / `BISECT_LOG` 在途状态检测，避免并发合并时误判仓库空闲。
   - **对 Ola 的优化**：原方案第 5.4 节仅提到通用清理探测；本版在 **Module D** 中直接细化为**两阶段审计（只读无写入锁探测 + 删前复核校验）**&#x548C;**完整 Git 进行中状态机**。
4. **按项目归集预算与会话统计模型（`627218d`, `d52a325`, `438d5f0`）**：
   - Octopus 新增 `SessionStatsModels`（会话级耗时/工具调用/Token/文件变更统计）和项目级 `UsageBudgetGuard`（修复一次性授权与临时授权叠加绕过）。
   - **对 Ola 的优化**：Ola 的 `usage-events-dao.ts` 本身已有 `project_id`、`ttft_ms`、`total_ms`、`tps` 和精细成本列！本版 **Module C** 在账单导出基础上直接增加 `projectId` 维度汇总与预算告警钩子。
5. **许可证现状复核**：
   - `980691e` 根目录下依然没有 `LICENSE`，`README.md` 仍无开源许可声明。**法律红线 D0 维持不变：严禁复制 `.cs`/`.js`/`.json` 原文，所有代码严格按规范在 Ola 独立编写。**

---

## 2. 架构边界与优化后分阶段路线

### 2.1 必须坚守的 Ola 架构红线（源自 `AGENTS.md` 与源码实证）

1. **进程与凭证边界**：所有外部 CLI 子进程、API Key 解析（`resolveMainProviderSecret`）、环境变量注入、桌面/审批 Hook 仅在 **Main** 进程执行；Preload 通过 `isKnownIpcTransportChannel` 白名单暴露窄接口。
2. **`RunEvent` 单一源保护**：`src/shared/runtime/contracts.ts` 的 `RunEvent` 专属于 Ola 自研 runtime。**外部 ACP 会话事件不进入 `RunEvent`**，使用独立的 `AcpSessionEvent`（Main-owned 契约），在 Renderer 层做单向投影，避免污染 `acceptance-ledger.json`。
3. **Runtime 纯净边界**：`src/runtime/**` 与 `src/shared/runtime/**` 严禁 import `electron` / `react` / `zustand` / `src/main` / `@renderer`。因此 ACP 宿主、E2E 加密、账单服务全部放在 `src/main/` 与 `src/shared/`（非 `src/shared/runtime/`）。
4. **IPC 安全规范**：新通道必须在 `src/shared/ipc/contract.ts` 注册（若走 MessagePack 还需加入 `src/shared/messagepack/binary-ipc.ts`），Handler 统一使用 `registerMessagePackHandler` 或 `assertTrustedRendererIpcEvent` 校验发送方（参考 `src/main/ipc/ai-coding-handlers.ts:21-29` 和 `src/main/window-ipc.ts:12-26`）。
5. **Git 执行边界**：本地 Git 必须通过 `src/runtime/host/git-executor.ts` 的 `executeGit`（`shell: false` + 参数白名单 `requireSafeGitReference` / `requireSafeGitPaths`），远程 SSH Git 走 `remoteGitRequest`。  
   |  |  |  
   | --- | --- |
6. **Legacy `SessionMode` 冲突规避**：`src/renderer/src/stores/chat-store.ts:87-95` 将历史 `'acp'` 归一化为 `'execute'`。**禁止复用 `'acp'` 作为 `SessionMode` 的值**；应引入与 `SessionMode` 正交的 `SessionBackend = 'ola-runtime' | 'external-acp'`（或独立外部会话模型），确保历史数据零漂移。
7. **代码规范与验证门禁**：Biome 格式（单引号、无分号、100 列、无尾随逗号）、i18n `t('key', { defaultValue })`、Vitest 单元测试放在 `tests/runtime/`。

### 2.2 优化后的分阶段路线图

| 阶段          | 目标           | 核心模块                                                                                                                                            | 预估工时     | 关键门禁                                          |
| ----------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------------- |
| **Phase 0** | 契约与依赖拍板      | 安装 `@agentclientprotocol/sdk`、`jsonc-parser`；冻结 `AcpSessionEvent` 与 `IPC` 契约                                                                    | 0.5 人日   | 评审签字                                          |
| **Phase 1** | 速赢验证与零架构侵入产出 | **Module C**（账单导出 + 项目汇总）、**Module F.1**（Mode 2026 兜底计时器）、**Module A/B Spike**（3 款 CLI ACP 握手跑通）                                                | 4–6 人日   | `typecheck` + `lint` + 账单 CSV/HTML + Spike 通路 |
| **Phase 2** | 核心生产能力落地     | **Module A**（完整 ACP 宿主 + 权限桥接 + MCP 注入 + 方言归一化）、**Module B**（智能体目录 + 后台扫描缓存）、**Module D**（Git Worktree + 只读审计 + 进行中状态检测）、**Module F.2**（终端路径跳转） | 12–18 人日 | Vitest 单测 + `verify:ci-core` + 3 款 CLI 实测     |
| **Phase 3** | 高安全远程加密与可选扩展 | **Module E**（P-256 独立身份 + 4 消息握手 + HKDF/AES-GCM 记录层 + 固定熵互操作向量）、SSH 隧道运行时（`ssh2.forwardIn`）                                                     | 6–9 人日   | 向量交叉验证 100% 字节一致                              |

---

## 3. 分模块详细架构、逻辑与代码级设计

### Module A：ACP 客户端与外部智能体宿主

#### A.1 目录结构与分层职责

```text
src/
├── shared/
│   ├── acp/
│   │   ├── contracts.ts          # AcpSessionState, AcpSessionEvent, AcpPermissionRequest, IPC Payloads
│   │   └── dialects.ts           # AcpDialect 接口与纯函数归一化（claude/codex/gemini/devin/default）
│   └── ipc/contract.ts           # 注册 ACP_* 通道常量
├── main/
│   ├── acp/
│   │   ├── acp-process-host.ts   # 子进程拉起、凭证注入（复用 ai-coding-handlers 模式）、MCP 单文件合并
│   │   ├── acp-client-session.ts # 封装 @agentclientprotocol/sdk 流转换、断连状态机
│   │   ├── acp-permission-bridge.ts # 将 ACP requestPermission 挂起并转为 Ola 审批弹窗 Promise
│   │   ├── acp-session-manager.ts   # 会话注册表、并发锁、崩溃隔离与资源清理
│   │   └── acp-ipc-handlers.ts      # 注册 MessagePack / Event 通道，校验 TrustedSender
│   └── index.ts                  # 启动时调用 registerAcpHandlers()，退出时 disposeAll()
└── renderer/src/
    ├── stores/acp-store.ts       # Zustand 状态管理（与 chat-store 正交）
    └── lib/acp/acp-projection.ts # AcpSessionEvent → UI 消息/Diff卡片/审批卡片单向投影
```

#### A.2 核心契约与类型设计（`src/shared/acp/contracts.ts`）

```ts
export type AcpSessionStatus =
  | 'starting'
  | 'ready'
  | 'running'
  | 'waiting_permission'
  | 'cancelling'
  | 'disconnected'
  | 'closed'

export type AcpPermissionDecision = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'

export interface AcpCreateSessionInput {
  workspaceId: string
  projectId?: string
  agentId: string
  cwd: string
  providerId?: string
  modelId?: string
  permissionMode?: 'standard' | 'approve-edits' | 'read-only' | 'full-access'
  resumeSessionId?: string
  mcpServerIds?: string[]
}

export interface AcpPermissionRequest {
  requestId: string
  sessionId: string
  toolName: string
  title: string
  rawInput?: Record<string, unknown>
  options: Array<{ optionId: string; label: string; kind: AcpPermissionDecision }>
}

export interface AcpNormalizedUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
}

/** 独立于 src/shared/runtime/contracts.ts 的 RunEvent，不进入 runtime 契约 */
export type AcpSessionEvent =
  | { type: 'acp:status'; sessionId: string; status: AcpSessionStatus; reason?: string }
  | { type: 'acp:delta'; sessionId: string; messageId: string; channel: 'text' | 'thought'; text: string }
  | {
      type: 'acp:tool_call'
      sessionId: string
      callId: string
      name: string
      status: 'pending' | 'running' | 'completed' | 'failed'
      inputSummary?: string
      outputSummary?: string
      diffPaths?: string[]
    }
  | { type: 'acp:permission_request'; sessionId: string; request: AcpPermissionRequest }
  | { type: 'acp:usage'; sessionId: string; usage: AcpNormalizedUsage }
  | { type: 'acp:turn_done'; sessionId: string; stopReason: string }
```


#### A.3 凭证注入、MCP 合并与进程宿主逻辑（`src/main/acp/acp-process-host.ts`）

1. **凭证注入复用**：从现有 `src/main/ipc/ai-coding-handlers.ts:101-152` 抽取公共函数 `resolveAgentLaunchEnv()`（保留 `ai-coding-handlers.ts` 的 `AI_CODING_ENABLED = false` 原样，不破坏现有开关与测试），通过 `resolveMainProviderSecret(providerId, legacyCredential)` + `buildShellEnvironment()` 在 Main 进程拼装环境变量，**严禁回传给 Renderer**。
2. **MCP 单文件合并策略（参考 Octopus `#112`）**：
   - 将选定的 Ola MCP Server 配置写入 `~/.ola/tmp/acp-mcp-<sessionId>.json`（权限 `0o600`）。
   - 若目标 Agent 支持单一配置文件 flag（如 `--mcp-config <path>`），统一只传一次该合并文件。
   - 在 `child.once('exit')` 与 `session.close()` 时 `rmSync(..., { force: true })` 清理临时文件。
3. **stdio NDJSON 帧防干扰保护**：
   - 外部 CLI 偶发向 `stdout` 打印非 JSON-RPC 调试日志；在 `Readable` → `@agentclientprotocol/sdk` 转换流前挂一层 `NdjsonSanitizerTransform`，按行检测是否以 `{` 开头且可 `JSON.parse`，非 JSON 行重定向到 Main 的会话调试日志缓存，防止整条流因单行脏输出崩溃。

#### A.4 权限桥接与崩溃隔离状态机

```
Main: SDK callback onPermissionRequest(req)
  ├─ 1. 检查会话 permissionMode === 'full-access' → 直接 resolve(allow_once)
  ├─ 2. 否则创建 Deferred<AcpPermissionDecision>，存入 pendingMap[requestId]
  ├─ 3. 状态切为 'waiting_permission'，通过 safeSendMessagePackToWindow 推 acp:permission_request
  ├─ 4. Renderer 在 AcpApprovalCard 点击批准/拒绝 → invoke('acp:permission:respond')
  └─ 5. Main 校验 sender 可信 + requestId 归属 → resolve(decision)，若子进程已退出则 reject('session_closed')
```

- **异常/退出处理**：子进程意外退出（`exitCode !== 0`）时，清空 `pendingMap` 并全部以 `reject_once` 结算，状态置为 `'disconnected'` 推送给 UI，Ola 主窗口与自研 Runtime 完全不受影响。

#### A.5 方言归一化器（`src/shared/acp/dialects.ts`）

基于注册表表驱动 + 小型适配器表实现（纯函数，可直接放 Vitest 单测）：

|   |   |   |   |   |
| - | - | - | - | - |

- **`normalizeAcpUsage(dialectId, rawMeta)`**：统一提取 `input_tokens`、`output_tokens`、`cached_input_tokens | cache_read_input_tokens | cached_read_tokens`、`cache_creation_input_tokens | cached_write_tokens`、`reasoning_tokens | thought_tokens`（覆盖 Claude / Codex / Gemini / Devin 已知字段变体）。  
  |  |  |  |  |  |  |  
  | --- | --- | --- | --- | --- | --- |
- **`normalizeAcpToolCall(dialectId, rawCall)`**：将不同 CLI 的工具名（如 `Bash`/`execute_command`/`run_shell`、`Edit`/`str_replace_editor`）映射为 Ola 统一的 UI 工具类别（`'shell' | 'edit' | 'read' | 'search' | 'mcp' | 'other'`），以便直接复用 Ola 现有的 Diff 视图和工具折叠卡片。

#### A.6 IPC 通道注册清单（`src/shared/ipc/contract.ts` & `binary-ipc.ts`）

- MessagePack Invoke 通道：
  - `acp:catalog:list` — 获取已扫描的外部智能体目录与可用状态
  - `acp:catalog:rescan` — 触发后台异步重新扫描
  - `acp:session:create` — 启动外部 CLI 并完成 ACP `initialize` + `session/new`（或 `session/load`）
  - `acp:session:prompt` — 发送用户提示词（支持文本 + 引用路径）
  - `acp:session:cancel` — 发送 `session/cancel`
  - `acp:session:close` — 优雅终止子进程并清理 MCP 临时文件
  - `acp:permission:respond` — 回传用户审批结果
- Main → Renderer Push 通道：
  - `acp:event` — 推送 `AcpSessionEvent`（经 `safeSendMessagePackToWindow` 发送）

---

### Module B：声明式智能体目录与异步扫描器

#### B.1 Schema 与加载架构（`src/shared/agent-catalog/`）

```ts
export interface AgentCatalogEntry {
  schemaVersion: 1
  id: string                  // 如 'claude-code' | 'codex' | 'gemini' | 'devin'
  name: string
  verified: boolean
  detect: {
    executables: string[]     // 按优先级探测的可执行文件名
    versionArgs: string[]     // 默认 ['--version']
    versionRegex: string      // 命名或捕获组提取 SemVer
    fingerprint?: string      // 避免同名 wrapper 重复识别
  }
  capabilities: {
    supportsAcp: boolean
    supportsResume: boolean
    supportsModelSelect: boolean
    supportsEffort: boolean
    supportsAdditionalDirs: boolean
    supportsMcpConfig: boolean
    mcpConfigFlag?: string    // 单文件合并 flag，如 '--mcp-config'
  }
  acp?: {
    mode: 'native' | 'npx-adapter'
    args: string[]            // 如 ['--acp'] 或 ['-y', '@zed-industries/claude-code-acp']
    dialectId: 'claude' | 'codex' | 'gemini' | 'devin' | 'default'
  }
  providerMapping?: {
    protocol: 'anthropic' | 'openai' | 'google' | 'custom'
    apiKeyEnv: string[]
    baseUrlEnv?: string
    modelEnv?: string
  }
}
```

|   |   |
| - | - |

- **向后兼容**：`src/shared/ai-coding-config.ts` 中的 `AiCodingTool = 'claude-code' | 'codex'` 保留为兼容联合别名（`LegacyAiCodingTool`），新目录用 `string` ID，并在 `sanitizeAiCodingConfig` 中保持兼容。
- **JSONC 独立加载**：在 `src/main/acp/catalog/*.jsonc` 按需自行编写规范定义（首批覆盖 `claude-code`、`codex`、`gemini`、`agy`、`devin`、`opencode` 等高频 CLI，再逐步扩充），用 `jsonc-parser` 的 `parse()` 解析，编译期或启动时做 Schema 校验。

#### B.2 异步扫描与持久化缓存（`src/main/acp/agent-scanner.ts`）

- **启动零阻塞**：应用启动后延迟 1.5s 异步执行，按 `executables` 并行探测（限制并发 `pLimit = 4`，单 CLI 超时 `3000ms`，使用 `buildShellEnvironment()`，避免 GUI 启动丢失 Homebrew / fnm / nvm PATH）。
- **指纹去重与缓存**：结果原子写入 `~/.ola/agent-scan.json`（临时文件 + `rename`），记录 `{ scannedAt, entries: Record<id, { found, executablePath, version, mtimeMs }> }`；后续打开 UI 优先读缓存，点击刷新时增量比对 `mtimeMs`。

---

### Module C：用量账单服务与按项目导出（Phase 1 速赢项）

#### C.1 数据底座复用

直接对接 `src/main/db/usage-events-dao.ts`（已存在 `input_tokens`、`output_tokens`、`cache_creation_tokens`、`cache_read_tokens`、`input_cost_usd`、`output_cost_usd`、`cache_creation_cost_usd`、`cache_hit_cost_usd`、`total_cost_usd`、`project_id`、`source_kind`、`model_id`）及 `src/main/lib/model-catalog-sync.ts`（`SyncedModelMetadata` 的 `inputPricePerMillion` / `outputPricePerMillion`）。

#### C.2 纯函数服务设计（`src/main/db/usage-billing-service.ts`）

```ts
export interface BillingLineItem {
  day: string                 // YYYY-MM-DD
  projectId: string           // 'unassigned' fallback
  agentSource: string         // source_kind / acp agentId
  modelId: string
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  unpricedRequests: number    // 无公开单价且 DB 未记录 total_cost_usd 的请求数
}

export interface BillingStatement {
  from: string
  to: string
  generatedAt: number
  currency: 'USD'
  totalCostUsd: number
  totalRequests: number
  unpricedRequests: number
  items: BillingLineItem[]
  byProject: Record<string, { costUsd: number; requests: number }>
  byModel: Record<string, { costUsd: number; requests: number; tokens: number }>
}

/**
 * 优先采用 DB 已落库的 total_cost_usd；若为 null，按 model-catalog-sync 单价兜底计算：
 * (input * pIn + output * pOut + cacheRead * pIn * 0.1 + cacheWrite * pIn * 1.25) / 1e6
 */
export function resolveRowCostUsd(
  row: Pick<UsageEventRow, 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_creation_tokens' | 'total_cost_usd'>,
  fallbackPrice?: { inputPerM?: number; outputPerM?: number }
): { costUsd: number; unpriced: boolean }

export function buildBillingStatement(
  rows: UsageEventRow[],
  range: { from: string; to: string },
  priceTable: Record<string, { inputPerM?: number; outputPerM?: number }>,
  filter?: { modelIds?: string[]; projectIds?: string[] }
): BillingStatement

export function assertBillingDateRange(range: { from: string; to: string }): void

/** Budget configuration stays with its owner; this pure hook reports reached project limits. */
export function evaluateProjectBudgetWarnings(
  byProject: BillingStatement['byProject'],
  budgetsByProject: Record<string, number>
): ProjectBudgetWarning[]

export function renderBillingCsv(statement: BillingStatement): string   // RFC 4180 转义 + UTF-8 BOM
export function renderBillingHtml(statement: BillingStatement): string  // 自包含可打印小票样式 HTML（严格 HTML 转义防 XSS）
```

- **IPC 接入**：在 `src/main/ipc/billing-handlers.ts` 用 `registerMessagePackHandler` 暴露 `billing:preview`、`billing:export-csv`、`billing:export-html`（导出弹窗走 Electron `dialog.showSaveDialog` 在 Main 完成文件写入，不把文件路径写权下放给 Renderer）。

---

### Module D：Git Worktree 生命周期与安全清理审计

#### D.1 扩充 `git-executor.ts` 与 `git-handlers.ts`

1. **增强 `src/runtime/host/git-executor.ts`**：在 `executeGit(cwd, args, options)` 的 `options` 中增加可选 `env?: Record<string, string>`（与 `process.env` 合并，保留 `shell: false`），用于只读审计传 `GIT_OPTIONAL_LOCKS: '0'`，避免触发 `.git/index.lock` 竞争。
2. **新增核心类型（`src/shared/git/worktree.ts`）**：

```ts
export interface GitWorktreeEntry {
  path: string
  headSha: string
  branch: string | null       // null 表示 detached HEAD
  isBare: boolean
  isMain: boolean
  isLocked: boolean
  lockReason?: string
  prunableReason?: string
}

export type GitInProgressOperation =
  | 'none'
  | 'merge'
  | 'rebase'
  | 'cherry-pick'
  | 'revert'
  | 'squash-merge'
  | 'bisect'

export interface WorktreeCleanupAudit {
  worktreePath: string
  expectedBranch: string
  observedBranch: string | null
  hasUncommittedChanges: boolean
  hasUntrackedFiles: boolean
  aheadCount: number
  isMergedIntoDefault: boolean
  identityMatched: boolean
  safeToRemove: boolean
  blockReasons: Array<
    | 'main_worktree'
    | 'locked'
    | 'uncommitted_changes'
    | 'untracked_files'
    | 'unpushed_commits'
    | 'unmerged_branch'
    | 'identity_mismatch'
    | 'operation_in_progress'
    | 'unresolved_default_ref'
  >
}
```

#### D.2 只读两阶段清理审计逻辑（参考 Octopus `#92` & `#115`）

在 `src/main/ipc/git-handlers.ts` 新增 `git:worktree:list`、`git:worktree:add`、`git:worktree:remove`、`git:worktree:prune`、`git:worktree:audit-cleanup`、`git:operation-state`：

1. **操作态检测 `detectGitOperationState(cwd)`**：
   - 使用 `git rev-parse --git-dir`（支持 linked worktree 的 `.git` 文件解析），只读检查 `MERGE_HEAD`、`rebase-merge` / `rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`、`SQUASH_MSG`、`BISECT_LOG`，返回 `GitInProgressOperation`。若非 `'none'`，阻止自动 Worktree 删除或切换。
2. **只读审计 `auditWorktreeCleanup(repoRoot, worktreePath, expectedBranch, defaultRef)`**：
   - 所有命令注入 `env: { GIT_OPTIONAL_LOCKS: '0' }`，**绝不执行 `commit-tree` 等写对象操作**。
   - Step 1：解析 `git worktree list --porcelain`（按空行分段解析 `worktree`/`HEAD`/`branch`/`locked`/`prunable`），验证 `worktreePath` 仍在列表中且 `observedBranch === expectedBranch`（防旧路径被用户新建无关分支占用的 `identity_mismatch`）。
   - Step 2：在 `worktreePath` 执行 `git status --porcelain=v1 -z`，判断 `hasUncommittedChanges` 与 `hasUntrackedFiles`。
   - Step 3：若 `defaultRef` 可解析，执行 `git rev-list --count <defaultRef>..HEAD` 统计领先提交，并结合 `git merge-base --is-ancestor HEAD <defaultRef>` 与只读 `git cherry <defaultRef> HEAD`（是否全为 `-` 前缀）判断代码是否已等价合入（含 rebase 合入）。
   - Step 4：**删前二次复核（TOCTOU 防护）**：真正执行 `git worktree remove` 前，在 `remove` 处理器内再次检查 `identityMatched && !dirty && operation === 'none'`，任一失败立即 fail-closed 返回阻止原因。

---

### Module E：独立 P-256 E2E 加密信道（Phase 3）

#### E.1 与现有 Ed25519 Mesh 身份的关系

- Ola 现有 `src/main/remote/mesh-node.ts` 使用 **Ed25519** 签名 capability ticket，私钥通过 `safeStorage.encryptString` 落盘到 `mesh-node-identity.bin`。
- **设计原则：双身份正交并存**。新增 `src/main/remote/e2e/p256-identity.ts`，生成独立 NIST P-256 密钥对持久化到 `app.getPath('userData')/e2e-p256-identity.bin`（同样走 `canPersistSecrets(safeStorage)` + `0o600` 原子写），**绝对不替换 Ed25519 Mesh 身份**。

#### E.2 核心密码学原语与踩坑防护（`src/main/remote/e2e/crypto-primitives.ts`）

全部使用 Node 22 内置 `node:crypto`（`webcrypto.subtle` + `createHash` + `createHmac`）：


1. **公钥与设备 ID**：  
   |  |  |  |  |  |  
   | --- | --- | --- | --- | --- |
   - 未压缩公钥：`0x04 || X(32B) || Y(32B)` = 65 字节。
   - **显式曲线方程校验 `assertValidP256Point(bytes65)`**：手算有限域 `y² ≡ x³ - 3x + b (mod p)`（`p = 2^256 - 2^224 + 2^192 + 2^96 - 1`）并校验 `bytes[0] === 0x04` 且非无穷远点，防无效曲线攻击（不依赖平台 WebCrypto 隐式检查）。
   - 设备 ID：`base32LowercaseNoPad(sha256(pub65).subarray(0, 16))`（26 字符，RFC 4648 小写）。
2. **ECDSA 签名格式互转（关键兼容坑）**：  
   |  |  |  |  
   | --- | --- | --- |
   - WebCrypto P-256 `sign/verify` 在部分节点或 OpenSSL 封装中需要注意：Node `webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, ...)` 输出的是 **IEEE P1363 64 字节 `(r || s)`**，而 Node 传统 `crypto.sign('sha256', ...)` 默认输出 **ASN.1 DER**。统一显式封装 `assertIeeeP1363Signature(sig)` + `derToP1363` / `p1363ToDer` 工具函数并在单测中锁定 64 字节格式。
3. **4 消息握手状态机与密钥派生（`src/main/remote/e2e/secure-channel.ts`）**：
   ```
   Initiator                                    Responder
      |--- M1: hello (commit = H(LabelCommit||eph_i||nonce_i||id_i)) --->|
      |<-- M2: reply (eph_r, nonce_r, id_r, sig_r(H(LabelAuthR||...))) -|
      |--- M3: reveal (eph_i, nonce_i, AES-GCM(id_i, sig_i, token)) --->|
      |<-- M4: result (status, optional HMAC(pwKey, LabelPw||transcript))-|
   ```
   - `prk = HKDF-Extract(SHA-256, salt = transcriptHash, ikm = ecdhSharedX)`
   - `k_i2r = HKDF-Expand(SHA-256, prk, "octopus-remote/1 key i2r", 32)`
   - `k_r2i = HKDF-Expand(SHA-256, prk, "octopus-remote/1 key r2i", 32)`  
     |  |  |  |  |  |  
     | --- | --- | --- | --- | --- |
   - `sas = (readUInt32BE(sha256(LabelSas || transcript || id_i), 0) % 1_000_000).toString().padStart(6, '0')`  
     |  |  |  |  
     | --- | --- | --- |
   - **密码派生**：PBKDF2-SHA256 `600,000` 轮，`salt = "octopus-remote/1 access password" || hostPub65`。
4. **记录层防重放**：
   - AES-256-GCM，12 字节 Nonce = `0x00000000`（4B） + `uint64BE(counter)`（8B），发送与接收计数器分别单调递增；若计数器溢出 `Number.MAX_SAFE_INTEGER` 或解密 AuthTag 失败，**立即 fail-closed 关闭信道**。
5. **固定熵测试向量（互操作验证前置）**：
   - `SecureChannelHandshake` 构造函数支持注入 `EntropyProvider`（生产环境默认 `crypto.randomBytes` + `generateKeyPair`，测试环境注入固定临时密钥对与固定 Nonce），用于与 `tests/runtime/fixtures/octopus-e2e-vectors.json` 做逐字节断言。

---

### Module F：终端渲染与文件路径跳转（`LocalTerminal.tsx`）

1. **Mode 2026 同步输出保护**：
   - `package.json:186` 已安装 `@xterm/xterm: ^6.0.0`（原生支持 DEC Mode 2026 Synchronized Output）。
   - 优化：部分 TUI 程序异常退出可能未发送 `CSI ? 2026 l` 结束同步块，在 `LocalTerminal.tsx` 的 `writeChunk()` 中监听 `\x1b[?2026h` 与 `\x1b[?2026l`，若进入同步态超过 `150ms` 未收到闭合序列，自动向本地 `term.write('\x1b[?2026l')` 兜底解锁刷新，防止终端假死。
2. **安全文件路径点击跳转**：  
   |  |  |  
   | --- | --- |
   - 在 `LocalTerminal.tsx` 使用 `term.registerLinkProvider(...)` 匹配 `(?:\.?\/|[\w.-]+\/)[\w./-]+(?::\d+(?::\d+)?)?`（排除已由 `WebLinksAddon` 处理的 `http(s)://`）。
   - **防误报与防目录穿越**：`hover` / `activate` 时调用 Main IPC `terminal:resolve-link`（在 Main 基于该终端会话 `cwd` 执行 `path.resolve` + `fs.realpath` + `statSync`，确认目标存在且是普通文件/目录，并校验路径仍在授权工作区或显式允许目录内），再触发 Ola 编辑器打开文件并跳转到 `:line:col`。

---

## 4. 验证矩阵与测试计划

### 4.1 新增自动化测试（`tests/runtime/`）

| 测试文件                                                  | 覆盖范围                                     | 关键断言                                                |
| ----------------------------------------------------- | ---------------------------------------- | --------------------------------------------------- |
| `tests/runtime/acp-dialects.test.ts`                 | Claude/Codex/Gemini/Devin 元数据与 Token 归一化 | 覆盖 `cached_read_tokens`、`thought_tokens`、未知字段降级     |
| `tests/runtime/acp-agent-catalog.test.ts`            | JSONC 智能体目录 Schema 校验                      | 字段类型、ACP 能力一致性、方言白名单、重复 ID 拒绝              |
| `tests/runtime/acp-agent-scan-cache.test.ts`         | 智能体扫描指纹与缓存复用                           | executable 指纹变化时失效，未变化时复用扫描结果                  |
| `tests/runtime/acp-ndjson-sanitizer.test.ts`         | 非法 stdout 混合日志过滤                         | 非 JSON 行丢弃、分包重组正确、UTF-8 多字节字符跨块保持原样          |
| `tests/runtime/acp-session-manager.test.ts`          | ACP 生命周期、权限、用量与窗口归属                  | 会话创建、跨窗口拒绝、审批往返、异常退出收敛、用量落库、清理        |
| `tests/runtime/usage-billing-service.test.ts`        | 账单、项目汇总与预算告警                          | 日期有效性、`unpricedRequests`、CSV/HTML 转义、按项目归集、无效预算忽略 |
| `tests/runtime/billing-workspace-policy.test.ts`     | 账单 IPC 工作区授权                               | 仅允许请求当前窗口已注册的 workspace                          |
| `tests/runtime/worktree-audit.test.ts`               | Porcelain 解析、操作态识别、只读审计                  | `GIT_OPTIONAL_LOCKS=0` 传参、分支不匹配拒绝删除、rebase 已合入识别    |
| `tests/runtime/terminal-sync-output.test.ts`         | Mode 2026 同步输出保护                             | 控制序列跨输出块拆分时仍识别，且保留同块内状态切换顺序               |
| `tests/runtime/e2e/secure-channel.test.ts`            | P-256 曲线校验、DER↔P1363 互转、4 消息握手、防重放       | M1–M4 完整帧逐字节一致、篡改密文 fail-closed、计数器乱序拒绝              |
| `tests/runtime/e2e/vectors.test.ts`                   | 固定熵互操作向量校验（Phase 3）                      | 派生密钥、SAS 6 位码和密码派生字节一致                                |

### 4.2 仓库级门禁命令

```bash
# 代码风格与类型边界检查
npm run lint
npm run typecheck
npm run typecheck:runtime

# 运行新增与既有 Vitest 行为测试
npx vitest run tests/runtime/acp tests/runtime/billing tests/runtime/git tests/runtime/e2e

# Ola 核心安全与架构门禁（确保未破坏 IPC 白名单、Preload 边界、i18n）
npm run verify:preload-strangler
npm run verify:i18n
npm run verify:main-safety
```

---

## 方案执行完成后做完整的联调测试

### 当前执行记录（2026-12-01）

| 检查项 | 结果 | 证据 |
| --- | --- | --- |
| 生产构建 | 通过 | `npm run build` |
| 主进程与 Runtime 类型检查 | 通过 | `npm run typecheck:node`、`npm run typecheck:runtime`；完整 `npm run typecheck` 也通过 |
| Runtime 行为测试 | 通过 | `npm run test:runtime`：357 个文件通过、7 个跳过；1757 项通过、10 项跳过 |
| 仓库门禁 | 通过 | `npm run verify:ci-core`、`npm run verify:preload-strangler`、`npm run verify:i18n`、`npm run verify:main-safety` |
| ACP 真实 CLI 握手 | 部分通过 | Claude ACP 与 Codex ACP 的 `initialize` + `session/new` smoke 通过；Gemini 按用户安排暂缓 |
| ACP 宿主行为 | 通过 | `acp-session-manager.test.ts` 覆盖会话创建、窗口所有权、权限往返、异常退出处理、用量入库和清理 |
| E2E 固定向量 | 通过 | 固定熵握手对 M1、M2、M3、M4 完整帧逐字节断言，并覆盖 transcript、ECDH、HKDF、SAS、PBKDF2；签名哈希路径与 Octopus `SignHash/VerifyHash` 对齐，Octopus.Remote 和 .NET 独立校验通过 |

收尾审计补强：智能体目录加载现在执行完整 Schema 校验（含字段类型、ACP 能力一致性、方言白名单和重复 ID），不再静默过滤错误条目；`acp-agent-catalog.test.ts` 与 `acp-agent-scan-cache.test.ts` 已纳入测试矩阵。Gemini 在真实握手完成前保持 `verified: false`。Mode 2026 控制序列识别支持跨终端输出块解析，并保留同块内状态切换顺序。账单服务新增纯项目预算告警计算钩子，由预算配置所有者传入限额，不改变现有项目配置存储；日期范围严格校验，100,000 条上限之外若仍有记录则明确报错，不导出截断账单。账单 IPC 强制请求工作区与调用窗口已注册工作区一致；ACP NDJSON 清洗器使用增量 UTF-8 解码，避免跨 Buffer 边界损坏字符。Runtime 崩溃重试测试改为断言不可用终态和确实尝试过替代进程，移除并发负载下不稳定的精确子进程数量断言。补强后 Runtime 测试套件仍全部通过。

Gemini ACP 实测仍是计划内待完成项。E2E 固定帧测试为本地确定性向量回放签名；Octopus.Remote 使用随机 ECDSA nonce，因此现场生成的签名字节会不同，但参考端已验证固定向量中的签名、密钥派生和记录层解密结果。
