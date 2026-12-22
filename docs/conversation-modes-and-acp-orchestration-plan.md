# Ola 五模式重构与 `@` 代理调度落地实施方案

> 文档位置：`docs/conversation-modes-and-acp-orchestration-plan.md`  
> 目标仓库：`/Volumes/WorkDisk/vibecoding/Ola`（基准提交：`1ba2132`）  
> 适用对象：负责实施改造的 Coding Agent 与后续验收 Agent

## 1. 背景与当前核心问题

对 Ola 当前五个对话模式（`chat`、`plan`、`execute`、`code`、`acp`）及输入框 `@` 能力的端到端代码审查显示，主进程工具执行器、前端提示词构造、委派路由与门禁逻辑存在多处前后端割裂：

1. **`acp` 模式前后端错位且门禁过严**
   - `src/renderer/src/lib/conversation-mode.ts` 将 `acp` 映射为 `{ appMode: 'execute', taskProfile: 'code', enablePlanMode: false }`；`src/renderer/src/lib/agent/system-prompt.ts` 与 `src/renderer/src/lib/agent/chat-send/build-agent-prompt-context.ts` 没有任何 `acp` 专属编排提示词，也未将已启用的外部 ACP 代理列表和内部 SubAgent 目录注入上下文。
   - `src/main/runtime/conversation-mode-policy.ts` 中的 `createAcpCoordinatorExecutor` 仅注册只读工具、`AskUserQuestion` 与 `Task`/`Agent`，导致模型在提示词中被告知拥有全量 `code` 工具，实际调用时被拦截。
   - `src/runtime/core/agent.ts` 在 `conversationMode === 'acp'` 且停止调用工具时，无条件调用 `evaluateAcpDelegationEvidence`（`src/shared/runtime/acp-delegation.ts`），强制要求必须存在已完成的 `implement` 委派及其后的 `verify` 委派，否则抛出 `MISSING_IMPLEMENTATION_EVIDENCE` / `MISSING_VERIFICATION_EVIDENCE`，导致纯问答或纯调研场景必然报错。
   - `src/main/runtime/sub-agent-runtime-tool.ts` 中，`defaultDelegationBackend` 默认为 `'subagent'`，且仅在 `subagent_type === 'custom'` 且未传 `external_agent_id` 时才回退到外部 ACP；一旦模型选择了任意内置 `subagent_type`，就会静默绕过外部 ACP。
   - `src/main/acp/acp-delegation-runner.ts` 在执行外部 ACP 时仅将 `agent_message_chunk` 缓存在内存数组 `chunks[]` 中，未向运行时推送流式进度，且每次调用都会新建/销毁进程，前端处于黑盒等待状态。
2. **`plan` 模式存在前后端死锁**
   - 前端 `src/renderer/src/lib/tools/plan-tool.ts` 与 `system-prompt.ts` 要求 `plan` 模式使用 `Write`/`Edit` 写入计划文件、使用 `Task` 调研，并在结束时强制调用 `ExitPlanMode`。
   - 后端 `src/main/runtime/conversation-mode-policy.ts` 的 `isReadOnlyConversation(run)` 将 `plan` 与 `chat` 混为一谈，走 `createReadOnlyConversationExecutor`，完全未注册 `EnterPlanMode`、`ExitPlanMode`、`Write`、`Edit`、`Task`、`Grep`。
3. **`chat` 模式前后端只读工具集不一致**
   - 前端 `src/renderer/src/lib/chat-mode-tools.ts` 声明了 `Grep`、`WebSearch`、`WebFetch`、`MemoryList`/`MemoryRead`/`MemorySearch`、`visualize_show_widget` 等工具，但后端 `createReadOnlyConversationExecutor` 仅注册了 `Read`/`LS`/`Glob`/`Find`/`AskUserQuestion` 及桌面只读工具，缺少 `Grep`、联网检索、记忆只读与组件展示工具。
4. **`@` 调度能力缺失**
   - `src/renderer/src/components/chat/input-area/useInputAreaSlashAndFiles.ts` 中的 `@` 触发器目前仅支持项目内文件引用（`getSelectFileMentionQuery`），不支持通过 `@` 显式调度内部 SubAgent 或外部 ACP 代理。

## 2. 五模式目标定位与权限边界矩阵

本次改造对齐后的 5 模式与 `@` 调度架构如下：

| 模式 | 核心定位 | 后端执行器 | 允许的工具能力 | 委派与 `@` 调度策略 |
| :--- | :--- | :--- | :--- | :--- |
| **`chat`** | 纯问答、资料检索、代码/文档只读分析 | `createReadOnlyConversationExecutor` | 只读文件（`Read`/`LS`/`Glob`/`Find`/`Grep`）、`WebSearch`/`WebFetch`、只读记忆工具、`visualize_show_widget`、`AskUserQuestion`、桌面只读工具 | 不直接执行写操作；若用户在 `chat` 中使用 `@subagent` / `@acp`，提示仅支持只读或引导切换至 `execute`/`code`/`acp`（详见 P3） |
| **`plan`** | 调研现状、产出结构化方案并等待用户审批 | **新增** `createPlanConversationExecutor` | `chat` 全部只读能力 + `EnterPlanMode`/`ExitPlanMode` + **仅限当前会话 `.plan/<planId>.md` 路径**的受限 `Write`/`Edit` + **只读调研型** `Task`/`Agent` | 允许自主或通过 `@subagent` 发起只读调研（子代理强制继承只读工具集，禁止写操作与外部写命令） |
| **`execute`** | 通用工作执行（文档、办公、自动化、多工具协作） | `DesktopRuntime` 全量执行器 | 全量已授权工具，`taskProfile: 'work'` 提示词与工具排序 | 主代理直接执行；按需自主调度内部 SubAgent；支持 `@subagent` 与 `@acp` 显式调度 |
| **`code`** | 工程研发执行（编码、重构、调试、测试、Git） | `DesktopRuntime` 全量执行器 | 全量已授权工具，`taskProfile: 'code'` 提示词、快捷指令与工具排序 | 主代理直接执行；按需自主调度内部 SubAgent；支持 `@subagent` 与 `@acp` 显式调度 |
| **`acp`** | 顶层任务总控编排器（调度外部 ACP 代理与内部 SubAgent） | `createAcpCoordinatorExecutor` | 只读调研工具（含 `Grep`、`WebSearch`/`WebFetch`、只读记忆）+ `AskUserQuestion` + `Task`/`Agent`（支持 `research`/`implement`/`verify`） | 主代理不直接改文件或跑写命令；根据任务与动态注入的代理目录编排外部 ACP 代理与内部 SubAgent；支持 `@subagent` 与 `@acp` 精准指派 |

## 3. 分阶段实施方案（P0 – P4）

请严格按 **P0 → P1 → P2 → P3 → P4** 顺序实施，每个阶段完成后运行对应单测与类型检查，确保增量可验证。

### P0：修复 `chat` 与 `plan` 模式后端执行器及前后端对齐

#### P0.1 补齐 `chat` 模式只读工具集
- **涉及文件**：
  - `src/main/runtime/conversation-mode-policy.ts`
  - `src/main/runtime/desktop-runtime.ts`
  - `src/main/runtime/memory-runtime-tools.ts`（只读工具筛选）
  - `src/renderer/src/lib/chat-mode-tools.ts`（核对工具名一致性）
- **具体改造**：
  1. 在 `conversation-mode-policy.ts` 的 `createReadOnlyInvestigationTools(root)` 中补齐：
     - 工作区存在 `root` 时：增加 `createLegacyGrepTool(root)`、`createLocalGitStatusTool(root)`。
     - 全局只读能力：增加 `createWebSearchRuntimeTool()`、`createWebFetchRuntimeTool()`、`createLegacyWebSearchRuntimeTool()`、`createLegacyWebFetchRuntimeTool()`、`createWidgetRuntimeTool()`。
     - 只读记忆工具：从 `createMemoryRuntimeTools()` 中仅筛选 `tool.effect === 'read'` 的工具（禁止注册写入/删除记忆工具）。
  2. 保持 `createReadOnlyConversationExecutor` 的硬安全边界不变：除 `AskUserQuestion`（且非 `unattended`）外，只允许 `tool.effect === 'read'` 的工具通过授权校验。
  3. 确保 `isReadOnlyConversation(run)` 仅返回 `run.conversationMode === 'chat'`，不再包含 `'plan'`。

#### P0.2 拆分独立的 `plan` 模式执行器 `createPlanConversationExecutor`
- **涉及文件**：
  - `src/main/runtime/conversation-mode-policy.ts`
  - `src/main/runtime/desktop-runtime.ts`
  - `src/main/runtime/plan-runtime-tools.ts`
  - `src/main/runtime/sub-agent-runtime-tool.ts`
- **具体改造**：
  1. 在 `conversation-mode-policy.ts` 中新增：
     - `isPlanConversation(run: RunSpec): boolean`（`run.conversationMode === 'plan'`）。
     - `createPlanConversationExecutor(run, options)`，注册以下工具集合（并经 `selectExplicitTools(..., run.toolNames)` 过滤）：
       - `createReadOnlyInvestigationTools(options.root)`（含 P0.1 补齐的只读工具）
       - `createPlanRuntimeTools()`（`EnterPlanMode`、`ExitPlanMode`）
       - 受限的计划文件写入工具：基于 `createLegacyWriteTool(root)` / `createLegacyEditTool(root)` 封装路径守卫，**仅允许目标路径严格落在 `<realRoot>/.plan/*.md`（且与当前会话 plan 的 `file_path` 一致或位于 `.plan/` 目录下且无符号链接逃逸）**；写入任何非 `.plan/` 路径必须拒绝并返回明确的 `RuntimeError('PLAN_FILE_FORBIDDEN')`。
       - 只读调研子代理工具：`createSubAgentRuntimeTool('Task', options.subAgents)` 与 `createSubAgentRuntimeTool('Agent', options.subAgents)`。
  2. 在 `sub-agent-runtime-tool.ts` 中增加 `plan` 模式子代理约束：
     - 当 `isPlanConversation(context.run)` 为真时：
       - 禁止 `input.background === true` 和 `input.externalAgentId`（避免计划阶段外部 CLI 改写代码）。
       - `childToolNames` 强制收敛为只读调研工具白名单（排除 `Write`/`Edit`/`Bash`/`PowerShell`/`NotebookEdit`/`EnterPlanMode`/`ExitPlanMode`/`Task`/`Agent` 等一切写工具），并在 `childInput` 中设置 `conversationMode: 'chat'`，确保子代理在物理层也无法产生副作用。
  3. 在 `desktop-runtime.ts` 的 `tools(run)` 分支中，在 `isReadOnlyConversation(run)` 之后、`isAcpDelegationConversation(run)` 之前接入 `if (isPlanConversation(run))` 分支，调用 `createPlanConversationExecutor`。
  4. **Hooks 处理**：对 `chat` / `plan` / `acp` 中 `hasActiveToolHooks(hookProjectPath)` 的检查保持安全 fail-closed，但确认错误码在前端有清晰的 Toast/Banner 说明（见 P1.5）。

### P1：将 `acp` 模式重构为真正的总控编排器

#### P1.1 修正 ACP 委派角色与条件化验证门禁
- **涉及文件**：
  - `src/shared/runtime/acp-delegation.ts`
  - `src/main/runtime/sub-agent-runtime-tool.ts`
  - `src/runtime/core/agent.ts`
- **具体改造**：
  1. 扩展 `AcpDelegationRecord['role']` 为 `'research' | 'implement' | 'verify'`。
  2. 在 `inferAcpDelegationRole(input)` 中：
     - 优先读取显式 `delegation_role` / `delegationRole`（允许 `'research' | 'implement' | 'verify'`）。
     - 若未显式传入：匹配 `VERIFY_*` 正则判为 `'verify'`；新增 `RESEARCH_SUBAGENT_RE`（如 `explore|research|analyst|search|inspect|read`）与 `RESEARCH_DESCRIPTION_RE`（如 `调研|分析|排查|阅读|只读|research|explore|investigate|analyze|inspect`）判为 `'research'`；其余默认 `'implement'`。
  3. 重构 `evaluateAcpDelegationEvidence(records)` 门禁规则：
     - 若 `records.length === 0`（纯问答、澄清提问或只读分析，未发起任何委派）：返回 `{ ok: true, status: 'completed' }`，**不再抛出 `MISSING_IMPLEMENTATION_EVIDENCE`**。
     - 若最后一条记录状态为 `cancelled` 或 `failed`：仍返回 `{ ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' | 'DELEGATION_FAILED' }`。
     - 若 `records` 中**仅包含 `research`（或 `verify`）记录且无 `implement` 记录**：只要不存在失败/取消，返回 `{ ok: true, status: 'completed' }`。
     - 若 `records` 中**存在至少一条 `implement` 记录**：
       - 若没有任何已完成的 `implement`（全部失败/取消），返回对应失败状态。
       - 取最后一条已完成的 `implement` 记录索引 `lastCompletedImplementIndex`，必须在其之后存在至少一条 `role === 'verify' && status === 'completed'` 的记录；否则返回 `{ ok: false, status: 'partial', reason: 'MISSING_VERIFICATION_EVIDENCE' }`（或若后续 `verify` 失败/取消，返回 `DELEGATION_FAILED`/`DELEGATION_CANCELLED`）。
  4. 同步更新 `sub-agent-runtime-tool.ts` 中 `delegation_role` 的 JSON Schema `enum` 为 `['research', 'implement', 'verify']` 以及 `validateTaskInput` 校验。

#### P1.2 明确 `Task`/`Agent` 路由优先级（外部 ACP vs 内部 SubAgent）
- **涉及文件**：
  - `src/main/runtime/sub-agent-runtime-tool.ts`
- **具体改造**：
  1. 在 `createSubAgentRuntimeTool` 的 `execute` 中明确并注释路由优先级：
     - **优先级 1**：调用参数显式传入 `external_agent_id` → 强制路由至 `runExternalAcpDelegation`（无论当前处于 `acp`、`execute` 还是 `code` 模式，前提是 `!isReadOnlyConversation && !isPlanConversation && !unattended`）。
     - **优先级 2**：调用参数显式传入非 `'custom'` 的 `subagent_type` → 路由至对应内部 SubAgent（`agentsByName.get(input.subagentType)`）。
     - **优先级 3**：处于 `acp` 模式且未传 `external_agent_id` 且 `subagent_type === 'custom'` → 读取 `readAcpAgentsConfig()`；若 `defaultDelegationBackend !== 'subagent'`，路由至该默认外部 ACP 代理；否则回退至内部 `custom` SubAgent。
  2. 当 `targetExternalAgentId` 被指定但不可用/未启用时，返回结构化错误（保留 `ACP_EXTERNAL_AGENT_NOT_FOUND` / `ACP_EXTERNAL_AGENT_DISABLED`），并在工具输出中附带可读提示，避免黑盒中断。
  3. 同步增强 `createAcpCoordinatorExecutor`：使其只读调查工具集自动复用 P0.1 升级后的 `createReadOnlyInvestigationTools(options.root)`（即拥有 `Grep`、`WebSearch`/`WebFetch`、只读记忆与 `git status`），方便总控在委派前做充分上下文摸底。

#### P1.3 前端注入 `acp` 专属编排提示词与实时代理目录
- **涉及文件**：
  - `src/renderer/src/lib/agent/system-prompt.ts`
  - `src/renderer/src/lib/agent/chat-send/build-agent-prompt-context.ts`
  - `src/renderer/src/lib/agent/chat-send-message.ts`
  - `src/renderer/src/lib/chat-mode-tools.ts`
- **具体改造**：
  1. 在 `chat-send-message.ts` 中，当 `effectiveConversationMode === 'acp'` 时：
     - 并发拉取当前可用外部 ACP 代理列表（`ipcClient.invoke(IPC.ACP_CATALOG_LIST)`，筛选 `enabled && scan.available`）和内部 SubAgent 列表（`ipcClient.invoke('agents:list')`）。
     - 将 `promptToolDefs` 精准过滤为协调器实际可用工具集合（与后端 `createAcpCoordinatorExecutor` 对齐：只读工具 + `AskUserQuestion` + `Task`/`Agent`），避免向模型暴露被后端剥离的 `Write`/`Edit`/`Bash` 等工具定义。
  2. 在 `system-prompt.ts` 新增 `buildAcpOrchestratorSection(params)`（或在 `buildSystemPrompt` 中支持 `conversationMode === 'acp'` 分支）：
     - 明确总控角色职责：你自己是**任务编排协调器（Orchestrator）**，不直接编辑文件或运行变更型命令；复杂实现通过 `Task` 委派给外部 ACP 代理或内部 SubAgent，并在**发生代码/文件修改（`delegation_role: "implement"`）后**，必须再发起一次 `delegation_role: "verify"` 的验收委派。
     - 清晰说明三类 `delegation_role`：`research`（只读调研，无需强制 verify）、`implement`（代码/文件实施，完成后必须 verify）、`verify`（测试/审查/回归验证）。
     - 注入**可用外部 ACP 代理清单**（列出每个代理的 `external_agent_id`、`name`、`permissionMode` 与适用场景说明）和**可用内部 SubAgent 清单**（`subagent_type` 与 `description`），以及当前默认后端配置（`defaultDelegationBackend`）。
     - 明确指令：调用外部 ACP 代理时必须传 `external_agent_id: "<id>"`；调用内部 SubAgent 时传 `subagent_type: "<name>"`。
  3. 在 `build-agent-prompt-context.ts` 中，将 `conversationMode`、`acpCatalogDigest`（已启用外部代理 ID + 默认后端摘要）纳入 `promptContextCacheKey` 与 `canReusePromptSnapshot` 判定，确保用户增删/开关外部 ACP 代理或切换模式后，缓存快照会立即失效并重建。

#### P1.4 修复 `acp` 模式可用性校验与 Hooks 冲突感知
- **涉及文件**：
  - `src/renderer/src/lib/conversation-mode.ts`（或调用 `resolveAcpAvailability` 处）
  - `src/renderer/src/components/chat/input-area/useInputAreaModeControls.ts`
- **具体改造**：
  1. 检查 `ACP_HOOKS_UNAVAILABLE` 与 `READ_ONLY_HOOKS_UNAVAILABLE` 在前端错误展示链路中的映射，确保当项目开启了受信 `preToolUse`/`postToolUse` Hook 导致拦截时，前端能展示明确的人话提示（指明冲突的 Hook 与解决方式：切到 `execute`/`code` 或在设置中关闭工具 Hook），而非裸露错误码。

### P2：外部 ACP 执行器（`acp-delegation-runner.ts`）流式进度与健壮性增强

- **涉及文件**：
  - `src/runtime/tools/tool-executor.ts`（核查 `ToolContext` 是否已暴露 `emit` 或新增可选 `onProgress` 回调）
  - `src/main/acp/acp-delegation-runner.ts`
  - `src/main/runtime/sub-agent-runtime-tool.ts`
- **具体改造**：
  1. **流式进度桥接**：
     - 在 `ToolContext` 中提供可选的轻量进度发射能力（或复用 `ToolExecutor.executeAll` 传入的 `emit` 封装 `emitProgress?: (payload: Record<string, unknown>) => void`，发射 `tool.progress` 事件，避免破坏现有 `RunEvent` 协议；若 `shared/runtime/contracts.ts` 已有进度事件类型，优先复用现有类型）。
     - 在 `acp-delegation-runner.ts` 的 `client.onNotification('session/update', ...)` 中：
       - 处理 `agent_message_chunk` 时，按节流窗口（例如每 250ms 或每累计 256 字符）向 `context.emitProgress` 推送 `{ backend: 'external-acp', agentId: agent.id, agentName: agent.name, kind: 'delta', text: deltaChunk }`。
       - 若 `update.sessionUpdate` 包含工具调用状态（如 `tool_call` / `tool_call_update`），同步推送 `{ backend: 'external-acp', agentId: agent.id, kind: 'tool_call', title, status }`。
  2. **错误诊断与超时边界**：
     - `spawn` 监听 `error` 事件（如 `ENOENT` 命令不存在），立即 reject 并返回可读错误（如 `ACP_CLI_NOT_FOUND: <command>`），避免挂死至 `initialize` 15 秒超时。
     - 进程异常退出时将 `stderrTail`（脱敏截断）附加到 `reason`，便于总控和用户排查。
  3. **资源清理保证**：
     - 保持 `finally` 中 `removeEventListener`、`connection.close()`、`killProcessTree(child, 'SIGTERM')` 与 `removeAcpMcpConfig(mcpConfigPath)` 的顺序清理，并补充单元测试覆盖正常完成、中途取消（`AbortSignal`）、进程启动失败（`ENOENT`）与权限拒绝 4 种路径。

### P3：输入框 `@` 分组调度（`@file` / `@subagent` / `@acp-agent`）端到端闭环

#### P3.1 扩展编辑器文档模型与序列化标签
- **涉及文件**：
  - `src/renderer/src/lib/select-file-tags.ts`
  - `src/renderer/src/lib/select-file-editor.ts`
  - `src/renderer/src/components/chat/FileAwareEditor.tsx`
- **具体改造**：
  1. 在 `select-file-editor.ts` 中新增 `EditorAgentNode`：
     ```ts
     export interface EditorAgentNode {
       type: 'agent'
       id: string
       targetKind: 'subagent' | 'acp'
       targetId: string // subagent 名称 或 external_agent_id
       label: string    // UI 展示名
     }
     ```
     并将 `EditorDocumentNode` 联合类型扩展为 `EditorTextNode | EditorFileNode | EditorPluginNode | EditorAgentNode`。
  2. 在 `select-file-tags.ts` 中新增序列化/反序列化标签格式（与现有 `<select_file>` / `<select_plugin>` 风格一致，向后兼容）：
     - 例如 `createSelectAgentTag({ targetKind, targetId, label })` 与 `parseSelectFileText` 对该标签的解析。
     - `getNodePlainText` 返回 `@${node.label}`，确保光标选区、退格整块删除、草稿持久化（`input-draft-store.ts`）无缝复用现有逻辑。
  3. 在 `FileAwareEditor.tsx` 中渲染 `EditorAgentNode` 为带差异化图标/样式的内联 Pill（例如 SubAgent 用紫/蓝色徽章，外部 ACP 用琥珀/绿色徽章，支持点击 `×` 删除）。

#### P3.2 升级 `@` 触发器为分组建议菜单
- **涉及文件**：
  - `src/renderer/src/components/chat/input-area/useInputAreaSlashAndFiles.ts`
  - `src/renderer/src/components/chat/input-area/input-area-helpers.tsx`
  - `src/renderer/src/components/chat/input-area/InputAreaPopovers.tsx`
  - `src/renderer/src/components/chat/input-area/useInputAreaKeyDown.ts`
- **具体改造**：
  1. **统一 `@` 唤起条件**：
     - 将原来的 `fileMenuOpen = projectScoped && Boolean(activeFileMention)` 升级为 `mentionMenuOpen = Boolean(activeMention)`：
       - **即使非项目会话**，输入 `@` 也可唤起菜单并显示 **外部 ACP 代理** 与 **内部 SubAgent** 分组；
       - 仅 **项目文件** 分组受 `projectScoped && Boolean(workingFolder)` 约束。
  2. **数据源拉取与过滤**：
     - 当 `mentionMenuOpen` 打开时，拉取（可做轻量内存缓存 + 打开时刷新）：
       - 内部 SubAgent：`ipcClient.invoke('agents:list')`
       - 外部 ACP 代理：`ipcClient.invoke(IPC.ACP_CATALOG_LIST)`，筛选 `config.agents[id]?.enabled !== false` 且 `scan` 中可用（或已显式配置启用的代理）。
       - 项目文件：继续沿用现有 `fs:search-files`（120ms 防抖）。
     - 按 `mentionQuery` 对三个分组同时做大小写不敏感模糊匹配（支持匹配名称、ID、描述、路径）。
  3. **分组菜单渲染与键盘导航**：
     - `InputAreaPopovers.tsx` 按固定顺序渲染非空分组：
       1. `ACP 外部代理`（显示代理名、ID、权限模式标签）
       2. `内部 SubAgent`（显示角色名与简介）
       3. `项目文件`（沿用现有文件路径样式）
     - 维护扁平化可选项索引列表 `flatMentionItems`，让 `ArrowUp` / `ArrowDown` / `Enter` / `Tab` / `Escape` 在跨分组间平滑移动，不破坏现有文件选择快捷键。
     - 选中 Agent 项后，替换 `@query` 区间为 `createAgentReferenceNode(...)` 并追加一个空格。

#### P3.3 发送链路解析与显式调度注入
- **涉及文件**：
  - `src/renderer/src/lib/agent/chat-send-message.ts`
  - `src/renderer/src/lib/select-file-tags.ts`
- **具体改造**：
  1. 在 `chat-send-message.ts` 发送前，从序列化文本（或编辑器节点）中提取全部 `AgentMention` 列表：
     - `acpMentions`: `{ targetId, label }[]`
     - `subagentMentions`: `{ targetId, label }[]`
  2. 按当前有效模式分流处理：
     - **`execute` / `code` / `acp` 模式**：
       - 在发往模型的本轮上下文（`prompt` 尾部或本轮附加指令块）注入结构化显式调度指令，例如：
         - 对外部 ACP：`[Explicit Agent Dispatch] The user explicitly mentioned external ACP agent(s): <id> (<label>). Delegate the relevant task via the Task tool with external_agent_id="<id>".`
         - 对内部 SubAgent：`[Explicit Agent Dispatch] The user explicitly mentioned internal sub-agent(s): <id> (<label>). Delegate the relevant task via the Task tool with subagent_type="<id>".`
       - 确保发送给用户的聊天记录气泡中仍优雅渲染为 `@<label>` Pill（不向用户裸露底层指令标签）。
     - **`plan` 模式**：
       - 若仅 `@subagent`：允许注入调研指令（后端 P0.2 已保证子代理只读）。
       - 若包含 `@acp`：由于计划阶段禁止外部 CLI 修改工作区，在发送前通过轻量提示拦截或告知用户切换至 `acp` / `code` / `execute` 模式后再执行。
     - **`chat` 模式**：
       - 若包含 `@subagent` 或 `@acp`：由于 `chat` 为纯只读模式无 `Task` 工具，在前端发送前弹出清晰提示（或在输入框 Banner 提示“当前为只读 Chat 模式，`@代理` 调度需切换到 `execute`、`code` 或 `acp` 模式”），避免静默失效。

#### P3.4 国际化（i18n）同步
- **涉及文件**：
  - `src/renderer/src/locales/zh/chat.json`
  - `src/renderer/src/locales/en/chat.json`
  - （若涉及模式说明文案同步检查 `layout.json` / `settings.json`）
- **要求**：所有新增的 UI 文案（`@` 分组标题、空状态提示、`chat`/`plan` 模式下 `@acp` 拦截提示、`ACP` 编排器与直连会话的区分说明）必须同时写入 `en` 与 `zh` 两套词典，禁止硬编码中文/英文或遗漏 key。

### P4：UI 概念澄清与完整自动化验证

#### P4.1 澄清 `ACP 编排模式` 与 `AcpSessionsDialog` 的 UI 定位
- 检查 `src/renderer/src/components/acp/AcpSessionsDialog.tsx` 及模式选择器的展示文案（i18n）：
  - Composer 中的 `acp` 模式明确标注为 **ACP 编排 / ACP Orchestrator**（由 Ola 总控调度外部代理与内部子代理）。
  - `AcpSessionsDialog` 明确标注为 **外部 ACP 直连会话 / Direct ACP Sessions**（直接与单个外部 CLI 代理对话，不经 Ola 总控）。
  - 仅做文案与提示清晰化，不破坏现有直连会话功能。

#### P4.2 必须补充/更新的测试清单
1. **`tests/runtime/ola-delegation-policy.test.ts`（扩展）**：
   - `chat` 模式：验证 `Grep`、`WebSearch`、`WebFetch`、只读记忆工具、`visualize_show_widget` 可注册且可执行；验证 `Write`/`Edit`/`Bash`/`Task` 仍被严格拒绝。
   - `plan` 模式：验证 `createPlanConversationExecutor` 注册 `EnterPlanMode`/`ExitPlanMode`、只读工具、受限 `Write`/`Edit` 和 `Task`；验证写入 `.plan/<id>.md` 成功、写入仓库其他路径（含 `../` 逃逸）抛 `PLAN_FILE_FORBIDDEN`；验证 `plan` 模式下 `Task` 子代理仅获得只读工具集且拒绝 `external_agent_id` 与 `run_in_background`。
   - `acp` 模式门禁：
     - 纯问答（0 条委派记录）→ `evaluateAcpDelegationEvidence([])` 返回 `{ ok: true, status: 'completed' }`。
     - 仅 `research` 委派完成 → 返回 `{ ok: true, status: 'completed' }`。
     - `implement` 完成但无后续 `verify` → 返回 `{ ok: false, status: 'partial', reason: 'MISSING_VERIFICATION_EVIDENCE' }`。
     - `implement` 完成 + `verify` 完成 → 返回 `{ ok: true, status: 'completed' }`。
     - `implement` → `verify` → 再次 `implement`（无新 `verify`）→ 返回 `MISSING_VERIFICATION_EVIDENCE`。
     - 委派失败或取消 → 返回 `DELEGATION_FAILED` / `DELEGATION_CANCELLED`。
   - `Task` 路由优先级：显式 `external_agent_id` > 显式非 `custom` `subagent_type` > `acp` 默认外部后端 > 内部 `custom`。
2. **新增 `tests/runtime/acp-delegation-runner.test.ts`**：
   - Mock/Stub 子进程或流，验证 `agent_message_chunk` 流式进度回调触发、`AbortSignal` 取消清理、`ENOENT` 快速失败诊断以及 MCP 临时配置清理。
3. **新增或扩展前端单元测试（如 `tests/renderer/agent-mention.test.ts` 与 `tests/runtime/ola-conversation-mode.test.ts`）**：
   - 验证 `EditorAgentNode` 的序列化、反序列化、纯文本长度与删改合并逻辑，确认不回归现有 `EditorFileNode` 与 `EditorPluginNode`。
   - 验证 `acp` 模式下的提示词构造包含可用外部 ACP 代理 ID、内部 SubAgent 列表与 `delegation_role` 说明，且 `promptContextCacheKey` 在外部代理列表变更时会失效。
   - 验证 `chat` / `plan` 模式对 `@acp` 的拦截逻辑。

## 4. 质量门禁与交付标准

实施 Agent 在提交或交付验收前，**必须**在仓库根目录 `/Volumes/WorkDisk/vibecoding/Ola` 全部执行并通过以下检查（不允许跳过、不允许留存未格式化文件或缺失 i18n key）：

```bash
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
npm run typecheck:node
npm run typecheck:runtime
npm run typecheck:web
npm run verify:i18n
npm run format:check
npx vitest run \
  tests/runtime/ola-conversation-mode.test.ts \
  tests/runtime/ola-delegation-policy.test.ts \
  tests/runtime/acp-delegation-runner.test.ts \
  tests/renderer/agent-mention.test.ts
```

> 备注：若运行 `npm run format:check` 报错，执行 `npx biome format --write .` 后再复跑一次 `npm run format:check` 确认 0 error；提交时保持 commit 粒度清晰（可按阶段分 commit 或整理为干净单 commit），禁止夹带无关文件。

## 5. 验收测试清单（供后续验收 Agent 核验）

1. **静态与门禁验收**：三端 typecheck、`verify:i18n`、`format:check`、全部新增及既有模式/ACP 测试套件均 100% 通过。
2. **后端安全边界验收**：
   - `chat` 无法越权写文件或执行 Shell，但可正常 `Grep`/`WebSearch`/`MemoryRead`。
   - `plan` 可走完 `EnterPlanMode` → 写 `.plan/*.md` → `ExitPlanMode` 闭环，且无法写 `.plan/` 之外的任何路径。
   - `acp` 无法直接写文件/跑 Shell；纯问答不报错；`implement` 后未 `verify` 必拦截；显式 `external_agent_id` 在 `execute`/`code`/`acp` 均能路由至外部 ACP。
3. **前端闭环验收**：
   - 输入框键入 `@` 弹出分组菜单（`ACP 外部代理` / `内部 SubAgent` / `项目文件`），非项目会话也能选择代理。
   - 选中后渲染为独立 Pill，支持退格删除、草稿恢复与消息气泡展示。
   - 发送后真实注入结构化调度指令；`chat`/`plan` 对不支持的 `@acp` 有明确提示。
   - `acp` 模式 System Prompt 真实包含当前可用外部 ACP 代理与内部 SubAgent 目录，且工具列表与后端一致。
