# Ola 多 Agent 远程工作台：Coding Agent 跨端执行手册

V1.0 · 2026-12-14 · 可单独交付。背景及现状证据见 [四仓调研](remote-agent-analysis.md)。本文是待实施设计，不是已通过的测试报告。

## 0. 给执行 Agent 的指令

第一轮只做 P0（T01–T15）。先冻结契约，再并行开发，集成验收通过后停下报告。P1、P2 另行授权。交付目标：一台电脑同时打开内置 Agent、真实外部 ACP 和两个 PTY，手机无需采屏即可查看共享会话、切换、提问、审批和中断；切网恢复不串流、不重复执行，草稿不丢；桌面能即时撤销访问。

1. 在各仓先读本地规范、状态、差异及拟改文件。原调研基线 Ola `04ab91b`、Octopus `3126de2f`、admin `24e1445`、mobile `875c4385b`；桌面和移动基线含大量未提交改动。不得覆盖、reset、stash、自动提交或推送。不要自行更新依赖或拉取。Octopus 严格只读。
2. 先记录相关测试的既有失败。按任务改最小范围，以下骨架是逻辑约束，不假定示意类、方法、构建目标已存在。已有同职责文件优先复用，同时更新交付记录。多 Agent 并行时，协议负责人独占契约与 fixtures，桌面网关负责人串行合并 dispatcher 修改，移动路由由各平台一人负责。
3. 复用 `/ws/signaling`、`ola-remote-rpc/v1`、Mesh、现有配对及账号身份。不得新建独立 shell 服务、sidecar 或 Native Worker。Main 持有资源和最终授权，preload 窄 API，renderer 不启动进程。内置事件仅从 `src/shared/runtime/contracts.ts` 的 RunEvent 投影；禁止 runtime 引入 Electron、renderer 或 Main。桌面写库走 BusinessRepository 和版本化、可测试迁移。
4. 旧 `terminal.*`、`acp.*`、Web 远控、文件/Git/桌面功能必须回归；新权限不能通过旧 RPC 绕过。生产文案遵循各端 i18n，无硬编码中文。操作结果、失败、未验证项如实报告。

### 路径字典

以下别名用于文件清单，不是 shell 环境变量。花括号表示逐个文件，`[新增]` 为建议位置，`[修改]` 为已有入口。

| 别名 | 路径 |
|---|---|
| D / S / M / O | `./` / `../ola-admin/` / `../ola-mobile/` / `../Octopus/` |
| R / X / V | `D/src/main/remote/` / `D/src/renderer/src/` / `D/tests/runtime/` |
| H / G | `S/server/internal/httpapi/` / `S/server/internal/signaling/` |
| I | `M/src/ios/` |
| A | `M/src/android/ola-runtime/app/src/main/java/com/olaai/mobile/` |
| AT | `M/src/android/ola-runtime/app/src/test/java/com/olaai/mobile/` |

每个任务的 `[参考]` 编号都相对 `../Octopus/`，只读借鉴机制：

- O1 `src/Octopus.Agents/AgentsServiceCollectionExtensions.cs:26-80`；O2 `src/Octopus.Acp/Dialects/AcpDialects.cs:9-38`。
- O3 `src/Octopus.App/AgentGui/AgentGuiTabViewModel.cs:2941-2963,3375-3391`；O4 `src/Octopus.App/AgentGui/RemoteAgentGuiTabViewModel.cs:59-70`。
- O5 `src/Octopus.Remote.Host/HostConnection.cs:112-118,1785-1813`（授权）；O6 同文件 `:786-849,881,1986-1998`（回放）。
- O7 `src/Octopus.Terminal.MiniPty/MiniPtyConnection.cs:11-37`；O8 `src/Octopus.App/Services/ProjectScheduler.cs:359-390,493-553`；O9 `tests/Octopus.App.Tests/Explorer/ProjectSchedulerTests.cs:56,165`。
- O10 `src/Octopus.App/Settings/Remote/RemoteHostsSettingsViewModel.cs`；O11 `src/Octopus.App/Settings/Remote/RemoteAccessSettingsViewModel.cs`；O12 `src/Octopus.Sandbox/Providers/Docker/DockerPtyConnection.cs`（仅借鉴后端抽象）。

## 1. 通信和职责

```mermaid
flowchart LR
  M[Mobile 工作台与会话 reducer] <-->|HTTPS 设备与票据| S[Admin 账号和设备]
  M <-->|WSS RPC-only| H[Admin 信令中继]
  H <-->|授权连接| D[Desktop Remote Host]
  M <-.->|已有 WebRTC 可选| D
  D --> G[Main 逐操作授权]
  G --> R[会话目录与订阅]
  R --> A[内置 Runtime / 外部 ACP / PTY / P1 SSH]
  A --> B[快照 回放 ACK]
  B --> D
  S <-->|Mesh 异步任务及脱敏摘要| Q[桌面调度器]
  Q --> G
```

设备令牌和配对建立远控关系；服务端验证来源、目标和票据，桌面逐资源检查。桌面是会话、进程、工作区、审批的唯一执行事实源。服务端不保存原始输出、不持有 SSH 凭据、不替桌面执行。移动端只存受限展示状态和草稿。WSS 不是端到端加密，不在日志打印 token、prompt 或工具参数。P0 单设备多会话，P1 多设备摘要按需 attach；不新增 SSE。

```mermaid
sequenceDiagram
  participant M as Mobile
  participant S as Admin
  participant D as Desktop Main
  participant P as Provider
  M->>S: 设备令牌、配对、作用域票据
  M->>S: WSS control-open
  S->>D: 授权远控关系
  M->>D: agent.hello 经中继
  D-->>M: agent.ready 或拒绝
  M->>D: session.list / attach + cursors
  D-->>M: snapshot 或 replay，再 live
  M->>D: prompt + requestId
  D->>D: 验权、原子登记幂等键
  D-->>M: request.accepted
  D->>P: submit
  P-->>D: approval.pending
  D-->>M: 待审批事件
  M->>D: approval.resolve
  D->>P: 复验后单次处理
  P-->>D: 已决及运行终态
  D-->>M: approval.resolved 和 run 终态
```

## 2. 契约冻结清单（T01 是合并门禁）

### HTTP 与票据

复用 `POST /api/devices/register`、`GET /api/devices`、`POST /api/devices/{id}/signaling-token`、`/api/pairing/auto-resolve`、`/api/mesh/v1/nodes`、`/api/mesh/v1/events`。按现有方法和字段调用，不重命名。以下均为增量设计，T01 校对实际 DTO 后固化请求/响应样例。

**P0** 扩展 `POST /api/mesh/v1/capability-tickets`，在原请求上加 `scope`，不更换原签验算法。旧字段映射以 `H/mesh.go` 为准。现有 `acp.attach`、`terminal.attach` 不能自行推导出 prompt、审批或写入权限。新增 `agent.discovery` 仅列出本机允许共享的摘要、工作区和配置档；创建需工作区范围；写操作需具体 session。禁止缺省 scope 或空 actions 代表通配。

```json
{"sourceNodeId":"mobile-01","targetNodeId":"desktop-01","capability":"acp.attach","scope":{"workspaceId":"ws-1","sessionId":"as-1","actions":["session.read","session.prompt"]}}
```

```go
type AgentScope struct {
    WorkspaceID string   `json:"workspaceId,omitempty"`
    SessionID   string   `json:"sessionId,omitempty"`
    Actions     []string `json:"actions"`
}
type AgentGrant struct {
    Subject string `json:"sub"`
    SourceNodeID string `json:"sourceNodeId"`
    TargetNodeID string `json:"targetNodeId"`
    Scope AgentScope `json:"scope"`
    GrantID string `json:"jti"`
    ExpiresAt int64 `json:"exp"`
}
```

主体取认证上下文，绑定目标、来源、远控连接和到期时间。配对票据与能力票据分开，不二次消费 control-open 票据。能力票据建议 60–120 秒，在 `agent.hello` 或 `agent.grant.bind` 中交换为绑定当前连接的短租约 `grantId`；Main 用可信验签或现有服务端验证路径核验，不相信 renderer 自报 peer。续期只准同主体同范围或收窄，切换目标重新取票；撤销、断开、过期即禁写并清理订阅。若现有验票链不能覆盖新增 scope，先实现签名覆盖与校验再开放功能。

**P1** `PUT /api/mesh/v1/nodes/{nodeId}/agent-sessions` 请求 `{revision,sessions,deletedIds}`，返回 `{acceptedRevision}`；`GET /api/mesh/v1/agent-sessions?nodeId=&workspaceId=&state=&cursor=&limit=50` 返回 `{items,nextCursor}`。按认证账号过滤，节点本人上报，持久单调 revision、幂等删除和 tombstone，按服务端接收时间标记 stale；仅同步 nodeId、sessionId、workspaceId、脱敏标题、provider、agentName、state、pendingApprovalCount、updatedAt、revision、stale。允许禁用和清除摘要；摘要不是授权或实时事实源。

### 远程类型与 ID

```ts
type Provider = 'ola-runtime' | 'external-acp' | 'local-pty' | 'ssh-pty'
type Execution = 'starting' | 'idle' | 'queued' | 'running' | 'waiting_input'
  | 'waiting_approval' | 'cancelling' | 'completed' | 'failed' | 'exited' | 'unknown'
type Transport = 'connecting' | 'authorizing' | 'syncing' | 'ready'
  | 'reconnecting' | 'offline' | 'revoked'
type Action = 'session.read' | 'session.create' | 'session.prompt' | 'session.cancel'
  | 'session.resume' | 'terminal.read' | 'terminal.input' | 'terminal.resize'
  | 'approval.resolve' | 'history.read' | 'task.submit' | 'task.cancel'
interface AgentSessionSummary {
  sessionId: string; nodeId: string; workspaceId: string; workspaceLabel: string
  provider: Provider; agentName: string; title: string; state: Execution
  stateSource: 'runtime' | 'acp' | 'process' | 'heuristic'
  capabilities: Action[]; activeRunId?: string; pendingApprovalCount: number
  epoch: string; revision: number; createdAt: string; updatedAt: string
}
interface Cursor { streamId: string; epoch: string; seq: number }
interface AgentEvent extends Cursor {
  version: 'ola-remote-rpc/v1'; kind: 'agent.event'; subscriptionId: string
  sessionId: string; timestamp: string; eventType: string; payload: unknown
}
interface Mutation {
  requestId: string; grantId: string; workspaceId: string
  sessionId: string; expectedEpoch: string
}
```

`connectionId` 为外层远控关系，`connectionEpoch` 区分重连；`nodeId+sessionId` 是不透明远端身份，providerSessionId 只留 Main。`runId` 是一次运行，`taskId` 是一次调度，`subscriptionId` 是一次附着，`epoch` 是流代次，`seq` 从 1 单调增加，0 表示未消费。时间 UTC RFC3339，计数限制在 JS 安全整数。执行和网络状态独立。`session.create` 尚无 sessionId，用 workspaceId、profileId、requestId、grantId；禁止传任意 executable、args、env 或绝对路径。

### WS RPC：沿用外层 rpc，以下为 payload

```json
{"version":"ola-remote-rpc/v1","kind":"agent.hello","requestId":"r1","ticket":"<短期能力票据>","features":["agent-session-v1","stream-replay-v1","approval-v1","request-status-v1"]}
```

```json
{"version":"ola-remote-rpc/v1","kind":"agent.ready","requestId":"r1","connectionEpoch":"c1","grantId":"g1","features":["agent-session-v1","stream-replay-v1","approval-v1","request-status-v1"],"permissions":["session.read"],"limits":{"maxSubscriptions":8,"maxFrameBytes":65536}}
```

全部新增 kind 前缀 `agent.`。请求带 requestId，成功默认同名 `.ok` 回显 requestId，例外见表；错误 `agent.error`。作用域请求带 grantId；除创建外的会话写操作带 Mutation 全字段。权限数组仅指导 UI。旧端未协商成功只显示既有合法入口，不能自动回退执行未授权动作。

| 方法 | 关键字段 | 返回/行为 |
|---|---|---|
| hello / grant.bind | features、ticket / ticket | ready / grantId、expiresAt |
| workspace.list / profile.list | 可选 workspaceId | 授权工作区 / 可启动 profile 及能力 |
| session.list | workspaceId、cursor、limit | items、nextCursor |
| session.create | profileId、workspaceId | 桌面解析目录，返回 summary |
| session.attach / detach | sessionId、cursors / subscriptionId | attach.ok 含 subscriptionId，snapshot/replay/live；detach 仅释放订阅 |
| prompt / cancel | text / runId | request.accepted 后等待事件；不支持并发则 SESSION_BUSY |
| approval.list / approval.resolve | 可选 sessionId / approvalId、runId、decision、revision | 授权待处理项 / provider 确认后 resolved |
| terminal.input / terminal.resize | data、leaseId / cols、rows、leaseId | 写入确认不是命令完成；P0 独占授权附着发 leaseId |
| stream.ack | subscriptionId、cursor | 只确认连续已应用水位，不回 ACK |
| request.status | originalRequestId | accepted/running/completed/rejected/failed/unknown |
| P1 session.resume / history.page | sessionId / beforeCursor、limit | restored / items、nextCursor、truncated |
| P1 task.submit/list/cancel | profileId、workspaceId、prompt / states / taskId | taskId / items / 终态或受理 |
| P1 lease.acquire/release | sessionId、mode / leaseId | leaseId、generation、expiresAt / ok |

事件 `agent.event` 的 eventType 限 `session.updated`、`message.delta/completed`、`tool.started/completed/failed`、`approval.pending/resolved`、`run.started/completed/failed/cancelled`、`terminal.output/exited`（斜线表示枚举展开）。payload 按事件校验：消息带 messageId、文本增量；工具带 toolCallId、名称、状态、耗时、脱敏摘要；运行带 runId；审批带 approvalId、runId、revision、风险、范围、expiresAt、允许动作；终端带 data 或 exitCode。传输事件不另造内部 RunEvent。仅 PTY 不推断审批或任务成功。

### 可靠性与授权不变量

- 就绪：socket open → authorizing → ready 握手 → syncing → `agent.session.live` 后按能力放开输入。沿用传输 ping/pong，前台建议每 25 秒保活，连续两次无响应标记失联；应用层请求单独超时。重连 1/2/4/8/16/30 秒加随机抖动。前台恢复重新取票、递增连接代次、恢复游标并刷新审批；拒绝/撤销不无限重试。
- 隔离：`Map<connectionId, Map<subscriptionId,{sessionId,streamId,epoch,cursor}>>` 或等价多流结构。事件先验来源、连接、订阅、会话、epoch，再按流去重；`seq > last+1` 暂停应用并请求补齐。列表状态 revision 独立于输出 seq。
- 回放：先登记订阅并捕获高水位 H，再发截至 H 的一致 `agent.session.snapshot` 或 `(cursor,H]` 增量，排空恢复期缓存后发 live。epoch 不同、无游标、未来游标重发快照；游标早于 `firstAvailableSeq-1` 发 `agent.stream.gap{requestedSeq,firstAvailableSeq,recoverable}`，明确缺失，不能假装恢复。每 250 ms 或批量阈值 ACK，建议帧上限 64 KiB，慢消费者超限暂停并要求恢复，不无限堆积。P1 原始字节用 `{encoding:'base64',startOffset,endOffset,data}`，不得把去 ANSI 文本伪装为原始字节。
- 幂等：按认证账号、来源设备、目标设备、requestId 原子登记，另存动作及资源摘要；同键不同内容拒绝，重连重查先复验授权。受理后才显示 accepted；运行终态来自 provider。未知结果先查 status，绝不自动重发 PTY 输入、创建、批准、取消或 prompt。崩溃后不能证明执行结果时标 unknown，不承诺 exactly-once。
- 每次操作验证账号、设备、远控关系、票据、工作区、原 owner、会话、动作、租约/审批。审批校验 runId、操作摘要、revision、期限，原子单次决策；高风险可要求桌面本地确认。原始 PTY 写相当于 shell 权限，关键词列表不是安全边界，默认关闭，显式授权、单写、本机可抢回。SSH 独立范围。禁止扩大无人值守审批额度。

错误格式：`{"version":"ola-remote-rpc/v1","kind":"agent.error","requestId":"r2","code":"SESSION_BUSY","retryable":false,"message":"Session busy"}`。HTTP 对照仅用于 API；WS 直接传 code，不返回堆栈。

| HTTP | code | 客户端动作 |
|---|---|---|
| 401 | AUTH_REQUIRED、TOKEN_EXPIRED | 登录或刷新票据，不重放写入 |
| 403 | DEVICE_FORBIDDEN、CAPABILITY_DENIED、WORKSPACE_FORBIDDEN | 退出或禁用并提示 |
| 404 | SESSION_NOT_FOUND | 不泄露其他账号资源，刷新 |
| 409 | SESSION_EXITED、SESSION_BUSY、LEASE_CONFLICT、EPOCH_MISMATCH | 只读、等候、请求租约或重新附着 |
| 409 | STREAM_GAP、REQUEST_OUTCOME_UNKNOWN、IDEMPOTENCY_CONFLICT | 快照、查状态、拒绝重复键 |
| 409/410 | APPROVAL_ALREADY_RESOLVED、APPROVAL_EXPIRED | 更新审批终态 |
| 426/429 | PROTOCOL_UNSUPPORTED、RATE_LIMITED | 提示升级或退避 |
| 503 | NODE_OFFLINE、PROVIDER_UNAVAILABLE | 保留草稿，显示原因 |

## 3. 移动交互验收基准

- **工作台**：标题、在线设备数、加号；设备/项目筛选；全部、运行、待处理、异常、历史；置顶待审批汇总。卡片依次为 Agent+状态、工作区、当前任务摘要、设备+时长/更新时间、审批数/过期标记。待审批→等待输入→失败→运行→排队→空闲→完成→退出；同组按活动倒序，不随 token 重排。P0 当前设备，P1 聚合。保留原设备入口。
- **详情**：标题点开快速会话切换，下方固定真实项目、设备、运行时长；会话/终端按能力显示。工具卡折叠，失败展开摘要，正文可复制。文件、Git、桌面进更多菜单。底部工作区提示、草稿、发送或中断。切换会话保留独立草稿及锚点，切项目不暗换现有会话 cwd。新建流程：设备→授权工作区→配置档→初始任务。
- **输入**：未 ready、只读、退出、无租约禁写；不支持并发时运行中禁发。发送中→受理→运行→终态；失败保留草稿，未知提供查询。键盘上方固定 Esc、Tab、Ctrl、方向键、Ctrl+C、粘贴、更多；多行预览。清空本地显示不执行远程命令。Ctrl+C 只发控制字符，不等于取消 run。
- **审批**：首页一步打开底部面板，列设备、项目、Agent、操作类型、范围、风险、脱敏参数、可展开详情、剩余时间。拒绝/仅本次允许；提交中锁按钮，收到 provider 最终确认再移除。过期、另端处理、本机确认各有提示，不提供永久放行。
- **反馈**：没设备→添加；离线→上次在线和刷新；待授权→取消；无会话→新建；断网→重试；退出→退出码与新建；缺历史→重新同步；撤销→退出。断网不改运行终态。
- **渲染**：网络解码与 UI 提交分离，33–50 ms 批量，非可见摘要 500–1000 ms。按行/块虚拟列表，活跃会话窗口初值 1–2 MiB。靠底 64 pt/dp 且未主动回看才跟随，上滑冻结，未读浮钮点击返回。横屏和软键盘不遮挡输入。
- **视觉**：复用主题；页边距 16–20、卡间距 10–12、圆角 12–16、正文 15–16、等宽 12–14 可调；iOS 点击区至少 44 pt、Android 48 dp。运行蓝、审批琥珀、完成绿、失败红、离线灰，同时配图标和文字。检查动态字体、深色、VoiceOver/TalkBack。交付窄屏、深色、审批、断线截图。

## 4. 自检命令字典

每行从 Ola 根目录独立运行；各任务的“检查”列出必须执行的命令编号。先核实当前脚本及依赖；缺 SDK、模拟器、测试账号或工具时记录阻塞，不可报告通过。D3 为人工验证，结束关掉自己启动的进程。

```bash
# D1
npm run typecheck && npm run lint
# D2
npm run test:runtime && npm run typecheck:runtime && npm run verify:remote-authorization && npm run verify:terminal-owner-isolation
# D3
npm run dev
# S1
(cd ../ola-admin && npm run server:test)
# S2
(cd ../ola-admin && go -C server test -race ./internal/httpapi/... ./internal/signaling/...)
# S3
(cd ../ola-admin && npm run test:unit && npm run build)
# M1
(cd ../ola-mobile/src/android && ./gradlew :app:compileDebugKotlin :mesh:testDebugUnitTest :app:testDebugUnitTest)
# M2
(cd ../ola-mobile && bash scripts/run_ios_standalone_tests.sh)
# M3
(cd ../ola-mobile && xcodebuild -project src/ios/OlaMobile.xcodeproj -scheme OlaMobile -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build)
# C1：T15 创建脚本后执行
(cd ../ola-mobile && python3 scripts/tests/remote_agent_contract_test.py)
```

M2 仅源码契约，M3 仅编译。额外在可用的真实测试 target 跑 Swift 行为测试，记录具体 scheme、destination 和结果。D2 若不能加载 Electron，拆出纯逻辑并注入假 provider，不给 runtime 引入 Main 依赖。

## 5. 原子任务与合并顺序

### Phase 1 · P0 契约与服务端

#### T01 · D · 冻结跨端协议 · 无前置

- [新增] `D/src/shared/remote-agent-protocol.ts`、`V/remote-agent-protocol.test.ts`、`D/tests/fixtures/remote-agent/v1/*.json`；[修改] `D/src/shared/remote-terminal-protocol.ts`；[参考] O4、O6。
- 骨架：`parseRemoteAgentRpc(unknown) → validateVersion → validateKind → validateSizeAndFields → discriminatedUnion`。按第 2 节逐方法固定请求、响应、失败样例；禁止仅用 TS 断言。四端共享同一 fixture 版本，CI 独立仓使用受控副本并校验摘要。
- 检查 D1、D2。DoD：正常、旧版、未知 kind、缺字段、重复/乱序、过大帧、过期票据均有样例；旧协议兼容，Go/Kotlin/Swift 字段对照确认后解锁并行任务。

#### T02 · S · 票据作用域 · T01

- [修改] `H/mesh.go`、`H/mesh_test.go`；[新增] `H/agent_scope.go`、`H/agent_scope_test.go`；[参考] O5。
- 骨架：`validateAgentScope(principal, source, target, scope) → sameAccount && authenticatedSource && declaredCapability && allowedActions`。扩展签发及验证两端，scope 被签名覆盖；服务端不猜测本机 owner。
- 检查 S1、S2。DoD：跨账号、来源不符、过期、撤销、篡改、空范围与扩大续票均拒绝；旧票据不获新写权限。

#### T03 · S · 信令授权与背压 · T01、T02

- [修改] `G/http.go`、`G/hub.go`、`G/hub_test.go`；[参考] O5、O6。
- 骨架：`relay(frame) → authorizedSession.contains(peer) && !expired && withinLimits → boundedForward`。沿用共享会话支持、一次配对消费、ping/pong；不把业务授权仅放在 WS 中继。
- 检查 S1、S2、S3。DoD：未授权、关闭后转发、超频、超大帧均被处理；跨实例授权有效，旧 WebRTC 与 RPC-only 回归。

### Phase 2 · P0 桌面执行面

#### T04 · D · 统一注册表 · T01

- [新增] `R/agents/{agent-provider,agent-session-types,agent-session-registry}.ts`、`V/remote-agent-registry.test.ts`；[参考] O1。
- 骨架：`AgentProvider { kind; list(ctx); create(ctx,input); attach(ctx,id); cancel?(ctx,id,runId) }`。按后端注册，公开 ID 到真实资源映射留 Main，逐项过滤，单后端失败局部降级。
- 检查 D1、D2。DoD：ID 不冲突，失效 provider 不拖垮列表，未授权项不可见，不支持动作明确报错。

#### T05 · D · 内置和外部 ACP · T04

- [修改] `R/desktop-acp-adapter.ts`、`D/src/main/acp/acp-session-manager.ts`；[新增] `R/agents/{ola-runtime-provider,external-acp-provider}.ts`、`V/remote-agent-acp-provider.test.ts`；[参考] O2、O3。
- 骨架：`manager.listShareableSessions(ctx) → filter(policy.canRead) → toRemoteSummary`。为外部会话增加受限观察接口；内置仍走现有 runtime，审批保留 `unattended:false`。只允许注册过的 profile 启动。
- 检查 D1、D2、D3。DoD：手机与桌面操作同一真实会话；保留窗口 owner、工作区、默认并发 4、休眠与关闭回收；不伪造窗口或扩大 local-personal 可见范围。

#### T06 · D · PTY 适配和序号 · T04

- [修改] `D/src/main/terminal/terminal-session-manager.ts`、`D/src/main/ipc/terminal-handlers.ts`；[新增] `R/agents/local-pty-provider.ts`、`V/remote-terminal-replay.test.ts`；[参考] O7。
- 骨架：`chunk = {seq: session.nextSeq++, data}; append(chunk); trimToByteLimit(); updateFirstAvailable()`。替换从缓存尾推算序号的方式，输出结束后再发布退出，默认不共享全部本机终端。
- 检查 D1、D2。DoD：超过 64 KiB、单块淘空、多字节边界、退出尾包可测；序号不回退，退出禁写，detach 不 kill。

#### T07 · D · 逐资源授权和订阅隔离 · T02、T04–T06

- [修改] `D/src/main/ipc/remote-handlers.ts`、`R/{rpc-dispatcher,access-mode,account-client}.ts`；[新增] `R/agents/{agent-authorization,agent-subscriptions}.ts`、`V/remote-agent-authorization.test.ts`；[参考] O5。
- 骨架：`authorize(ctx, action, session) → verifyGrant → verifyWorkspace → verifyOwner → verifyAction → bindSubscription`。不再对新 ACP 流使用连接级 Set 广播；旧路径同样按订阅过滤。P0 独占 PTY 写租约，创建由桌面解析 workspaceId，拒绝错配。
- 检查 D1、D2。DoD：连接 A 不收到 B 的输出/审批；未共享会话、跨项目、授权失效均拒绝；断开释放，WS 与 DataChannel 采用同一策略。

#### T08 · D · 回放、流控、幂等 · T07

- [新增] `R/agents/{agent-stream-broker,agent-request-ledger}.ts`、`V/{remote-agent-stream,remote-agent-idempotency}.test.ts`；[修改] `R/rpc-dispatcher.ts`；[参考] O6。
- 骨架：`ledger.executeOnce(key, digest, dispatchAuthorizedMutation)`；`subscribe → capture(H) → snapshotOrReplay(H) → drain → live`。登记请求与执行状态，无法恢复的崩溃窗口返回 unknown，不重投；按第 2 节实现 gap/ACK。审批用版本比较原子决策。
- 检查 D1、D2。DoD：重复 prompt、跨端同时审批仅执行一次；快照期间新增事件不丢，慢消费者内存有界，未知 PTY 输入不重播。

#### T09 · D · 连接管理与撤销面板 · T07、T08

- [修改] `X/components/remote/RemoteControlHost.tsx`、`X/stores/{remote-peer-store,remote-signaling-store}.ts`；[新增] `X/components/remote/AgentAccessPanel.tsx`、`X/stores/remote-agent-store.ts`；[参考] O11。
- 骨架：`connectionId → {peer, permissions, attachedSessionIds, expiresAt}`；展示共享、只读、期限、待审批与撤销；撤销由 Main 执行后刷新。保持单 Peer 边界，不宣称支持多人同时控制。
- 检查 D1、D2、D3。DoD：本机可禁写和撤销，RPC-only 不采屏，原远程桌面正常；切换连接旧事件被丢弃。

### Phase 3 · P0 原生移动与集成

T10/T11 从 T01 fixtures 开始，可与 Phase 2 并行；真实联调须等 T08。不要以 mock 验收替代 T15。

#### T10 · M Android · 可靠 RPC · T01，联调 T08

- [修改] `A/remote/RpcRelaySession.kt`；[新增] `A/remote/agent/{AgentProtocol,AgentConnectionState,AgentSessionReducer}.kt`、`AT/remote/agent/AgentSessionReducerTest.kt`；[参考] O4。
- 骨架：`onEvent → checkGeneration → cursor[node,session,stream] → ignoreDuplicate / recoverGap / apply`。检查 OkHttp send 返回值、请求超时、重取票据和前后台恢复，传输成功不代替桌面确认。
- 检查 M1。DoD：WS open 非就绪；断线保留草稿；代次错误丢弃；恢复不重复；已退出禁写；既有 RpcRelaySessionTest 通过。

#### T11 · M iOS · 可靠 RPC · T01，联调 T08

- [修改] `I/Agent/Mesh/RpcRelaySession.swift`；[新增] `I/Agent/Remote/{RemoteAgentProtocol,AgentSessionStore,AgentConnectionController}.swift`、`M/scripts/tests/RemoteAgentReducerTests.swift`；[参考] O4。
- 骨架：`actor AgentStreamReducer { cursors[StreamKey]; receive(event) → applied | ignored | needsRecovery }`，UI 主线程提交；显式捕获发送、取票错误，前台恢复更新代次。将新文件纳入实际 target 和可执行测试入口。
- 检查 M2、M3 及 Swift 行为测试。DoD：断线、切换、审批恢复与 Android 一致；不破坏本地聊天工具远程委派。

#### T12 · M Android · 工作台与详情 · T10

- [修改] `A/ui/{MainActivity,DeviceManagementScreen}.kt`；[新增] `A/ui/agent/{AgentHubScreen,AgentSessionCard,AgentDetailScreen,AgentComposer,AgentApprovalSheet}.kt`；[参考] O3、O4。
- 骨架：`LazyColumn → items(sessions, key=nodeId+sessionId) → AgentSessionCard → AgentDetailScreen`。按第 3 节实现新建、筛选、发送和审批；沿用 Compose 主题。
- 检查 M1 和小屏模拟器。DoD：首页可直达审批，标题快切保留草稿，不混用文件项目和执行项目；旧设备功能仍可达。

#### T13 · M iOS · 工作台与详情 · T11

- [修改] `I/Views/Content/ContentView+ChatContainer.swift`、`I/Views/Devices/DeviceManagementView.swift`；[新增] `I/Views/AgentHub/{AgentHubView,AgentSessionCard,AgentDetailView,AgentComposerView,AgentApprovalSheet}.swift`；[参考] O3、O4。
- 骨架：`ScrollView → LazyVStack → ForEach(stableID) → AgentSessionCard`，按原导航呈现详情和审批 sheet，关闭视图仅 detach。
- 检查 M2、M3 和小屏模拟器。DoD：与 T12 行为一致，动态字体和深色不遮按钮，已处理审批同步，返回不杀进程。

#### T14 · M 双端 · 终端输入与滚动 · T10–T13

- [新增] `A/ui/agent/{AgentTerminalScreen,TerminalAccessoryBar}.kt`、`A/remote/agent/TerminalOutputBuffer.kt`、`I/Views/AgentHub/{AgentTerminalView,TerminalAccessoryBar}.swift`、`I/Agent/Remote/TerminalOutputBuffer.swift`；[参考] O6、O7。
- 骨架：`shouldFollow = nearBottom && !readingHistory`；`canInput = ready && writable && !exited && ownsLease`。分块批量刷新，保留现有 Ctrl+C/Tab，缺流提示与锚点按会话存储。
- 检查 M1、M2、M3。DoD：持续输出时用户回看不跳底，未读按钮恢复跟随；每个键只发往选中会话，粘贴多行预览；断连、退出、撤销禁写。

#### T15 · D/S/M · P0 集成门禁 · T03、T09、T14

- [新增] `V/remote-agent-integration.test.ts`、`G/agent_relay_test.go`、`AT/remote/agent/AgentRecoveryTest.kt`、`M/scripts/tests/remote_agent_contract_test.py`；[参考] O4、O6、O9。
- 骨架：`fixture → decode per platform → compare fields/errors → attach → prompt → disconnect → resume → approval → cancel → detach`。脚本检查 fixtures 一致性，不以源码字符串检查代替行为联调。
- 检查 D1–D3、S1–S3、M1–M3、C1 和第 6 节全部案例。DoD：真实桌面、服务端、Android、iOS 和旧 Web 组合有可复核结果；任一安全失败或未验证的关键链路阻断发布。**首轮在此停止。**

### Phase 4 · P1 多设备、调度与历史

#### T16 · S · 脱敏目录 · T15

- [修改] `H/{mesh,router}.go`；[新增] `H/{agent_sessions,agent_sessions_test}.go`；[参考] O10。
- 骨架：`verifyNode → compareRevision → upsertOrTombstone → listByAccount`；实现第 2 节 PUT/GET，接入现有共享存储，不用单进程 map。
- 检查 S1–S3。DoD：跨账号不可见、旧 revision 不覆盖、过期标记、删除和禁用可验证；无路径、命令正文或工具参数。

#### T17 · D/M · 摘要发布与跨设备列表 · T16

- [修改] `R/{account-client,mesh-node}.ts`、`A/ui/agent/AgentHubScreen.kt`、`I/Views/AgentHub/AgentHubView.swift`；[新增] `R/agents/agent-summary-publisher.ts`；[参考] O10。
- 骨架：`listPublishable → redact → publishIfChanged`；移动先读摘要，打开详情时重新授权并以 RPC 校正。
- 检查 D1、D2、S1、M1–M3。DoD：同名会话不冲突，无需全连所有主机；过期摘要不能触发写入，可关闭同步。

#### T18 · D · 任务队列 · T15

- [新增] `R/agents/{agent-task-scheduler,agent-task-queue,agent-task-repository}.ts`、`V/remote-agent-scheduler.test.ts`；[修改] `X/hooks/use-remote-mesh-tasks.ts`；[参考] O8、O9。
- 骨架：`claimNext → verifyPolicy → reserveCapacity → dispatchViaExistingRuntime → persistOutcome`。任务含 taskId、profileId、workspaceId、runId、priority、state；复用 Cron/运行入口，BusinessRepository 版本迁移，未确认执行结果不得重新排队。
- 检查 D1、D2。DoD：重启、重复 Mesh、排队取消、运行取消、同工作区写冲突和并发上限通过；不能凭 PTY 静默判成功。

#### T19 · D/M · 历史与恢复 · T08、T15

- [新增] `R/agents/agent-history-provider.ts`、`A/ui/agent/AgentHistoryScreen.kt`、`I/Views/AgentHub/AgentHistoryView.swift`；[修改] `R/{desktop-acp-adapter,rpc-dispatcher}.ts`；[参考] O1、O3。
- 骨架：`page(beforeCursor) → {items,nextCursor,hasMore,truncated}`。区分数据库消息、支持 resume 的外部 ACP、厂商历史和 PTY 内存窗口。
- 检查 D1、D2、M1–M3。DoD：翻页不重不漏、加载旧记录保留锚点，不支持恢复的 provider 不显示 resume，不上传原始历史。

#### T20 · D · SSH 纳管 · T07、T15

- [新增] `R/agents/ssh-pty-provider.ts`、`V/remote-agent-ssh-scope.test.ts`；[修改] `D/src/main/ipc/ssh-handlers.ts`、`D/src/main/ssh/{ssh-session-scope,ssh-workspace-authorization}.ts`；[参考] O12。
- 骨架：`authorizeExistingSshWorkspace → verifySharedSession → attachReadOnly`；写入只有独立许可与租约才可启用。
- 检查 D1、D2。DoD：SSH 凭据不出桌面，普通终端权限不能继承，工作区撤销即时断开。

#### T21 · D/M · VT 终端与租约 · T06、T14、T15

- [新增] `R/agents/terminal-input-lease.ts`、`A/remote/agent/TerminalEmulatorAdapter.kt`、`I/Agent/Remote/TerminalEmulatorAdapter.swift`；[修改] `R/agents/local-pty-provider.ts`、`A/ui/agent/AgentTerminalScreen.kt`、`I/Views/AgentHub/AgentTerminalView.swift`；[参考] O7。
- 骨架：`lease = {leaseId,sessionId,holderDeviceId,expiresAt,generation}`；只有持有者能写和 resize。先评估现有依赖、许可证、包体与真实字节源；限制终端自动剪贴板及外链。若传输仍单 Peer，先验证本机+远端观察者，不能宣称多远端并发。
- 检查 D1、D2、M1–M3。DoD：租约抢回及过期立即禁写，Unicode、光标覆盖、横屏、全屏程序实测；无原始源时保留文本模式。

### Phase 5 · P2 进阶能力

#### T22 · S/D/M · 跨节点路由 · T16–T18

- [新增] `H/agent_tasks.go`、`R/agents/agent-task-routing.ts`、`A/ui/agent/AgentTaskBoardScreen.kt`、`I/Views/AgentHub/AgentTaskBoardView.swift`；[参考] O8、O9。
- 骨架：`eligible = authorized && workspaceMatches && profileAvailable && online && capacity`；默认固定节点，跨节点迁移需重新确认及原子执行权。
- 检查 D1、D2、S1、S2、M1–M3。DoD：节点离线不自动换机，同任务不双跑，错过策略、回执与取消可追踪。

#### T23 · S/M · 后台通知 · T16、T17

- [新增] `H/agent_notifications.go`、`A/remote/agent/AgentNotificationRouter.kt`、`I/Agent/Remote/AgentNotificationRouter.swift`；[参考] O4。
- 骨架：`notification(nodeId,sessionId,approvalId,expiresAt) → authenticate → fetchLiveApproval`。先确认 APNs/Android 推送基础设施，通知不携带敏感内容，不直接批准。
- 检查 S1、S2、M1–M3 及真机推送。DoD：过期或已决通知只显示终态；无推送权限仍可在前台恢复。

#### T24 · D/S/M · 审计与隐私 · T15

- [新增] `R/agents/agent-audit.ts`、`H/agent_audit.go`、`A/ui/agent/AgentAuditScreen.kt`、`I/Views/AgentHub/AgentAuditView.swift`；[参考] O5。
- 骨架：`audit(requestId, actorDeviceId, targetDeviceId, sessionId, action, decision, timestamp)`；复用现有审计管道，明确保留期和删除策略。
- 检查 D1、D2、S1、S2、M1–M3。DoD：允许、拒绝、失败可追溯，跨账号隔离；脱敏测试不含密钥、终端流、完整工具参数或文件正文。

## 6. 集成验收、发布和回滚

准备同账号桌面、Android、iOS、旧 Web，另备不同账号；两个授权范围不同的工作区，各放无敏感内容的测试会话。每行在两移动平台分别记录步骤、预期、实际、日志或截图、版本。测试使用隔离账号和测试项目。

| 编号 | 操作 | 必须观察到 |
|---|---|---|
| F01–02 | 桌面分别开内置和外部 ACP，手机接续 | 同一真实会话，非复制历史新开运行 |
| F03–04 | 两个 PTY 和两个 Agent 并发输出并快速切换 | 每个标记只在所属会话，无旧代次或审批串流 |
| F05 | 文件浏览切项目，向已有会话提问并新建 | 旧会话不暗换 cwd，新会话以桌面确认工作区为准 |
| F06–07 | 提问、重复同 requestId、同键不同参数 | accepted 不冒充完成，只运行一次，冲突被拒 |
| F08–09 | 取消特定 run，向指定终端发 Ctrl+C | 互不影响，其他会话继续运行 |
| F10–12 | 审批允许、拒绝、到期，桌面手机同时决策 | provider 单次生效，过期拒绝，异端同步 |
| F13–15 | 发送前断网、ACK 前断网、缓存淘汰后重连 | 草稿保留，查状态而非重发，无重复，缺口明确 |
| F16–18 | 终端退出、桌面撤销、跨账号访问 | 退出只读、即时禁写、其他账号不可枚举或操作 |
| F19–20 | 旧 Web/旧桌面/旧手机组合、RPC-only | 合法旧功能保留，新能力无授权不启用，不采屏 |

弱网补测：Wi-Fi 切蜂窝、断网 5/60 秒、后台 30 秒/10 分钟、桌面睡眠和重启、首次拒绝、旧连接迟到。前台恢复不依赖旧 socket；用户回看时绝不强制滚底。建议目标（待测）：已连接详情 P95 ≤500 ms、正常网络列表 ≤2 s、动作 ACK ≤1 s、网络恢复且无需人工审批时同步 ≤5 s。连续输出 30 分钟无无界内存增长；越权、串流、重复副作用均为零。

兼容：旧服务端不能验证 scope 时禁用新增写入；旧桌面没有 hello 时不伪造目录；新服务端兼容原权限内的旧设备；授权失败不得自动切旧通道。灰度顺序：服务端兼容→桌面默认关闭共享→内部只读→移动 Hub→结构化写入与审批→独立 PTY 写→P1 摘要与调度→SSH。建议分开控制 `agentHubEnabled`、`externalAcpSharingEnabled`、`terminalWriteEnabled`、`agentDirectoryEnabled`、`agentSchedulerEnabled`、`sshSharingEnabled`，权限必须由服务端和桌面强制执行，不能只隐藏按钮。

回滚：禁新连接和受影响能力，撤销授权及租约，释放订阅；不删除历史、不 kill 现有进程、不回退安全限制。涉及存储先做旧版可读的增量迁移，验证升级/回退和数据保留。发生越权、重复执行或串流立即停止灰度。

### 每项任务交付格式

```text
任务 ID / 仓库 / 工作树基线 / 前置结果：
实际修改文件与偏离计划的理由：
契约、权限及旧版兼容变化：
执行命令、退出码、测试数和既有失败：
真机/模拟器、版本、复现步骤、截图或脱敏日志：
逐条 DoD：通过 / 失败 / 未验证；阻塞及下一步：
回滚方式与下一任务依赖：
```
