# Ola 聊天工作台 UI 重构实施计划

- 计划版本：v1.1（补充 NextCoWork 源码级原语、真实报错透传、色系与共享基础件收敛，以及 4 处高价值交互细节）；状态：待确认，未开始实施。
- 基线：Ola `1.1.0`，`main` / `04ab91b`，另有 8 个既存未提交文件。NextCoWork 参考 `2.8.7`，`main` / `42ae6ed`，不是 2.9 或 3.0。
- 执行顺序：**P0 全局骨架、色系与共享基础件 → P1 执行流、报错透传与活动浮层 → P2 导航与浮层降噪 → P3 输入与完整遥测栏**。每阶段独立评审、验证和回滚；确认前只维护本方案，不改业务代码。
- 交付目标：用户进窗看清工作台层级且全站视觉色系一致，读对话时先看到结果、整轮耗时与真实异常，工具与子代理详情按需展开且不跳屏；发送前知道当前环境和模式，完成后看得到完整可信用量。

## 1. 范围与不可变契约

1. 借鉴 NextCoWork 的布局、密度和状态呈现；不移植其 Store、事件协议、工作区 Tab、插件宿主、ACP 或窗口管理架构。
2. 保留 Ola 的 `RunEvent`、现有运行投影、工具路由、审批／停止入口、工作区切换事务、消息持久化、虚拟列表和现有草稿键。不得因 UI 变化改写历史记录、改权限默认值或重放运行。
3. P0–P2 优先限定在工作台及会话表面。独立 SSH/远控窗、宠物、画布、首次启动、设置和账单页不改版；只能做消除本次回归所需的局部适配。P3 允许新增一个只读会话用量查询，不引入新计费规则，不以修改计费存量为前提。
4. 现有 8 个未提交改动不可覆盖、暂存、重置或混入 UI 批次。上次分析的全量 runtime 基线为 1,785 通过、2 失败、10 跳过；两条失败来自 `desktop-runtime-revocation-stream.test.ts` 的 Provider mock 出口与当前工作区代码不匹配。实施前重采基线，新增红项必须修复；已有红项单列，不能宣称全绿。
5. 新文案走 i18n，至少覆盖现有中文和英文；其他语言沿现有 fallback。交互元素提供可见焦点、键盘触发和可读名称。不以颜色或动画作为唯一状态信息。

## 2. 参考实现与 Ola 落点

下列 NextCoWork 路径相对于同级参考仓库；Ola 路径相对于本仓库。行号只标记阅读基线。

| 参考证据 | 可借鉴项 | Ola 落点 |
| --- | --- | --- |
| `../NextCoWork/src/shared/agent/transcript.ts:142`、`../NextCoWork/src/renderer/src/views/chat/Thread.tsx:229`、`../NextCoWork/src/renderer/src/views/chat/thread-content.ts:462` | 历史与流式尾部分开；正文、过程、独立产物分离；整轮 `用时 XmYs v` 总控折叠与长用户消息默认截断（`展开消息全文 v`）。 | `src/renderer/src/components/chat/MessageList.tsx`、`AssistantMessage.tsx`、`UserMessage.tsx`、`execution-outline.ts`。保留虚拟列表和现有消息数据源。 |
| `../NextCoWork/src/renderer/src/components/ui/Surface.tsx`、`../NextCoWork/src/renderer/src/views/chat/row.tsx:21` | 统一无边框文本流原语：`SURFACE_INDENT = pl-[21px]`、`min-h-[26px]`、hover 才显的 `RowChevron`、三段亮度阶梯、错误仅染红动词、兄弟按钮拆分防嵌套 `<button>`、`ThinkingBlock` 仅留 `border-l` 细竖线。 | 新建共享 `ExecutionSurface.tsx`（或同类原语），供 `ThinkingBlock`、`ToolCallCard`、`SubAgentCard`、`ToolCallGroup`、`ExecutionRunSummary` 共用。 |
| `../NextCoWork/src/renderer/src/views/chat/ToolTimeline.tsx:45`、`:194`、`../NextCoWork/src/renderer/src/views/chat/useFoldAnchor.ts`、`ToolIcon.tsx:128` | 混合工具摘要、类别图标去重、失败计数、单条去壳、`initial={false}`，以及自动折叠时 `useFoldAnchor` 逐帧补偿 `scrollTop` 防正文上跳。 | `ExecutionRunSummary.tsx` 与 `ToolCallGroup.tsx` 共用展示模型，补齐整轮折叠头与滚动锚定补偿。 |
| `../NextCoWork/src/renderer/src/views/chat/parts.tsx:470`–`:660`、`../NextCoWork/src/renderer/src/views/chat/TerminalBlock.tsx:79` | SubAgent 角色色仅作用于 13px 图标与角色名；点击行本身原地展开摘要，右侧独立列固定对齐 `状态 + 耗时` 与蓝色 `完整记录` / `转后台` / `停止`。 | `SubAgentCard.tsx` 去掉固定深色、序号和装饰点阵；`ToolCallCard.tsx` 复用紧凑头和现有终端详情；同步修复 `run-scheduler.ts` 与 `ts-runtime-projection.ts` 吞错。 |
| `../NextCoWork/src/renderer/src/views/chat/ActivityCapsule.tsx:98`、`../NextCoWork/src/renderer/src/views/chat/StatusLine.tsx:129` | 右上角悬浮胶囊 + `任务 / Agent / Bash` 三标签 `SegmentedControl` 浮层（自动 `pickTab`、`100%` 进度头、按需轮询）；底部 `StatusLine` 复用轮换计时不另起 1s 定时器。 | 升级 Ola 已有 `ActivityCapsule.tsx` 并修正会话归属；在 `MessageList.tsx` 活动尾部集中运行反馈。 |
| `../NextCoWork/src/renderer/src/shell/AppShell.tsx:450`、`../NextCoWork/src/renderer/src/shell/Sidebar.tsx:779`、`../NextCoWork/src/shared/domain/theme.ts:252` | 窗口外底、独立画布、分区卡与单色中性选中态；移除页面角落抢戏的彩色悬浮球。 | `main.css`、`theme-presets.ts`、`Layout.tsx`、`TitleBar.tsx`、`WorkspaceSidebar.tsx`、`SessionTabStrip.tsx`、`AcpSessionsDialog.tsx:223`。 |
| `../NextCoWork/src/renderer/src/views/chat/Composer.tsx:899`、`:1279`、`../NextCoWork/src/renderer/src/views/chat/ChatView.tsx:1140` | 单层输入壳 + 炭黑主发送钮；底部 7 项遥测（总输入 / 缓存读 / 缓存写 / 命中率% / 总输出 / tok/s / 费用）与窄列降级。 | `InputArea.tsx`、`SessionConversationPane.tsx`，按会话查询用量，不在输入渲染期间扫消息。 |

## 3. P0：全局骨架与色系

### P0.1 桌面语义 Token

- [ ] 在 `src/renderer/src/assets/main.css` 声明 `--workbench-ground`、`--workbench-canvas`、`--workbench-sidebar`、`--workbench-chrome`、`--workbench-section`、`--workbench-divider`、`--workbench-stroke`、`--workbench-hover`、`--workbench-selected`、`--workbench-fg`、`--workbench-fg-muted`、`--workbench-focus`。使用 `data-workbench-shell` 作用域；独立会话可复用同一角色但不强制加侧栏或窗周留白。
- [ ] 核查 `src/renderer/src/lib/theme-presets.ts` 的首屏、Connected 和自定义预设变量解析。默认 Connected 使用下表；其他预设映射到已解析的 `--background`、`--card`、`--sidebar`、`--muted`、`--border`、`--foreground`、`--muted-foreground`、`--ring`，不能给所有用户写死灰白。恢复默认、切浅深和应用自定义背景均需验证；自定义背景只影响外底，内容面保持可读。
- [ ] `src/renderer/src/assets/ola-design-tokens.css` 和 `src/renderer/src/lib/ola-design-tokens.ts` 是生成物，只核查来源和差异。以 `npm run design:check -- --only=Ola/` 记录现有漂移；这份桌面方案不手改生成物、不触发其他仓库同步。如需修复已有漂移，单独评审原始 `packages/ola-design/tokens.json` 和生成范围。

| 默认桌面角色 | 浅色起始值 | 深色起始值 |
| --- | --- | --- |
| 外底 `ground` | `#ECECF0` | `#171820` |
| 主面 `canvas` | `#FFFFFF` | `#20212C` |
| 侧栏 / 分区 `sidebar` / `section` | `#F5F5F7` / `#EFEFF3` | `#1B1C26` / `#242633` |
| 顶栏 `chrome` | `#F5F5F7` | `#252734` |
| 装饰分隔 / 控件边界 `divider` / `stroke` | `#ECECF0` / `#D6D7DF` | `#303241` / `#424557` |
| 悬停 / 选中 `hover` / `selected` | `#EBECF0` / `#E6E8EE` | `#2B2E40` / `#34374A` |
| 主文 / 辅文 `fg` / `fg-muted` | `#202136` / `#656A80` | `#F1F2F8` / `#B1B5C9` |
| 功能状态 | 品牌色沿用 `--primary` / `--ring`；错误、警告、成功按现有语义配色，不给工具类别配置彩虹色。 | 同左，按所在底色单独验对比。 |

规格：外边距／中缝 `8px`；主壳 `16px`，分区 `14px`，普通行 `8px`，输入壳 `20px`；正文 `14px/1.6`，执行行 `13px`，辅助读数 `11.5–12px`。字号随现有缩放；正文与有效辅助文案目标对比度至少 `4.5:1`。`stroke` 的默认值只用于视觉分隔；依赖边界辨识的控件另验证焦点或边界对比，不拿装饰色当功能边框。

### P0.2 接入真实布局

- [ ] `src/renderer/src/components/layout/Layout.tsx`：主窗口按 `ground > sidebar slot + main canvas` 组装。侧栏 slot 关闭时宽和外侧间距一起归零；保留原宽度持久化、拖拽和动效开关。`min-h-0 min-w-0` 从壳传到 Pane，外层不新增滚动；把 resize hit area 放在不会被圆角裁切的层。
- [ ] `SessionConversationPane.tsx`、`DetachedSessionPage.tsx`、`SessionTabStrip.tsx`：明确画布由壳提供，移除会话层重复覆盖的 `bg-background` 或改为画布角色。会话内 Markdown、终端、媒体仍可以有自身表面。分离窗口沿原有挂载和可见性上报流程。
- [ ] `TitleBar.tsx`、`WorkspaceSidebar.tsx`：本批仅接表面、圆角和边界，标题栏/会话标签高度先保留 40/36px。原生按钮位置、区域拖动和窗口 `frame` 保持原样。`BrowserPanel.tsx` 的 `WebContentsView` 不受 CSS 圆角裁剪保护，验 DOM 调整后原生 view 是否重新定位、是否遮挡弹层；不引入新的浏览器宿主。

### P0.3 品牌强调色收敛与全站共享基础件降噪

- [ ] 消除当前界面中紫蓝 Logo、青绿标签/按钮/悬浮球、荧光绿工具圆圈、橙色权限胶囊并存的色系冲突：默认工作台主交互强调色收敛为低饱和统一语义色；输入框主发送/停止按钮改为中性深炭黑（浅色）/高对比浅灰（深色）圆形或紧凑图标钮，避免高饱和绿钮在中性画布上抢戏。
- [ ] 在不改动设置、扩展、任务、弹窗等非聊天页业务布局的前提下，对全站共用的 `Dialog`、`Card`、`Tabs`、`Input`、`Button` 基础件做轻量语义收敛（柔化 1px 边框透明度、去掉冗余多层阴影、统一圆角与 hover 中性底色），让非聊天页面同步获得清爽观感，避免“只有聊天页变好、点开设置和弹窗依然厚重”。
- [ ] 门槛：至少拿到主窗浅／深、侧栏开／关、分屏、分离窗及 1–2 个设置/弹窗页截图；验证侧栏 resize、右栏、终端 Dock、浏览器及弹层。P0 完成后，工作台空态也能辨别底／侧栏／画布，全站色系统一且无非预期变色或错位。

## 4. P1：执行流、子代理、报错和运行反馈

### P1.1 扩展现有展示模型，不改持久化模型

- [ ] 在 `src/renderer/src/components/chat/tool-presentation-registry.ts` 或其现有 presenter 扩展展示形态；不把 UI 形态写回工具定义。`Read → read`，`Grep/Glob/LS → search`，`Bash/Shell/PowerShell → command`，`Edit/Write/Delete → change`，`Task/编排工具 → orchestration`；内置映射之外走已注册类别，无法识别用 `other`，不展示原始调用名作为摘要。
- [ ] `execution-outline.ts` 复用现有 `visibleItems` / `forcedItems`。新增纯展示 helper，供 `ExecutionRunSummary.tsx` 和 `ToolCallGroup.tsx` 调同一个格式化逻辑；按 `toolUseId` 去重，使用现有首项稳定 ID，不用数组下标。保持正文、思考、审批／交互和独立产物分段；调度可在外层参与归总，但独立详情不被吞并。

```ts
// 提议的 UI 数据结构，不写入历史或跨进程契约
interface ExecutionSummaryView {
  groups: { kind: ExecutionKind; count: number; unit: 'calls' | 'files' }[]
  failedCount: number
  activeCount: number
  pendingApprovalCount: number
  durationMs?: number // 与现有 outline 的区间耗时一致，不标「累计」
}
```

- [ ] 计数规则：相同 ID 的 live 和 history 只算一次；工具运行中、成功、失败均可参与行为计数，失败另列；取消和待审批不进失败计数。只有全部成功 Read 都有可靠路径时显示不同文件数；局部失败或目标不明用「N 次读取」。路径只用输入的既有规范值，未证实同一文件不要按 basename 合并。`Task` 调用与同一子代理详情只算一次；内部任务维护工具按现有策略不计普通成功项。
- [ ] 固定展示顺序 `command → search → read → change → orchestration → 其他`；去重图标最多显示前四种，其余不丢语义（摘要全文可在展开后查看）。失败数和审批标记固定靠右，窄空间优先截断文案而非操作。运行态用进行中文案或当前项，不把未完成项显示成已完成。例：`执行了 2 条命令 · 检索了 2 次 · 读取了 4 个文件 · 调度了 1 项`，独立标记 `1 项失败`。

### P1.2 统一无边框原语、行结构、防跳屏与错误透传

- [ ] **新建共享无边框执行流原语**（如 `ExecutionSurface.tsx`，对标 `NextCoWork/src/renderer/src/components/ui/Surface.tsx` 与 `row.tsx`）：把 `ThinkingBlock`、`ToolCallCard`、`SubAgentCard`、`ToolCallGroup`、`ExecutionRunSummary` 收口到同一套视觉语法——行高 `min-h-[26px]`、统一左缩进 `pl-[21px]`（13px 图标 + 8px 间距）、默认透明无边框无阴影；`RowChevron` 默认 `opacity-0`，仅 `group-hover/row:opacity-60` 或展开态常驻旋转 `90°`；文案遵循三段亮度阶梯（动作动词 `fg-muted` → 目标主文 `fg` → 目录/附加信息 `fg-faint`）；工具失败时**仅染红动作动词**而不染红文件名；Diff 增删统计使用 Unicode 减号 `−`（U+2212）并省略 0 值侧；文件目标可点击打开时，将行拆为「展开按钮 + 独立打开文件按钮 + 尾部展开热区（`tabIndex=-1`）+ 右侧操作兄弟按钮」，彻底避免非法嵌套 `<button>`。`ThinkingBlock` 展开态唯一保留 `border-l border-stroke pl-3` 细竖线区分思考与回答正文。

| 文件 | 具体变更 |
| --- | --- |
| `ExecutionRunSummary.tsx`、`ToolCallGroup.tsx` | 复用无边框原语：图标条、文本、右侧状态／失败数／时间、hover 箭头。去掉 `工具名 > xN` 和带色圆形外描边；单条项（`items.length === 1` 且未强制折叠）直接拆掉外层 group 包装不套壳；保留 `aria-expanded` 与稳定 `aria-controls`。 |
| `AssistantMessage.tsx`、`useFoldAnchor.ts` | 新增整轮过程总控折叠头（如模型标识下方的 `用时 41m52s v`），支持一键收起/展开整轮执行链；保留密度设置与用户手动覆盖优先。无手动覆盖且普通项全部成功时可延迟 `400ms` 自动收起；历史首次挂载（`initial={false}`）直接落在默认态不回放。引入对标 NextCoWork `useFoldAnchor.ts` 的**滚动锚定补偿**：自动收起前记录锚点 bottom，收起动画期间逐帧补偿 `scroller.scrollTop` 使下方流式正文保持静止（用户主动滚动或锚点在视口下方时立即中止补偿）。外层收起时沿用 `forcedItems` 兜底不重复渲染；取消收起定时器条件：组 ID 变化、出现运行／失败／审批、卸载或用户切换。 |
| `SubAgentCard.tsx`、`ToolCallCard.tsx` | 共享紧凑行布局 `minmax(0,1fr) auto`，最小高 `26–28px`，分栏间距 `8px`。SubAgent 的角色识别色（如 `code-analyst` 蓝、`code-reviewer` 橙）**仅作用于 13px 图标和角色名文本**，严禁给整行画彩色背景或边框；角色名与模型名之间的 `·` 作为独立节点仅在两者均存在时渲染。点击行本身在原地展开摘要与最近活动；右侧固定独立操作列对齐 `状态 + 耗时（tabular-nums）`、蓝色文字链接 `完整记录`（打开独立详情视图）、以及运行态的 `转后台` / `停止` 兄弟按钮（绝不嵌套）。取消调用通过已有授权入口传当前行所属 run/工具；拿不到可靠父 run 则不显示停止，不借用其他分屏的 `currentLoopId`。 |
| `ToolCallCard.tsx` | 终端实际内容留在详情：复用 stdout/stderr、命令复制、终端定位、停止及输出上限。当前前台命令或用户已打开的终端展示保持可用；不要在调用结束的同一帧抢走焦点或滚动位置。详情可以有一层细边界，组与行不能再套两层边框。 |
| `AgentErrorCard.tsx`、`run-scheduler.ts`、`ts-runtime-projection.ts` | **同步修吞错链路**：当前 `src/runtime/scheduler/run-scheduler.ts` 仅把错误码（或 `'EXECUTION_FAILED'`）写入 `run.status.reason`，且 `src/renderer/src/lib/ipc/ts-runtime-projection.ts:182` 硬编码 `'TS runtime execution failed.'`。本批同步把脱敏后的真实上游原因/状态码透传到投影层，避免换皮后用户依然只看到泛化报错。`AgentErrorCard` 默认呈现「紧凑单行/双行提示：图标＋真实简短原因＋最合适动作（重试/打开设置）」，完整原始响应、堆栈与一键复制收入可展开诊断区；用户主动取消不画红色失败。 |
| `UserMessage.tsx` | 用户气泡改用中性 tint、`14px` 圆角，去装饰边和重阴影；引用、编辑重发、附件预览不变。**长用户消息自动折叠**：当内容超过视觉阈值（如 `> 6` 行或 `> 220px`）时默认底部渐隐截断，并居中提供轻量胶囊 `展开消息全文 v` / `收起`，防止长 prompt 霸占整屏；视口左侧可按需叠加极细轮次导航刻度，方便长对话快速定位。 |

### P1.3 活动态、三标签悬浮胶囊与审批

- [ ] `ActivityCapsule.tsx`：定位于聊天区右上角悬浮胶囊（`absolute top-3 right-4 z-20`），紧凑展示 `ProgressRing` + `done/total` + 运行中 Agent/终端数。点击展开 `w-[min(400px,calc(100vw-48px))]` 浮层，内置 `任务 | Agent | Bash` 三标签 `SegmentedControl`：自动按当前活跃项选中默认 Tab（`pickTab`），任务页顶部右侧展示百分比进度（如 `100%`）与勾选清单，Agent 页展示近期子代理并支持直达完整记录，Bash 页仅在浮层展开时按需拉取尾部输出。作用域严格绑定当前 `workspaceId/sessionId`（仅在 Team 明确属于当前会话时使用其任务，项目级终端不充作会话运行数）；无数据不渲染，`done/total` 只取 `completed` 待办。
- [ ] `MessageList.tsx`、`SessionConversationPane.tsx`：在当前尾部复用运行投影和重试状态，优先级 `待用户处理 > 重试 > 执行 > 生成/思考 > 准备 > 静止`。参考 NextCoWork `StatusLine.tsx` 的 `useStepElapsed` 思路，避免为耗时显示另起高频 1s 定时器；执行/生成阶段连续至少 `20s` 且无有效进展，才显示「还在跑…」；进展按已有事件或工具状态更新时间，不按计时器本身。只在当前可见活动会话刷新耗时；`prefers-reduced-motion`、Ola reduced/off 关闭 shimmer/位移动画。`aria-live` 只播状态变更，不播逐秒计时。保留虚拟列表的锚定和主动上滚规则。
- [ ] `src/renderer/src/lib/ipc/ts-runtime-bridge.ts`、`tests/runtime/ts-runtime-push-consumption.test.ts`：先写生产形状的回归。订阅建立后收到 `interaction.requested` → 合并触发一次 snapshot reconcile → 按 `interactionId` 去重投影 → 回应后继续。仍保留现有快照／轮询 fallback；不造平行运行事件。独立护栏：`InteractionPanel` 留在可见 Pane，`Layout.tsx` 的全局后备审批仍可达，失败不隐藏，拒绝一次不自动重提。
- [ ] 验收：测试单工具、跨类别、历史/实时重合、重复文件、并行 Task、无时间、失败（含真实上游错误透传验证）/取消/审批、长用户消息折叠、整轮 `用时 XmYs v` 折叠、自动收起无滚动跳动、右上角三标签浮层切换、重连重放、产物及窄列。打开历史无抖动；在第 2 组被用户展开后流式追加第 3 组，展开不漂移；关闭失败组后仍可看到失败数和应处理的审批。

## 5. P2：顶栏、侧栏、会话标签与浮层降噪

- [ ] `TitleBar.tsx`：用现有动作盘点表按「主入口／更多／在特定上下文禁用」归位。顶栏保留侧栏切换、窗口标题或会话标识、可用的高频面板开关和系统窗控。打开目录、重命名、导出／复制会话、清空／删除留 `SessionConversationPane.tsx` 的现有 `…`；移除外围毛玻璃框，不把清空／删除变为无确认快速动作。若当前单窗标题已由顶栏或活跃 Tab 表达，去 Pane 重复标题的占位，仍保留菜单的锚点；分屏各有一条轻标题。
- [ ] `WorkspaceSidebar.tsx`：允许一级导航和项目列表用分区底；会话行高 `32px`，普通态透明，选中用中性底加主文字，不同时加高亮边、阴影和彩色图标。待审批／待回复优先于运行，运行优先于计数或时间；置顶语义仍可见，次要操作放既有 hover/focus 或菜单。保留虚拟/折叠行为、项目切换事务和 resize 键路。
- [ ] `SessionTabStrip.tsx`：会话条读 `canvas` 或 `chrome`，Tab 用中性选中底、清晰焦点；保留关闭、拖放排序、拖入分屏和持久顺序。切换后仅在选中项不可见时使其滚入（`inline: 'nearest'`、reduced/off 不平滑）；横向手动滚动时不反复抢回。Alt+方向重排在首尾也消费该组合，不向普通导航冒泡；名称截断保留可访问全文。
- [ ] **聊天区冗余浮层清理**：移除 `src/renderer/src/components/chat/AcpSessionsDialog.tsx:223` 位于输入框右下角的固定绿色机器人悬浮球（`fixed bottom-5 right-5 z-40 size-11 rounded-full shadow-lg`），将其入口收编到顶栏或侧栏扩展入口，避免常驻遮挡与视觉割裂；同时把输入框上方的 `↓ 滚动到底部` 大胶囊收轻为仅图标的轻量圆钮，仅在用户上滚远离底部时显现。
- [ ] 验收：单会话/分屏/分离窗的标题不重复且可定位操作；右下角不再出现常驻绿色悬浮球且 ACP 会话入口仍可达；15+ 标签测试滚动、焦点、左右键、Alt 重排边界、关闭回退、拖入分屏。macOS 验侧栏两态下交通灯让位；Windows/Linux 验拖窗、缩放及窗控不被标签拦截。原生改造不是这一批的前置条件。

## 6. P3：输入框与会话元数据

### P3.1 布局与交互落点

- [ ] `src/renderer/src/components/chat/InputArea.tsx`、`src/renderer/src/assets/main.css`：保留原 `onSend`、`onStop`、草稿、上传、建议、IME、上下文压缩和模型选择。只给会话 variant 使用 `20px` 单层输入壳，去高强度双重阴影；保留 `focus-within` 轮廓；上下文占用进度指示仅在压力达到阈值（如 `ratio >= 0.5`）或鼠标悬停时显式高亮，平时保持静默。在主页/项目输入共用组件但没有会话时，不发送用量查询，不渲染空状态条。
- [ ] `SessionConversationPane.tsx` 组装底栏 prop，小型独立视图只消费格式化后的 selector：读环境来自当前 Pane 的工作目录和 SSH 连接；在同一工作区按连接 ID 找别名，不渲染原始 ID、凭据或主机细节。无可靠环境或未绑定，显示「未绑定」或现有语义，不能猜本机。目录仅在 tooltip；环境是只读提示，不新开切换入口。模式取当前会话 `chat/clarify/execute` 及 Plan/Goal 指示；不把模式标签声称为每次调度的实际路由，也不复制另一套模式 Store。
- [ ] 框内：权限、附件/技能、上下文环、模型、炭黑主发送／停止钮。框下：与输入框对齐的一行，高 `24px`，左环境／模式，右**完整 7 项紧凑遥测**（`font-mono tabular-nums`，逐项带语义图标与 hover 说明）：`→ 总输入`、`⛁ 缓存读`、`⛀ 缓存写`、`% 缓存命中率`（`cacheRead / (input + cacheRead)`，分母为 0 显示 `—`）、`↦ 总输出`、`⏱ 速度 tok/s`、`$ 费用`。保留消息区的详细请求数据，不在底栏塞 TTFT。用 Pane 容器宽度而不是窗口宽度：`≥680px` 且文本能放下显示完整 7 项，`<680px` 用量收为可聚焦「用量」按钮（点击/悬停弹层看全量 7 项），超窄仅允许环境名称截断。区域保持单行不改变输入区高度。型号、权限和连接切换仍走各自既有入口。

### P3.2 单一数据来源、会话隔离和显示语义

- [ ] 先落新状态行和「最近有记录的请求」读数；所取单轮数据明确标记，不能冒充会话累计。会话总量交付依赖下一步只读查询。暂不拼接逐 token 流或重新计费；保守地只显示已记账数据。
- [ ] 复用当前 usage 持久化路径：`src/renderer/src/lib/usage-analytics.ts` → `src/main/ipc/db-handlers.ts` → `src/main/db/usage-events-dao.ts` → `src/runtime/storage/business-repository.ts` 及现有 worker。现有列表查询没有 `sessionId` 筛选，**不可在 Renderer 拉取全量后过滤**。新增同一契约体系的只读 `sessionUsageSummary` 查询：必填 `workspaceId` 与 `sessionId`；IPC 根据可信窗口与所属会话复核 scope，拒绝跨空间或找不到的会话。SQL 以绑定参数双过滤，聚合返回固定少量字段，不送请求 body、原始用量、凭证或诊断。先用现有索引和 `EXPLAIN QUERY PLAN`；仅在确认热点且独立评审后才做索引迁移，首版不改表。

```ts
interface SessionUsageSummary {
  requestCount: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  cacheHitRate: number | null // cacheRead / (input + cacheRead)，分母为 0 时为 null
  latestTps: number | null
  knownCostUsd: number | null
  unpricedRequests: number
}
```

- [ ] 单一计数来源是已落库 usage event，而不是消息概要加 usage event。按现有事件 ID 唯一性计数，不用 `messageId` 丢掉多次模型请求；最新速度按已完成并有可信 `tps` 的单次上游请求选择，时间相同用稳定 ID 排序。无可信时长显示 `—`，**不使用整轮墙钟或估算 TPS**。输入／缓存使用已有规范化字段及现有计费定义，避免把缓存重复加到总输入。费用复用 `usage-billing-service.ts`，已知与未计价分开；有未知时显示「已知 $X · 部分未计价」或「未计价」，不能显示成完整总额。保留期已清理老数据时标注「已记录用量」，不承诺覆盖全量历史。
- [ ] 读取时机：会话进入／切换、窗口恢复，以及会话用量写入成功后合并刷新。写入通知必须发生在 `recordUsageEvent()` 持久化完成后，不能只依赖流结束；可用现有窗口同步链通知同 workspace/session 的其他窗口。状态键用 `(workspaceId, sessionId)`，请求版本号拒绝切换后的过期响应；同一键并发刷新合并，未激活 Pane 不高频查询。不把 usage 结果塞进每次 token 更新的全局 Store。
- [ ] 验收：本机/SSH/未绑定，长连接名、中英文、窄分屏；IME 不误发、附件上传进行中切会话草稿不丢、停止和排队仍生效。数据用例覆盖多请求同消息、跨 workspace 拒绝、事件落库延迟、快速切会话连续查询、零记录、部分未计价、无 TPS；不允许把 B 会话的异步结果画到 A。

## 7. 验证命令与手工证据

所有命令在 Ola 根目录执行，使用与 CI 对齐的 Node 24。命令是**实施后的验收要求**，不是编写本方案时已经执行的结果。

| 批次 | 自动化验收 |
| --- | --- |
| 每批 | `git diff --check`；`npm run typecheck`；`npm run lint`；涉及运行或存储契约再加 `npm run typecheck:runtime`。仅改桌面 token 的阶段也要记录 `design:check` 已知基线差异，不临时改生成物压绿。 |
| P0 | `npm run verify:product-experience`、`npm run verify:motion-levels`、`npm run design:check -- --only=Ola/`。以真实截图验壳层，不用静态检查代替。 |
| P1 | `npm run verify:execution-outline`、`npm run verify:message-list-viewport`、`npm run verify:user-facing-errors`、`npm run test:runtime -- tests/runtime/ts-runtime-push-consumption.test.ts`。定位执行摘要还需测展开、焦点、整体回到底部行为。 |
| P2 | `npm run verify:workbench-registry`、`npm run test:runtime -- tests/runtime/workbench-session-tabs.test.ts`。壳与内标签的 DOM/手工用例不能用另一条 `WorkspaceTabStrip` 的测试代替。 |
| P3 | `npm run verify:chat-experience`、`npm run verify:input-drafts`、`npm run test:runtime -- tests/runtime/usage-billing-service.test.ts tests/runtime/usage-business-repository.test.ts`。新增用量权限、聚合和切换竞态测试随本批加入。 |
| 最终 | `npm run test:runtime`；`npm run build` **之后** `npm run verify:electron-startup`，再按 `npm run verify:ci-electron` 的本地依赖条件验证；如有跳过，单列，不作为安装态已经通过。 |

手验使用同一份脱敏、可重放会话：两条命令（含一条失败）、两次检索、四个成功文件读取、一个子代理及完整记录、一次待审批、一次取消重试、Markdown 和图片、SSH 环境和至少两条带用量的上游请求。视口按 Pane 内容宽度覆盖 `≥760px`、`640px` 附近和 `320–400px`；截图记录提交、平台、主题、缩放、布局、场景与结果。首屏、滚动、流式收起用短录屏辅助对照。每阶段至少验主窗、同窗分屏、分离会话；涉及窗控和裁切再验 macOS、Windows、Linux，缺平台则明确列为未验。

## 8. 交付、暂停与回滚

| 批次 | 可评审交付物 | 放行标准 | 回滚边界 |
| --- | --- | --- | --- |
| P0 | 工作台限定 Token、壳层结构、浅深对照 | 工作台分面明确；窗控、拖窗、resize、Dock 和弹层行为不变 | 还原工作台角色映射与壳层 DOM；不动生成物或用户主题存储 |
| P1 | 展示模型、摘要与轻量行、运行/审批回归 | 结果和失败可定位；审批可达；历史兼容；无滚动抖动 | 可分别回滚表现层与交互契约修复，后者保留独立测试；无历史回写 |
| P2 | 导航降噪、标签溢出与键盘交互 | 主窗和分屏无重复入口；所有低频动作还可达 | 还原组件样式与布局，不改会话或工作区持久化字段 |
| P3 | 输入壳、会话状态行、可验证的用量数据链 | 发送路径不变；数据 scope、口径、未知态、窄窗降级正确 | 先摘除状态行及调用；无数据迁移。移除闲置只读查询可独立处理 |

遇到跨会话状态串用、审批不可达、停止作用到其他 run、草稿/附件丢失、浏览器盖住对话框、窗控不可操作或新测试失败，暂停下一批。每批记录基线、执行命令、结果、平台未验项和保留的已知问题；没有这些证据不能标为完成。**实施第一步：只做 P0 的工作台作用域 Token 和主壳，拿同会话对照确认后，再开启 P1。**
