# Ola 桌面端（含 Linux 无界面 ola-node）全阶段测试交接单（Phase 1–4）

- **角色**：Agent 1 —— 桌面端 Ola（仓库：`/Volumes/WorkDisk/vibecoding/Ola`）
- **依据规格**：`docs/ola-3phase-unification-plan.md`（v1.3，保持未跟踪状态）
- **生成时间**：2026-12-23
- **验收对象**：Grok Bot QA 团队 / Agent 2（`ola-mobile`）/ Agent 3（`Ola-admin`）

## 1. 分支与提交清单（按阶段堆叠）

| 阶段 | 分支名 | 提交哈希 | 覆盖 WP | 变更摘要 |
| --- | --- | --- | --- | --- |
| Phase 1 | `feat/ola-phase1-wp1.3` | `3f51681` | WP-1.3 | 桌面端脱敏远程通知发布器（去重 60s / 指数退避 3 次 / 白名单字段） |
| Phase 2 | `feat/unification-phase2` | `5f56e18` | WP-2.2 | 桌面端 E2EE 账号同步适配器（A256GCM / PBKDF2 / P-256 ECDH / WebDAV 兼容 / 设置开关） |
| Phase 2 | `feat/unification-phase2` | `911abee` | WP-2.4 | 跨设备 Cron 租约客户端（桌面 0s 延迟 / 10min TTL / 2min 续租）与统一简报写回 |
| Phase 3 | `feat/unification-phase3` | `e13190d` | WP-3.3 / 3.1 / 3.2 / 3.4 | 单一来源 v5 路由契约与校验脚本、统一账号级助手、多入口会话路由（默认关闭）、紫微生辰可选 E2EE 同步 |
| Phase 4 | `feat/unification-phase4` | `3d5cf28` | WP-4.1 / 4.2 / 4.3 / 4.4 | 三维领域模型、四层作用域记忆与上下文预算、无 Electron 边缘编排器、外部 CLI 运行器与 Linux `ola-node` + systemd 打包 |

> 注：未对 `ola-mobile`、`Ola-admin` 执行任何写入或修改状态命令；未触碰 `~/.ola/config.json`、`docs/ola-3phase-unification-plan.md` 及仓库内 5 个既有未暂存改动文件。

---

## 2. 分阶段实现与联调前置条件

### Phase 1 — WP-1.3（远程通知发布器）
- **主要文件**：
  - `src/main/remote/agents/agent-notification-publisher.ts`
  - `src/main/remote/account-client.ts`（新增 `publishRemoteAgentNotification`）
  - `src/main/remote/agents/agent-rpc-gateway.ts`（`run.completed` / `run.failed` / `approval.pending`）
  - `src/main/remote/agents/agent-task-scheduler.ts`（`task.completed` / `task.failed`）
  - `src/main/remote/agents/create-desktop-agent-gateway.ts`
  - `src/main/remote/agents/agent-notification-publisher.test.ts`
- **脱敏与去重规则**：仅发送白名单字段（`eventType`, `sessionId`, `taskId`, `approvalId`, `expiresAt`），绝不发送提示词、输出或本地路径；60s 内同键去重；网络失败指数退避最多 3 次且不阻塞 Agent 运行。
- **跨端联调注意事项（致 Agent 3 / QA）**：
  - 桌面端现有 `AgentSessionRegistry.buildPublicSessionId` 会生成带冒号的 `ola-runtime:<id>` / `external-acp:<id>`，`OlaRuntimeAgentProvider` 可能发出 `runId::approvalId`。
  - 核对 `Ola-admin` 现有校验正则为 `^[A-Za-z0-9_-]{1,128}$`（不含冒号）。桌面侧按契约透传原始 ID，建议 Agent 3 在 `/api/mesh/v1/agent-notifications` 放宽允许 `:` 或由 QA 在 Phase 1 联调中验证 ID 规范化策略。

### Phase 2 — WP-2.2 & WP-2.4（E2EE 账号同步 & 跨设备 Cron 租约）
- **WP-2.2 账号同步适配器**：
  - `src/shared/sync-types.ts`（`SyncProviderType = 'webdav' | 'account'`，保留 WebDAV 兼容）
  - `src/main/sync/sync-config.ts`、`src/main/sync/sync-engine.ts`
  - `src/main/sync/account-sync-crypto.ts`（A256GCM，12B nonce / 16B tag，AAD = `${accountId}|${collection}|${recordId}|${baseVersion}`，PBKDF2-SHA256 口令封装 + P-256 ECDH+HKDF 设备封装，复用 `SecureRecordCipher`）
  - `src/main/sync/account-sync-mapping.ts`（双向集合映射 + `unknownFields` 透传 + 字段级 LWW）
  - `src/main/sync/account-sync-provider.ts`（对接 `/api/sync/v1/{space,devices/register,push,pull,keys}`，push 自动分批 `<= 500`）
  - `src/main/sync/account-sync-adapter.ts`（`applyMerge` 成功后才持久化 cursor；离线优雅跳过）
  - `src/renderer/src/components/settings/AccountSyncSettingsCard.tsx`（“账号同步”开关，默认关闭）
- **WP-2.4 跨设备 Cron 租约与统一简报**：
  - `src/main/cron/cron-lease-client.ts`（对接 `/api/sync/v1/leases/{acquire,renew,complete}` 与 `GET /api/sync/v1/leases`；桌面延迟 `0ms`、Android `20s`、iOS `40s`；TTL `600s`、续租 `120s`、补跑窗口 `6h`；本地任务跳过租约；离线降级本地执行）
  - `src/main/cron/brief-sync-writer.ts`（确定性 `Brief:<jobKey>:<scheduledFor>` 写回）
  - `src/main/cron/cron-scheduler.ts`（触发前申请租约，未获租约记录 skipped，完成后写回简报并 complete）

### Phase 3 — WP-3.3 / WP-3.1 / WP-3.2 / WP-3.4
- **WP-3.3 单一来源路由契约（v5）**：
  - `contracts/router-contract.v5.json`（`toolContractVersion: "v5"`，`compatibleVersions: ["v5", "v4", "v3"]`，SHA-256: `c5e67d8fc7e534dc6bd9ba40f0de45af709c49edf8cead9063a81f9d3fb4fa5e`）
  - `scripts/sync-router-contract.mjs`、`scripts/check-shared-contracts.mjs`、`src/shared/local-llm/router-contract.ts`
- **WP-3.1 统一账号级助手**：
  - `src/shared/assistant/account-assistant-profile.ts`（字段级 LWW 合并）、`src/main/assistant/account-assistant-store.ts`、`src/shared/local-llm/system-butler.ts`（默认值 `SYSTEM_BUTLER_PROMPT` 保持不变）
- **WP-3.2 多入口会话路由**：
  - `src/shared/assistant/entry-routing.ts`、`src/main/channels/entry-session-router.ts`、`src/main/channels/auto-reply.ts`（在 `routeChannelSession` 前询问路由器，默认 `separate`，群聊默认不并入）、`src/renderer/src/components/settings/ChannelMainSessionToggle.tsx`（默认关闭）
- **WP-3.4 紫微生辰可选 E2EE 同步**：
  - `src/main/ipc/ziwei-handlers.ts`（`syncToAccount` 默认 `false` 仅本地保存；开启写入 `BirthProfile:primary`，关闭写入云端墓碑并保留本地文件）

### Phase 4 — WP-4.1 / WP-4.2 / WP-4.3 / WP-4.4
- **WP-4.1 三维领域模型**：
  - `src/shared/domain/assistant-workspace-task.ts`、`src/main/domain/task-ticket-store.ts`、`src/main/domain/workspace-binding-store.ts`（工作区路径仅本地保存，对外仅暴露 SHA-256 `workspaceHash`）、`src/renderer/src/components/project/ProjectTasksAssistantsPanel.tsx`
  - `src/main/acp/acp-session-manager.ts`（可选 `ticketId` 关联）
  - `src/shared/remote-agent-protocol.ts` & `src/main/remote/agents/agent-rpc-gateway.ts`（`agent.task.submit` 接受可选 `assistantId`、`ticketId`）
- **WP-4.2 四层作用域记忆与长上下文治理**：
  - `src/shared/memory/memory-scope.ts`（L1=800 / L2=600 / L3=1500 / L4=2000 tokens）、`src/main/memory/scoped-memory-retriever.ts`、`src/main/memory/memory-promotion.ts`（拦截密钥晋升）、`src/shared/agent/context-budget.ts`（`<=20% / <=15% / <=15% / <=35% / >=15%`，重输出阈值 `8,000` tokens）、`src/main/runtime/heavy-output-subrun.ts`
  - `src/shared/memory-automation-types.ts`、`src/main/lib/workspace-memory-path.ts`、`src/renderer/src/lib/agent/compaction-runtime.ts`
- **WP-4.3 边缘主控多 Agent 结构化交接闭环**：
  - `src/shared/handoff/handoff-ticket.ts`、`src/shared/orchestrator/coordinator-lease.ts`（`term` 单调递增，接管恢复将运行中副作用步骤标为 `needs_review`）、`src/main/orchestrator/{dag-planner.ts, handoff-store.ts, approval-gate.ts, mesh-subtask-dispatcher.ts, orchestrator.ts}`（最大并发子步骤 `3`，零 Electron 依赖）、`src/main/remote/mesh-capability-tags.ts`（仅脱敏标签与 `workspaceHashes`）
  - RPC 新增：`agent.ticket.list`、`agent.ticket.get`、`agent.handoff.list`、`agent.orchestrator.confirm`
- **WP-4.4 外部 CLI 运行器与 Linux 无界面 `ola-node`**：
  - `src/main/external-runners/{external-cli-runner.ts, acp-runner-adapter.ts, cursor-cli-runner.ts, runner-event-normalizer.ts, artifact-collector.ts}`（默认权限 `standard`，`full-access` 需显式 `allowFullAccess: true`，日志/事件/产物全面脱敏凭据）
  - `src/node/{node-capabilities.ts, node-coordinator.ts, ola-node.ts}`、`packaging/ola-node/{ola-node.service, install.sh}`
  - RPC 新增：`agent.artifact.list`、`agent.artifact.get`，`agent.profile.list` 聚合可用外部运行器

---

## 3. 验证结果与回归护栏（G1–G10）

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 共享契约校验（WP-3.3） | `node scripts/check-shared-contracts.mjs` | **PASS**（router-contract v5 / Ziwei core / brief schema 全部通过） |
| 远端 Agent 回归套件（含 WP-1.3） | `npx vitest run tests/runtime/remote-agent-*.test.ts` | **PASS**（13/13 文件，44/44 用例） |
| Phase 2–4 新增与 G9 媒体下载回归 | `npx vitest run tests/runtime/account-sync-*.test.ts tests/runtime/cron-lease-client.test.ts tests/runtime/phase3-unification.test.ts tests/runtime/phase4-unification.test.ts tests/runtime/media-win5-download.test.ts` | **PASS**（6/6 文件，27/27 用例，含 `media-win5-download.test.ts` 14/14） |
| 全量 TypeScript 编译检查（G9） | `npm run typecheck && npm run typecheck:runtime` | **PASS**（`tsconfig.node.json` / `tsconfig.web.json` / `tsconfig.runtime.json` 均 0 错误） |
| 回归护栏 G1 / G2 / G3 / G10 | 静态核查 | 未改动 `window-ipc.ts`、`ola-media` 协议、下载 IPC 及 `~/.ola/config.json` |

---

## 4. 致 Agent 2（`ola-mobile`）：WP-3.3 生成的移动端路由契约 JSON

按仓库隔离规则，Agent 1 未向 `ola-mobile` 写入文件。请 Agent 2 将以下由 `node scripts/sync-router-contract.mjs --print-mobile` 生成的完整内容写入 `ola-mobile/src/shared/local-llm/router-contract.json`：

```json
{
  "schemaVersion": 2,
  "toolContractVersion": "v5",
  "compatibleVersions": [
    "v5",
    "v4",
    "v3"
  ],
  "sourceContractSha256": "c5e67d8fc7e534dc6bd9ba40f0de45af709c49edf8cead9063a81f9d3fb4fa5e",
  "systemPrompt": "你是 Ola 移动端的意图路由模型。根据用户的请求，从提供的工具中选择最合适的一个，返回工具调用。如果用户请求不属于任何工具，返回 unknown 工具。",
  "chatTemplate": "qwen-tool-router.jinja",
  "tools": [
    {
      "type": "function",
      "function": {
        "name": "web_search",
        "description": "用搜索引擎在互联网上查资料/新闻/文档/概念"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "web_fetch",
        "description": "抓取一个或多个 URL 的页面正文，转 markdown/text/html"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "task_create",
        "description": "为当前会话创建一条任务，跟踪多步工作进度"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "task_get",
        "description": "按 taskId 查询任务详情"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "task_update",
        "description": "更新任务状态/标题/负责人/依赖"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "task_list",
        "description": "列出当前会话全部任务"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "goal_get",
        "description": "读取当前会话目标及 token 预算"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "goal_create",
        "description": "仅在用户或系统明确要求设定目标时创建，不得从普通任务推断"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "goal_update",
        "description": "标记目标为 complete 或 blocked"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "cron_add",
        "description": "新建后台定时 Agent 任务，支持 at/every/cron 三种调度"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "cron_update",
        "description": "更新已有定时任务的调度/指令/启用状态"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "cron_remove",
        "description": "删除一个定时任务"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "cron_list",
        "description": "列出所有定时任务"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "notify_send",
        "description": "发送本地或推送通知"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "memory_list",
        "description": "列出全局/项目记忆根"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "memory_read",
        "description": "读取指定作用域记忆文件"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "memory_search",
        "description": "在 Ola 记忆库按关键词搜索"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "task_delegate",
        "description": "把多步独立任务委派给子代理或远端桌面节点"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "skill_load",
        "description": "按名称加载已安装技能的指令，仅当请求明确匹配某技能时用"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "widget_show",
        "description": "在回复内联展示可视化组件/图表/仪表盘"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "ask_user",
        "description": "向用户提问以澄清需求/收集偏好/请求决策"
      }
    },
    {
      "type": "function",
      "function": {
        "name": "unknown",
        "description": "用户请求不属于任何已定义功能时返回"
      }
    }
  ]
}
```
