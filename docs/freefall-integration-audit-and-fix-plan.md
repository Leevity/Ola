# Ola × Freefall 桌面自动化集成全面审查、修复与真机验证方案

> 目标仓库：`/Volumes/WorkDisk/vibecoding/Ola`  
> 适用平台：macOS Apple Silicon (`darwin-arm64`, macOS 14+)  
> 目标：一次性消灭 Swift 原生 `ola-desktop-helper` 与 TypeScript `DesktopEngineService` 之间所有协议、状态机、UI 叠加层及命令语法缺陷，完成**原生重编 + 单元测试 + 真机二进制端到端验证**，再交由用户执行 9 步手工验收。

---

## 0. 已完成基线（勿回退，需回归验证）

此前已在 TS 侧完成以下修复，执行 Agent 需先确认未被破坏：
1. `src/main/desktop-engine/ws-bridge.ts` & `src/shared/freefall-protocol.ts`：
   - `sendEnvelope()` 补齐必填 `id: evt_<hex>` 与默认 `data: {}`（修复 Swift `Envelope.decode()` 握手失败）。
   - `sendAxQuery()` 补发 `query_id`，`handleControlMessage()` 新增 `ax.result` 消费并归一化 Swift `AXElementInfo`（`n` / 扁平 `x,y,w,h` / 字符串 `id`）。
   - `sendInkDraw()` 改为按图形逐条发送 Swift `InkDraw`（`{ shape, params, color?, ttl_ms? }`）。
   - `sendCommand()` / `sendReleaseAll()` 同时发送 Swift `cmds` + `frame_seq` + `{ table, n }` 与兼容字段 `commands`。
   - `client.state.frames_held` 兼容 Swift `String?` 及 nil 省略清空。
2. `src/main/desktop-engine/engine.ts`：`observe()` 与 `drawGuide()` 增加首帧与 `ax.elements` 事件等待。
3. `src/main/runtime/desktop-runtime.ts`：修复 `READ_ONLY_HOOKS_UNAVAILABLE` / `ACP_HOOKS_UNAVAILABLE` 误拦截。

---

## 1. 待修复缺陷清单（按优先级）

### P0-1：移除鼠标旁跟随的「水滴形箭头」，并修复 `ink.draw` 4 处缺陷
- **涉及文件**：
  - `packages/desktop-native/macos/Sources/ola-desktop-helper/main.swift`
  - `packages/desktop-native/macos/Sources/ola-desktop-helper/Connect.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/UI/Overlay.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/UI/BuddyModel.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
  - `src/main/desktop-engine/helper-launcher.ts`
  - `src/main/desktop-engine/engine.ts`
- **根因**：
  1. `OverlayRootView` 中 `BuddyView`（Freefall 原生水滴形光标指示器 "the Drop"）在 `--overlay` 启动后默认 `model.visible = true`，常驻跟随用户物理鼠标并附带 `trail`、`ripple`、`PillContent`。
  2. `ClientSession.swift:ink(_ i: InkDraw)` 存在 4 处缺陷：
     - 未处理 `shape == "clear"`，会落入默认分支画出 40×40 虚线框；
     - `shape == "arrow"` 未读取 `params["x2"]`/`params["y2"]`，`end` 为 `nil`，导致 `InkLayer` 跳过不绘制；
     - 忽略 `i.color`（写死为 `Theme.Palette.canopy`）；
     - `shape == "circle"` 将 `(x, y)` 当左上角而非圆心。
- **修复要求**：
  1. 在 `ola-desktop-helper` 增加 `--ink-only` 标志（`main.swift` 加入 `flagNames`），在 `OverlayController` / `BuddyModel` 增加 `showBuddy: Bool`（默认 `--ink-only` 时为 `false`），隐藏 `BuddyView`、`trail`、`ripple`、`SpeechBubble`、`PillContent`，仅保留 `InkLayer` 与 `DrawOverlayController`；`Connect.swift` 中 `--ink-only` 设 `cfg.flyToTargets = false`。
  2. `helper-launcher.ts` 增加 `inkOnly?: boolean`（映射为 `--ink-only`），`engine.ts:ensureStarted()` 默认传 `inkOnly: true, overlay: false`。
  3. 修复 `ClientSession.swift:ink(_:)`:
     - `i.shape == "clear"`：直接调用 `o.model.clearInk()` 与 `o.drawing.store.clear(byUser: false)` 并 `return`。
     - `i.shape == "arrow"`：读取 `x2`/`y2` 并通过 `m.toGlobal(x2, y2)` 传入 `end: CGPoint`。
     - `i.shape == "circle"`：读取 `r`（默认 24），将 `rect` 映射为以 `(x, y)` 为圆心的外接矩形 `(x - r, y - r, 2 * r, 2 * r)`。
     - 解析 `i.color`（支持 `#RRGGBB` / `#RRGGBBAA` 及常见命名色），解析失败时回退 `Theme.Palette.canopy`。

---

### P0-2：全屏模式下 Background `#N` 元素操作必报 `stale_target`
- **涉及文件**：
  - `packages/desktop-native/macos/Sources/FreefallCore/Protocol.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
  - `src/main/desktop-engine/ws-bridge.ts`
- **根因**：
  - `ClientSession.swift:refreshElements()` 开头有 `guard config.targetApp != nil, !stopped else { return }`，全屏模式（`captureMode: 'screen'` 且 `targetApp == nil`）下从未向 `tables`（`ElementTableStore`）写入元素表。
  - `answerAX()` 返回的 `ax.result` 未注册进 `tables`，导致随后任何 `press #N` / `type #N` / `focus #N` 在 `runElement()` 中 `tables.lookup(table: ref.table, n: ref.n)` 必失败并返回 `stale_target`。
- **修复要求**：
  1. `Protocol.swift` 的 `AXResult` 新增可选字段 `public var table: String? = nil`。
  2. `ClientSession.swift:answerAX()` 中，在获取到 `app` 与 `mapping` 时调用 `ElementReader.table(of: app, mapping: mapping)`，通过 `let tableId = self.tables.add(entries)` 注册元素表，并在返回的 `AXResult` 中填入 `table: tableId`（以及 `entries.map(\.info)` 作为 `elements`，保证 `n` 编号与 `tables` 严格 1-to-1 对应）；若 `mapping == nil`，回退原有 `AXSearch.elements` 逻辑。
  3. `ws-bridge.ts` 的 `case 'ax.result'` 同步保存 `if (typeof raw.table === 'string') this.latestAxTable = raw.table`，确保后续 `sendCommand()` 自动附带 `element: { table, n }`。

---

### P0-3：`desktop_act` 的 `scroll` 命令语法少一个参数
- **涉及文件**：`src/main/desktop-engine/engine.ts`
- **根因**：`stepToWireLine()` 生成 `scroll ${step.x} ${step.y} ${step.deltaY}`（3 参数），但 `FreefallCore/Commands.swift` 严格要求 4 参数 `scroll X Y DX DY`，导致所有 `scroll` 报错 `bad_command: scroll needs X Y DX DY`。
- **修复要求**：修改为 `scroll ${step.x} ${step.y} ${step.deltaX ?? 0} ${step.deltaY}`。

---

### P0-4：双击 Esc 物理急停后 helper 永久卡死（`stopped = true` 无法恢复）
- **涉及文件**：
  - `packages/desktop-native/macos/Sources/FreefallCore/Protocol.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
  - `src/main/desktop-engine/engine.ts`
  - `src/main/desktop-engine/ws-bridge.ts`
- **根因**：双击 Esc 触发 `userInput(.killAll)` 后 `stopped = true`，`backend(for:)` 永久返回 `nil`（`mode_unavailable`），`remote.input` 也直接丢弃。Ola 不会发送 `sendText`/`insertAnswer`/`startLive`，导致 `resumeInput()` 永远不会被调用。
- **修复要求（双保险）**：
  1. Swift 侧：`EventType` 新增 `sessionResume = "session.resume"`，`ClientSession.handle(_:)` 收到后调用 `resumeInput()`。
  2. TS 侧：`engine.ts` 收到 `input.nack`（`scope === 'escape'`）完成审计记录与 `release_all` 后，延迟极短时间（如 150ms 让 `release_all` 发出）主动调用 `void this.sleep()`，使下一次 `act()` / 远控会话重新拉起干净的 helper；同时在新一次 `act()` 前若复用已有连接，发送 `session.resume`。

---

### P0-5：`release all` 缺少 `mode` 被 Swift 拒绝（导致急停/远控强断未释放键鼠）
- **涉及文件**：
  - `src/main/desktop-engine/ws-bridge.ts`
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
- **根因**：`ClientSession.swift:backend(for:)` 检查 `command.mode == config.mode.rawValue`，而 `ws-bridge.ts:sendReleaseAll()` 未传 `mode`，导致 `nil == config.mode.rawValue` 失败并报 `mode_unavailable`。
- **修复要求**：
  1. `ws-bridge.ts:sendReleaseAll()` 显式传入 `mode: this.clientState.mode ?? 'background'`。
  2. `ClientSession.swift:backend(for:)` 中：对 `release all` 无条件放行（即使 `stopped == true` 或 `mode` 省略），且其他命令在 `command.mode == nil` 时默认回退 `config.mode.rawValue`。

---

### P1-1：`updateConfig()` 切换模式/捕获范围时的异步重启竞态
- **涉及文件**：`src/main/desktop-engine/engine.ts`
- **根因**：`updateConfig()` 在 `modeChanged` 时执行未 await 的 `void this.sleep()`，紧接着的 `observe()` / `act()` 可能与旧进程关闭产生竞态。
- **修复要求**：增加 `private pendingSleep: Promise<void> | null = null`，`sleep()` 挂载该 Promise，`ensureStarted()` 入口先 `if (this.pendingSleep) await this.pendingSleep`。

---

### P1-2：`runDryRunSelfCheck()` 固定 250ms 等待导致冷启动偶发误报
- **涉及文件**：`src/main/desktop-engine/engine.ts`
- **根因**：硬等 `setTimeout(250)`，首帧或 AX 响应略慢时返回 `hasFrame: false` 或 `elementCount: 0`。
- **修复要求**：改为与 `observe()` 一致的事件等待机制（并行等待首帧 `frame` 与 `ax.elements`，带 800ms 超时）。

---

### P1-3：`CommandResult` 透传 `via` 字段
- **涉及文件**：
  - `packages/desktop-native/macos/Sources/FreefallCore/Protocol.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
- **根因**：Swift `CommandResult` 未包含 `via` 字段，导致 TS `DesktopActionToolCard` 拿不到执行通道（`ax` / `fallback` / `dry-run`）。
- **修复要求**：在 `Protocol.swift:CommandResult` 新增 `public var via: String? = nil`，`ClientSession.swift:commandResult(_:_:)` 传入 `via: out.via`。

---

## 2. 编译与自动化校验步骤

所有命令需先确保 PATH 包含 Homebrew：
```bash
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
```

1. **重编 macOS Swift 原生 helper**：
   ```bash
   npm run build:desktop-native
   # 验证二进制更新时间与架构
   ls -lh build/desktop-native/darwin-arm64/ola-desktop-helper
   file build/desktop-native/darwin-arm64/ola-desktop-helper
   ```
   （若 `package.json` 脚本名不同，请先查看 `package.json` 中的 `build:desktop-native` 对应脚本并确保最终拷贝到 `build/desktop-native/darwin-arm64/ola-desktop-helper`。）

2. **补充单元测试**：
   在 `tests/runtime/desktop-engine/ws-bridge.test.ts` 与 `tests/runtime/desktop-engine/acceptance-flows.test.ts` 补充覆盖：
   - `ax.result` 返回 `table` 后立即执行 `type_element` / `press_element`；
   - `scroll` 生成 4 参数 `scroll X Y DX DY`；
   - `sendReleaseAll()` 携带 `mode`；
   - `ink.draw` 覆盖 `clear`、`arrow`、`circle`、`color`；
   - `updateConfig()` 切换模式后紧跟 `ensureStarted()` 无竞态；
   - 双击 Esc `input.nack` 后下一次 `act()` 可正常恢复。

3. **代码规范、单测、类型检查与仓库护栏**：
   ```bash
   npx biome check src/shared/freefall-protocol.ts src/main/desktop-engine/ tests/runtime/desktop-engine/
   npx vitest run tests/runtime/desktop-engine/
   npm run typecheck
   npm run verify:file-loc
   npm run verify:layer-boundaries
   ```

---

## 3. 真机端到端自测协议（必须驱动真实二进制）

不得只依赖 mock 单测。执行 Agent 必须在当前 Mac 上直接驱动真实编译出的 `build/desktop-native/darwin-arm64/ola-desktop-helper` 完成以下 7 项真机验证并输出真实日志：

1. **权限与环境自检**：
   - 运行 `./build/desktop-native/darwin-arm64/ola-desktop-helper doctor --json`，确认 `screenRecording`、`accessibility`、`postEvents`、`inputMonitoring` 状态与显示器信息。
2. **握手 + 看屏抓帧 + AX 元素表（全屏模式）**：
   - 启动 `DesktopEngineService`（`executionMode: 'background'`, `captureMode: 'screen'`），确保备忘录（Notes）窗口打开。
   - 调用 `observe({ includeFrame: true, app: 'Notes' })`：
     - 断言 `ok === true`、`frame.width > 0`、`frame.height > 0`、`elements.length > 0`、`latestAxTable` 非空。
     - 确认启动参数为 `--ink-only`（**屏幕鼠标旁无水滴形箭头**）。
3. **视觉标注（`desktop_guide`）**：
   - 调用 `drawGuide` 依次绘制 `box`（带中文 `label`）、`arrow`、`circle`，停留 1.5s 后发送 `clear`。
   - 确认 helper 日志无解码错误、不产生任何键鼠注入。
4. **Background 无障碍元素写入（关键回归点）**：
   - 使用第 2 步返回的 Notes 编辑区元素 `#N`，调用 `act([{ kind: 'type_element', elementId: N, text: 'Ola真机自测' }])`。
   - 断言 `ok === true`、`outcomes[0].error` 为空（**不出现 `stale_target`**）、`via` 非空、审计日志脱敏（仅记录字符数不记录明文）。
5. **安全闸门与硬拒绝**：
   - 在 `autoApprove: true` 下调用 `press_key: ['Meta', 'q']`：断言命中 Level 2 `confirm` 且 `penetratesAutoApprove === true`。
   - 调用 `type_text: 'rm -rf /tmp/ola_fake_test_dir\n'`：断言命中 Level 1 `deny`（不弹审批、不下发到 helper）。
6. **Private Mode 隔离 + `release all`**：
   - 切换 `captureMode: 'app', privateTargetApp: 'Notes'`，断言 `openTarget('Calculator')` 与 `observe({ app: 'Safari' })` 均被拒绝。
   - 调用 `stopExecution('smoke test')`：确认 `release all` 不报 `mode_unavailable`。
7. **零孤儿进程退出**：
   - 调用 `await engine.shutdown()`，运行 `pgrep -fl ola-desktop-helper`，确认无输出（退出码 1）。

---

## 4. 交付物与汇报要求

执行 Agent 完成后，必须输出结构化验收报告，包含：
1. 修改的 Swift / TS 文件列表与核心改动点；
2. `build/desktop-native/darwin-arm64/ola-desktop-helper` 重编结果与时间戳；
3. `biome` / `vitest` / `typecheck` 通过记录；
4. 真机 7 项端到端自测的逐项实际输出（含 `frame` 分辨率、AX 元素数、`table` ID、`type_element` 结果、`pgrep` 结果）；
5. 若发现新问题，直接一并修复并复测，确保全部绿灯后再通知用户重启 Ola 执行手工 9 步验收。

---

## 5. 二期升级方案：多模态看屏、Chromium AX 穿透、前台接管授权与人工介入托底机制

> 背景：一期修复了 Freefall 协议与原生叠加层后，实测发现操作原生 App（如备忘录）可完全后台静默执行，但操作 Chrome/复杂网页应用时存在 3 个核心体验痛点：
> 1. `desktop_observe` 未将真实截图喂给多模态模型（仅传 `hasImage: true`）；
> 2. Chrome/Chromium 默认未开启 `AXManualAccessibility`，后台仅能读到浏览器外壳工具栏；
> 3. 当用户切回 Ola 主窗口后，工具仍在反复抓空，缺乏「可后台静默 vs 需前台接管」的显式判断、聊天框用户确认选择，以及接管期间用户多次手动操作时的自动暂停托底机制。

### P0-6：`desktop_observe` 透传真实多模态截图给模型
- **涉及文件**：
  - `src/shared/runtime/model.ts`（已定义 `ModelToolResult.images?: ModelImage[]`）
  - `src/runtime/tools/tool-executor.ts`
  - `src/main/runtime/desktop-engine-tools.ts`
- **修复要求**：
  1. 检查 `tool-executor.ts` 对 `ToolDefinition.execute` 返回值的封装，支持工具返回结构化 `{ output: string; images?: ModelImage[] }` 并正确写入 `ModelToolResult.images`（确保 OpenAI Responses / Chat / Anthropic / Gemini 适配器均能把 tool result 图片送入模型上下文）。
  2. 在 `desktop-engine-tools.ts:createDesktopObserveTool` 中：当 `includeFrame !== false`、存在 `result.frame?.jpegBase64` 且 `result.framesHeld.length === 0` 时，将截图作为 `images: [{ mimeType: 'image/jpeg', data: result.frame.jpegBase64 }]` 一并随观察结果返回（注意沿用单帧合理压缩尺寸，且在 `frames_held` 激活或命中隐私排除应用时严格不传图）。

### P0-7：Chromium / Electron 浏览器按需开启 `AXManualAccessibility`（不改窗口行为）
- **涉及文件**：
  - `packages/desktop-native/macos/Sources/FreefallClient/SecureFieldMask.swift`
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
- **根因**：当前 `SecureFieldMask.enableElectronAccessibility(pid:)` 仅检测 `Electron Framework.framework`，未覆盖 Chrome / Chromium / Edge / Brave / Arc 等 Chromium 浏览器；且仅在 `SecureFieldMask` 扫描前台进程时触发，后台对 Chrome 发起 `ax.query` 时不会触发。
- **修复要求**：
  1. 扩展 `enableElectronAccessibility(pid:)` 为 `enableWebAccessibilityIfNeeded(pid:)`，在保留「绝不设置 `AXEnhancedUserInterface`」原则下，对 Electron 及 Chromium 系浏览器（检测 `Electron Framework.framework`、`Google Chrome Framework.framework`、`Chromium Framework.framework`、`Microsoft Edge Framework.framework`、`Brave Browser Framework.framework`、`Arc` 等）按需开启 `AXManualAccessibility = true`，并在会话结束或退出时统一还原为 `false`。
  2. 在 `ClientSession.swift:answerAX()` 对目标 `app` 采样前调用一次 `enableWebAccessibilityIfNeeded(pid:)`，确保后台查询 Chrome 时网页内部元素（如 Gmail 邮件列表）可被 AX 读取。

### P0-8：消除切回 Ola 后「反复抓空」异常，建立后台/前台能力分级诊断
- **涉及文件**：
  - `src/shared/desktop-automation.ts`
  - `src/main/desktop-engine/engine.ts`
  - `src/main/runtime/desktop-engine-tools.ts`
- **修复要求**：
  1. `DesktopObserveResult` 新增结构化诊断字段：
     - `targetApp?: string | null`
     - `targetFrontmost: boolean`（目标应用当前是否在前台）
     - `axCoverage: 'full' | 'chrome_shell_only' | 'empty'`（例如仅检测到工具栏/窗口壳层而无内容区元素，或元素数为 0）
     - `requiresForegroundTakeover: boolean`（当需要操作的非原生应用无法在后台获取内容元素或需要前台键鼠事件时为 `true`）
  2. 在 `DesktopEngineService` 增加「空抓熔断器」：对同一目标应用连续 2 次观察到 `axCoverage !== 'full'` 且 `targetFrontmost === false` 时，**禁止继续静默空转重试**，直接返回明确的 `requiresForegroundTakeover: true` 与原因说明，引导进入「聊天框接管授权」流程。

### P0-9：聊天框「接管执行确认卡片」与「多次人工介入自动暂停托底机制」
- **涉及文件**：
  - `src/main/desktop-engine/engine.ts`
  - `src/main/runtime/desktop-engine-tools.ts`
  - `src/renderer/src/hooks/use-runtime-approval.ts`
  - `src/renderer/src/components/chat/DesktopActionToolCard.tsx`（及聊天消息流交互卡片组件）
  - `packages/desktop-native/macos/Sources/FreefallClient/ClientSession.swift`
- **产品规则（核心设计）**：
  1. **后台可完成 → 零打扰直接执行**：
     - 当操作可在 `Background` 模式下通过 AX 静默完成（如备忘录编辑、后台原生按钮点击）且不命中高危规则时，**不弹出接管选择卡片**，直接静默执行，不打断用户在 Ola 窗口的工作。
  2. **需前台/长期接管 → 必须先在聊天框由用户选择确认**：
     - 当任务需要切到前台持续操控或切入 `Drive` 模式接管键鼠时，通过 `requestInteraction`（设置 `penetratesAutoApprove: true`，不受全局 `autoApprove` 跳过）在聊天框内渲染**接管授权卡片**，明确告知：
       - 目标应用名称、为何需要接管（如「Chrome 后台无法读取网页内容，需要切到前台查看并操作」）、预计操作范围；
       - 提供明确按钮选项：
         - **「允许接管执行（本次任务）」**：授予本次 run 的前台/接管会话令牌，执行期间在聊天卡片上展示「正在接管 · 双击 Esc 急停 / 暂停」状态；
         - **「拒绝接管（仅后台/取消）」**：不切窗口、不抢键鼠，Agent 停止接管并改为汇报当前状态或给出手动指引。
  3. **接管期间人工介入托底（多次手动抢回 → 自动暂停 → 用户手动触发恢复）**：
     - 在 `DesktopEngineService` 维护当前接管会话的人工介入计数（滑动窗口 30 秒）：
       - 监听 Swift helper 上报的 `computer.input.nack`（`scope === 'user-input'`）或前端用户手动切离目标窗口；
       - 第 1 次轻微介入：退让并记录时间戳；
       - 30 秒内累计 **≥ 2 次人工手动接管**（或触发 `escape` / 点击卡片「暂停」）：
         1. 立即发送 `release all` 释放全部键鼠状态；
         2. 引擎置为 `paused_for_user` 状态，**冻结当前任务后续桌面步骤**，禁止再抢焦点或继续点击；
         3. 通过 `requestInteraction` 在聊天框弹出**「已暂停接管，等待你完成手动操作」托底卡片**，提供两个按钮：
            - **「我操作完了，继续执行」**：用户点击后调用 `session.resume`，重新 `observe` 最新屏幕状态并继续执行剩余步骤；
            - **「结束本次桌面任务」**：优雅终止当前桌面操作并清理状态。

### 二期补充验证要求
1. **单测**：
   - `desktop_observe` 返回非空 `images`（`image/jpeg`），且 `frames_held` 激活时不返回 `images`；
   - 连续 2 次 `axCoverage !== 'full'` + `!targetFrontmost` 触发空抓熔断与 `requiresForegroundTakeover: true`；
   - 后台可完成任务不触发接管弹窗；需接管任务穿透 `autoApprove` 必须等待用户点击确认；
   - 30 秒内触发 2 次 `user-input` nack 后进入 `paused_for_user`，发送 `release all`，等待用户点「继续执行」后恢复。
2. **真机实测（Chrome + Gmail 场景）**：
   - 保持 Ola 主窗口在前台，发指令查 Chrome 中的 Gmail；
   - 确认不再无限空抓；若 Chrome 开启 `AXManualAccessibility` 后可直接后台读取则静默完成；若需切前台操作则聊天框弹出接管确认卡片，用户点击「允许接管执行」后才切到 Chrome 执行；
   - 接管过程中人工连续两次抢鼠标/切回 Ola，确认立即暂停并弹出「我操作完了，继续执行 / 结束任务」托底卡片，点击「继续执行」后能无缝恢复。
