# Ola 多 Agent 终端聚合调度与远程访问：四仓调研与差距分析

2026-12-14 · V1.0 · 供产品、架构、客户端及服务端评审。实施详见 [跨端执行手册](remote-agent-implementation.md)。

## 1. 调研基线与限制

下表记录原调研时的现场，不代表阅读本文时的工作树。三个同级仓库均先执行 `git status --short`，仅对干净仓执行 `git pull --ff-only`。

| 仓库 | 拉取前 | 调研基线 | 处置 |
|---|---|---|---|
| Ola `./` | `04ab91b` | `04ab91b` + 工作树 | 167 条状态，未拉取 |
| `../Octopus` | `e121a39c` | `3126de2f` | 干净，快进成功，后续严格只读 |
| `../ola-admin` | `24e1445` | `24e1445` | 干净，已是最新 |
| `../ola-mobile` | `875c4385b` | `875c4385b` + 工作树 | 146 条状态，含子模块，跳过拉取 |

没有 reset、stash、强制合并或修改业务代码。桌面与移动结论包含未提交实现，不能只按 HEAD 复原。以下基于源码、调用关系和测试代码，未运行 Electron、Go 服务或移动真机；行号是定位线索。界面诊断是从布局和事件处理推导的体验风险，并非截图审核、性能实测或线上事故。下文的目标设计与估算不是已有能力。

## 2. 结论与产品目标

现状是“接管一台电脑，再找功能和会话”。目标是“先看到哪个 Agent 需要我，再进入正确会话”。已有 PTY、外部 ACP、内置 Agent、SSH、设备配对、Mesh、RPC 和原生移动控制台，不宜重写。缺口集中在四个问题：手机看到的是不是桌面上的同一个 Agent？动作是否落在正确项目？断线时是否知道执行结果？多个会话之间能否确保隔离？

优先统一桌面会话目录和授权，再做可恢复通信、移动工作台与审批。完整 VT 终端、跨设备摘要和调度不阻塞 P0。不要把手机端的文本终端包装成结构化 Agent，也不要把管理服务变成执行 shell 的主机。

## 3. Octopus 的机制与借鉴边界

路径相对 `../Octopus/`。C#/.NET 11、Avalonia、NativeAOT，按 Agents、ACP、Terminal、Remote、App 分层；见 `Directory.Build.props:3`、`src/Octopus.App/Octopus.App.csproj:10,26-27`。借鉴协议与状态管理，不移植桌面 UI 或依赖。

| 链路 | 关键源码 | 机制与对 Ola 的启发 |
|---|---|---|
| Agent 接入 | `src/Octopus.Agents/AgentsServiceCollectionExtensions.cs:26-36,52-58,73-80` | 目录、扫描、启动命令编译、模型、MCP、Claude/Codex 等历史读取器。把配置档、会话、进程分开 |
| ACP 兼容 | `src/Octopus.Acp/Dialects/AcpDialects.cs:9-38` | 标准协议和厂商方言并存，resume、审批等按实际能力暴露 |
| 生命周期 | `src/Octopus.App/AgentGui/AgentGuiTabViewModel.cs:2941-2963,3375-3391` | 工作目录、恢复 ID、取消令牌、连接代次；失败释放，旧异步结果不能覆盖新选中项 |
| PTY | `src/Octopus.Terminal.MiniPty/MiniPtyConnection.cs:11-37` | 异步读取字节，区分进程退出与输出结束，避免丢失最后一段日志 |
| 远端回放 | `src/Octopus.Remote.Host/HostConnection.cs:786-849,881,1986-1998` | ACP 快照和递增增量；终端按字节位置、ACK、约 1 MB 有界缓存续传，慢消费者可被停止；不是无限历史 |
| 客户端 | `src/Octopus.App/AgentGui/RemoteAgentGuiTabViewModel.cs:59-70,151-156` | 有序状态、快照、权限选项；UI 不应凭最新字符串推断完整会话 |
| 调度 | `src/Octopus.App/Services/ProjectScheduler.cs:63,125-128,359-390,493-553` | 约 20 秒轮询，处理错过的运行，后台创建 GUI/终端会话，GUI 监听 TurnFinished 回写结果。未确认终端分支等价完成回调 |
| 调度测试 | `tests/Octopus.App.Tests/Explorer/ProjectSchedulerTests.cs:56,165` | 重启去重和错过策略，不能据此断言有分布式负载均衡 |
| 授权 | `src/Octopus.Remote.Host/HostConnection.cs:112-118,1785-1813` | 团队模式校验主机票据、主体、到期及 RPC 权限，续票保持身份。个人模式完整鉴权未核实 |

值得复制的设计是两类流分开处理：结构化消息用快照、增量与序号；原始终端用字节位置与流控。历史恢复、重新连接和恢复进程是三件事。

## 4. Ola Desktop：执行面

路径相对 Ola。Electron Main 持有系统权限及 IPC，preload 暴露窄接口，React 19/Zustand renderer 负责交互。生产 TS runtime 在 `src/runtime/host/isolated.ts` 的 utilityProcess 中，`src/main/runtime/runtime-host-bridge.ts` 负责反向调用。新增设备授权和 PTY 聚合应在 Main；`src/shared/runtime/contracts.ts` 的 RunEvent 是内置运行时事实源，不在 runtime 引入 Electron、React 或另建 worker。

### 4.1 同名 ACP 不是同一个会话库

- `src/main/acp/acp-session-manager.ts:46,113-125,160-173,213-214,249`：外部子进程、活跃/休眠会话、日志、默认并发 4、窗口关闭回收、owner 与 workspace 绑定。另见 `src/main/acp/acp-ipc-handlers.ts`、`src/main/acp/acp-usage-recorder.ts`、`src/renderer/src/components/chat/AcpSessionsDialog.tsx`。
- `src/main/remote/desktop-acp-adapter.ts:193,309-362,387-426`：远端适配合并内存和 `local-personal` 最近约 50 个数据库会话，恢复最近约 200 条消息、约 16 条上下文，通过本机模型提交运行。不是外部 ACP 管理器的全量远程映射。`:260-271,417,456-467` 强制 `unattended:false` 并用 `run.interact` 处理审批。
- 结论：应让两个 provider 并存，共用受限目录，不能把远端出现的“ACP”标签理解成已经纳管全部外部 CLI。不能为了共享而绕过原 owner 或扩大历史可见范围。

### 4.2 终端、SSH 和历史

`src/main/terminal/terminal-session-manager.ts:7,29-34,67,172-176` 使用 `pty.spawn`、输出监听、文本块 seq 和 64 KiB 有界缓存。序号取 `(session.buffer.at(-1)?.seq ?? 0) + 1`，超大块导致缓存全淘空后存在回退风险。应把计数器、可恢复起点和流代次从缓存内容分离；`lastSeq` 不能说明被淘汰内容是否完整。`src/main/ipc/terminal-handlers.ts` 的终端所有权约束须保留。

`src/main/ipc/ssh-handlers.ts:1109,1191-1200` 已有 shell 与 IPC、工作区授权；`src/main/ssh/` 的 `ssh-session-scope.ts`、`ssh-workspace-authorization.ts`、`ssh-workspace-switch-gate.ts`、`ssh-workspace-revocation.ts` 以及 `src/main/runtime/ssh-runtime-tools.ts` 构成独立边界。后续 SSH provider 只暴露授权会话，不能把密钥或连接配置发给手机。

### 4.3 远控传输、订阅及授权

| 源码 | 已有能力与不足 |
|---|---|
| `src/renderer/src/components/remote/RemoteControlHost.tsx:69-96` | 全局监听及本机访问开关。只访问 Agent 不应强制采屏 |
| `src/renderer/src/stores/remote-signaling-store.ts:67-109` | 设备令牌、`ola-remote-v1` 子协议；WS connected 不代表 Agent 可用 |
| `src/renderer/src/stores/remote-peer-store.ts:279-298,379-447,540-587` | WebRTC 视频、有序 DataChannel、纯信令 RPC，当前单 Peer 状态不能直接视为多控制端管理器 |
| `src/main/ipc/remote-handlers.ts:752-814,831-868` | 接入 `listAllTerminalSessions()` 和桌面 ACP 适配器。检查可信 IPC、远控 owner 并清理 WebContents；这不等于每个资源已按工作区及动作授权 |
| `src/shared/remote-terminal-protocol.ts:103-148`、`src/main/remote/rpc-dispatcher.ts:246-457` | `ola-remote-rpc/v1` 已有 terminal 列表、创建、attach、detach、输入、resize、输出及 ACP 快照、prompt、取消、审批 |
| `src/main/remote/rpc-dispatcher.ts:149-202` | 终端用 `Map<连接, Set<终端>>`；ACP 用连接 ID 集合分发更新。多 Agent 下缺会话级订阅关系，客户端过滤不能替代主机隔离 |
| `src/main/remote/access-mode.ts:20-21,135-182` | 普通任务确认、无人值守准入与工具审批共享 12 小时 200 次额度，运行须绑定活动会话。不能自动扩展成所有 CLI 写入授权 |

### 4.4 Mesh 与异步任务

`src/main/remote/mesh-node.ts:29`、`src/main/remote/account-client.ts:641-799` 涵盖节点、心跳、票据、事件、任务和回执。`src/renderer/src/components/remote/MobileMeshWorkspace.tsx:53-102` 是桌面端管理移动设备和发送任务的页面，不是手机客户端；`src/renderer/src/hooks/use-remote-mesh-tasks.ts:71-106` 获准后走 `sendChatMessage`。应保留 Mesh 异步投递，实时输出走 RPC，本机历史归 BusinessRepository；不要把同步文件或配置当作实时会话日志。

## 5. ola-admin：控制面

路径相对 `../ola-admin/`，H 代表 `server/internal/httpapi/`。Go 后端、Web 控制台。

| 链路 | 已有实现 | 差距 |
|---|---|---|
| 身份 | `H/router.go:143,154-156,413-452,538-555`、`H/oauth.go:24-27`：`/api/auth/login`、`/api/oauth/device/{start,info,approve,token}`、`POST /api/devices/register`、`GET /api/devices`、`POST /api/devices/{id}/signaling-token` | 设备归属不等于具体 Agent 的读写授权 |
| 配对 | `H/router.go:190-204`：`/api/pairing/{create,refresh,revoke,resolve,auto-resolve}`，自动配对限同账号 | 需要独立标明操作范围与撤销语义 |
| 信令 | `server/internal/signaling/http.go:34`、`hub.go:466-487`、`hub_test.go:493-503`：`/ws/signaling`、control-open、一次性授权消费、未授权 RPC 拒绝，已有 ping | 需要端到端就绪、重连代次、请求结果及流控。不能把中继保活当作远端存活 |
| Web 客户端 | `src/remote.ts:170-171,461-496`：DataChannel 优先、WS 回退、已有 terminal RPC 和 lastSeq | 破坏 v1 会同时影响浏览器，不能只测手机 |
| Mesh | `H/mesh.go:33-44,139-144,194-206,256,371-404,629-650`、`H/mesh_test.go:163-193`：`/api/mesh/v1/` 下 nodes/register、nodes、capability-tickets、events；双节点同账号、目标声明、白名单、验签、防重放、目标设备游标读取 | 已有 terminal.attach、acp.attach、workspace.read、task.execute 等；仍需细化资源与动作，执行端最终裁决 |
| 同步 | `src/api/devices.ts:20-28,79`、`src/pages/console/DevicesPage.tsx:150-162`：配置版本和约 2 秒任务轮询 | 未确认远控独立 SSE；模型 SSE 不是设备控制流。缺跨设备 Agent 摘要和过期标记 |

## 6. ola-mobile：移动产品及体验专项

路径相对 `../ola-mobile/`。iOS 为 SwiftUI；Android 为 Kotlin Compose，`src/android/settings.gradle.kts:14` 指向 `ola-runtime/app`。表中缩写：

- **ID** `src/ios/Views/Devices/DeviceManagementView.swift`；**IR** `src/ios/Agent/Mesh/RpcRelaySession.swift`。
- Android 根 `src/android/ola-runtime/app/src/main/java/com/olaai/mobile/`；**AD** `ui/DeviceManagementScreen.kt`；**AR** `remote/RpcRelaySession.kt`。
- 入口：`src/ios/Views/Content/ContentView+ChatContainer.swift:1293`、Android `ui/MainActivity.kt:1232`。iOS `src/ios/Agent/Chat/AIChatViewModel+ConcurrentTools.swift:1055`、IR:751-789 另有本地工具委派，约 90 秒超时，遇审批返回失败，不能与交互控制台混为一谈。

两端已支持同账号设备接管、RPC-only、Agent 对话和历史、快照增量、审批与取消、多终端及复制清空。Android 测试 `src/android/ola-runtime/app/src/test/java/com/olaai/mobile/remote/RpcRelaySessionTest.kt:24-81` 涉及 URL、去重、ANSI 和审批增量；iOS `scripts/run_ios_standalone_tests.sh` 为源码断言，均不足以证明真机恢复闭环。

### 6.1 逐项诊断

| 问题 | 源码定位 | 用户后果与改造 |
|---|---|---|
| 1. 导航层级混杂 | ID:349-412；AD:494-575 | 横滑栏混放 Agent、文件、终端、桌面、历史、项目，小屏入口易被挤出。一级按会话导航，文件/Git/桌面放更多 |
| 2. 缺任务状态总览 | ID:362-391；AD:173-184,332-339,613-627 | 设备→接管→模式→历史才能定位，改为工作台按待处理、运行、失败分组，设备和项目作筛选 |
| 3. 假在线 | IR:172-205,223-228；AR:190-218；ID:452-462；AD:352-367 | 发出 open 或 WS 打开即标连接，重连取票错误反馈不足。区分验证、等待桌面、恢复、只读、可操作 |
| 4. 假发送成功 | IR:503-524,573-589；ID:706-710；AR:540-573,631-643；AD:1107-1108 | 可能先清输入、显示 working 或撤下审批；应有 pending、accepted、结果待确认，失败留草稿 |
| 5. 项目与执行脱节 | ID:393-405；IR:450-454,503-515；AD:560-564,950；AR:514-556 | 选择项目主要刷新文件/Git，不能证明 prompt 与新终端绑定同目录。显示桌面确认的实际工作区，切换项目不暗改运行会话 |
| 6. 纯文本限制 | ID:474-567；IR:103,263-308,467-475,606-611；AD:749-867；AR:456-504 | 去 ANSI、iOS 约 64K 字符、Android 两档尺寸、iOS resize 未接此 UI。表格、进度覆盖与全屏程序难准确表达。结构化会话和终端双视图，P1 再做 VT |
| 7. 快捷键并非缺失 | ID:475-476；AD:820-821 | 已有 Ctrl+C、Tab 和方向键。需键盘上方固定栏，断线/退出禁写，区分控制字符与取消运行 |
| 8. 跟随行为不一致 | ID:474-567,610-695；AD:749-867,884-926 | 终端、Android 消息强制滚底打断回看，iOS 消息缺相同自动跟随。每会话独立锚点和未读计数，批量渲染；卡顿程度待测 |
| 9. 工具记录层次不足 | ID:579-695；AD:989-1019,1090-1108 | 有限行数和笼统执行描述难辨失败、等待、完成；用状态、耗时、范围、可展开详情 |
| 10. 审批局限在会话 | IR:314-354；AR:340-383,566-573 | 缺总览入口和跨端已处理反馈；审批按设备、工作区、会话和运行绑定，确认后再撤下 |
| 11. 空态与失败混用 | ID:452-462,564-568；AD:579-585,805,861-862 | 区分没有设备、离线、未授权、没有会话、终端退出、断线、历史缺口；每种给出下一步 |

### 6.2 目标交互

工作台点击卡片直达详情；标题切换同设备会话，保留各自草稿和阅读位置；待批准卡片直达人工介入面板。P0 先单设备多会话，P1 再聚合多设备，不用并发打开所有视频或全量输出。禁止为没有结构化事件的 CLI 伪造工具执行成功或审批状态。

## 7. 差距、决策与风险

| 维度 | P0 核心闭环 | P1 补齐 | P2 进阶 |
|---|---|---|---|
| 架构协议 | 统一 provider、owner/工作区/动作授权、应用层 ready、请求确认、代次、回放和背压 | 摘要目录、单写租约、原始字节流、历史分页 | 多节点路由、审计与隐私 |
| 功能调度 | 真实外部 ACP、内置会话、本地 PTY、提问、中断、审批 | 项目任务队列、恢复、SSH、跨设备列表 | 约束路由、错过策略与通知 |
| 移动体验 | 原生工作台、工具卡、输入工具栏、可恢复草稿、断连与滚动 | 完整 VT、横屏、历史和跨设备筛选 | 后台介入与审计入口 |

关键决策：保留 `ola-remote-rpc/v1`，以 `agent.*` 特性协商扩展；Mesh 管异步任务与回执，实时 RPC 管交互，服务端只做身份、中继及可关闭的脱敏摘要。网络状态与执行状态分离，断线不表示任务失败。接收 ACK 不等于执行完成；副作用结果未知时先查询，不自动重放。

风险最高的是原始 PTY 写入，其权限接近当前 shell，关键词拦截不能构成安全边界。默认只读，单独授权；高风险结构化操作可要求桌面本地确认。原始输出不持久化到控制面，WSS 不等于端到端加密。切后台不可依赖永久 socket；恢复要重新验证、附着和核对待审批项。新旧混用必须拒绝越权降级。

## 8. 决策门槛

P0 的验证故事：同一桌面同时打开内置 Agent、外部 ACP 和两个 PTY。手机不采屏即可查看共享会话，切换、提问、审批、取消；切网后不串流、不误重发，真实执行工作区与标题一致。桌面撤销后立即禁写，旧 Web 控制台仍可用。

原规划估算：P0 35–55 人日、P1 35–60 人日、P2 20–40 人日；按后端、桌面、双移动及 QA 并行约 3–5、3–6、2–5 周。未核算依赖选型、真机环境和当前工作树差异，不能当作排期承诺。以 [执行手册](remote-agent-implementation.md) 的 T01–T24、测试矩阵和发布门禁为准。
