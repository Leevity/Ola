# Ola 桌面操控悬浮进度条（Desktop Control HUD）落地方案

> **目标读者**：负责实现与验证本功能的开发 Agent / 工程师  
> **适用范围**：Ola 全桌面端版本（Apple Silicon Mac / Intel Mac / Windows / Linux）  
> **关联模块**：`DesktopEngineService`、`desktop-automation-handlers`、`DesktopRuntime`、Electron 主进程窗口管理、Renderer 独立轻量入口

---

## 1. 背景与产品目标

当 Ola 通过 `desktop_observe` / `desktop_open` / `desktop_act` / `desktop_guide` 接管用户电脑（例如切到 Chrome、备忘录、VS Code 等应用执行操作）时，Ola 主聊天窗口通常会被目标应用遮挡。用户此时面临两个痛点：
1. **进度不可见**：无法确认 AI 是正在执行、等待加载还是卡住。
2. **急停入口不直观**：底层虽支持“连按两次 `Esc`”急停，但记忆成本高，缺少一眼可见的 **暂停 / 停止** 按钮。

### 设计目标
- **一套代码全平台复用**：通过 Electron 独立透明置顶 `BrowserWindow` + React 实现，不侵入 Swift / Rust 原生 helper，确保 macOS（ARM64 / Intel）、Windows、Linux 体验一致。
- **不抢焦点、不污染截屏**：HUD 弹出与刷新绝不抢走目标应用的输入焦点；截屏时自动排除 HUD 自身，不遮挡视觉模型视野。
- **可控可逆**：支持实时查看当前动作与步数/耗时、展开最近动作流水、一键 **暂停/继续**、一键 **停止（同时中止当前 Run）** 以及一键 **切回 Ola 主窗口**。
- **按需显隐、零闲置开销**：仅在桌面操控活跃时按需创建/显示，任务结束或引擎休眠后自动隐藏。

---

## 2. 总体架构与数据流

```text
[AI Tool Call: desktop_observe / desktop_open / desktop_act]
        │
        ▼
[DesktopEngineService (src/main/desktop-engine/engine.ts)]
  ├─ 维护活跃任务上下文（activeRunId, stepCount, startedAt, currentAction, recentSteps）
  ├─ 状态变更时发射 `hud-state-changed` 事件
  └─ 响应 pauseForUser() / resumeFromUserPause() / stopExecution()
        │
        ▼
[DesktopHudController (src/main/desktop-engine/hud-window.ts)]
  ├─ 监听 `hud-state-changed`，按需懒创建/显示/隐藏透明置顶 BrowserWindow
  ├─ 通过 MessagePack IPC 推送 `DESKTOP_AUTOMATION_HUD_STATE_CHANGED`
  ├─ 处理展开/收起时的窗口高度动态调整（防止透明区域拦截鼠标点击）
  └─ 响应「切回主窗口」与「停止（联动取消活跃 TS Runtime Run）」
        │
        ▼
[DesktopControlHud (独立轻量入口 desktop-hud.html + React)]
  ├─ 折叠胶囊态：呼吸灯 + 当前动作短句 + 步数·计时 + 展开箭头 + 暂停/继续 + 停止
  └─ 展开态：最近 5 条执行步骤 + 当前模式标签 + 「切回 Ola」按钮
```

---

## 3. 共享类型与 IPC 契约设计

### 3.1 新增共享类型（`src/shared/desktop-automation.ts`）

```ts
export type DesktopHudRunStatus = 'idle' | 'running' | 'paused' | 'stopping'

export interface DesktopHudStepItem {
  id: string
  index: number
  label: string
  tool: 'desktop_observe' | 'desktop_open' | 'desktop_act' | 'desktop_guide' | 'desktop_stop'
  status: 'running' | 'done' | 'failed' | 'paused'
  timestamp: number
}

export interface DesktopHudSnapshot {
  visible: boolean
  status: DesktopHudRunStatus
  mode: DesktopExecutionMode
  activeRunId: string | null
  targetApp: string | null
  /** 当前正在执行的人类可读短句，例如 "正在 Chrome 中向下滚动…" */
  currentAction: string
  /** 当前任务累计步骤数（从 1 开始） */
  stepCount: number
  /** 本次桌面操控开始时间戳（ms），用于前端实时渲染 mm:ss 计时器 */
  startedAt: number | null
  /** 暂停原因（例如用户点击暂停或用户手动介入触发） */
  pauseReason: string | null
  /** 最近 5 条步骤（倒序或正序由 UI 统一展示） */
  recentSteps: DesktopHudStepItem[]
}
```

### 3.2 新增 IPC 通道（`src/shared/ipc/contract.ts`）

遵循 Ola 现有 `IPC.*` 命名与 `isKnownIpcTransportChannel` 白名单机制，新增以下通道：

| 常量名 | 通道字符串 | 方向 | 说明 |
| :--- | :--- | :--- | :--- |
| `DESKTOP_AUTOMATION_HUD_STATE_GET` | `desktop-automation:hud:get` | Renderer → Main (invoke) | HUD 首次加载拉取当前快照 |
| `DESKTOP_AUTOMATION_HUD_STATE_CHANGED` | `desktop-automation:hud:changed` | Main → Renderer (push) | 状态变化实时推送 `DesktopHudSnapshot` |
| `DESKTOP_AUTOMATION_PAUSE` | `desktop-automation:pause` | Renderer → Main (invoke) | 暂停桌面执行（调 `pauseForUser`） |
| `DESKTOP_AUTOMATION_RESUME` | `desktop-automation:resume` | Renderer → Main (invoke) | 从暂停恢复（调 `resumeFromUserPause`） |
| `DESKTOP_AUTOMATION_HUD_RESIZE` | `desktop-automation:hud:resize` | Renderer → Main (invoke) | 切换折叠/展开态时动态调整窗口宽高 |
| `DESKTOP_AUTOMATION_HUD_FOCUS_MAIN` | `desktop-automation:hud:focus-main` | Renderer → Main (invoke) | 唤起并聚焦 Ola 主窗口 |

> **安全校验注意**：HUD 窗口没有绑定具体 `workspaceId`，因此在 `desktop-automation-handlers.ts` 中需提供 `isTrustedDesktopHudSender(event)`，校验 `isTrustedRendererIpcEvent(event)` 且 `BrowserWindow.fromWebContents(event.sender)` 严格等于 `DesktopHudController.getWindow()`（或已注册的受信任主窗口）。

---

## 4. 分阶段实施清单（精确到文件）

### Phase 1：共享类型与 IPC 契约
- [ ] **`src/shared/desktop-automation.ts`**：新增 `DesktopHudRunStatus`、`DesktopHudStepItem`、`DesktopHudSnapshot` 及默认空快照 `DEFAULT_DESKTOP_HUD_SNAPSHOT`。
- [ ] **`src/shared/ipc/contract.ts`**：注册第 3.2 节的 6 个 IPC 通道，确保通过 `preload/index.ts` 的 `isKnownIpcTransportChannel()` 严格白名单校验。

### Phase 2：引擎实时进度追踪与“停止”联动取消 Run
- [ ] **`src/main/desktop-engine/engine.ts`**：
  - 新增 HUD 运行态追踪字段：`activeRunId`、`hudStartedAt`、`hudStepCount`、`hudCurrentAction`、`hudRecentSteps`（环形保留最近 8 条，对外暴露最近 5 条）。
  - 提供方法：
    - `beginHudStep(params: { runId?: string; tool: ...; targetApp?: string | null; label: string }): string`
    - `finishHudStep(stepId: string, status: 'done' | 'failed'): void`
    - `endHudSession(runId?: string): void`（任务正常结束/中止后延迟 1.5s 或立即隐藏，避免单步之间频繁闪烁）
    - `getHudSnapshot(): DesktopHudSnapshot`
  - 在 `pauseForUser()`、`resumeFromUserPause()`、`stopExecution()`、`sleep()`、`shutdown()` 及双击 `Esc` 急停回调中同步更新并发射 `this.emit('hud-state-changed', this.getHudSnapshot())`。
  - **动作文案人性化生成器**（避免暴露生硬的英文底层指令）：
    - `desktop_open(target)` → `正在切换到 ${target}…` / `Switching to ${target}…`
    - `desktop_observe(app)` → `正在查看 ${app || '当前屏幕'}…`
    - `desktop_act`：根据 `steps[0]` 生成短句，如 `press_key`（`正在按下 ${keys.join('+')}`）、`scroll`（`正在向下/向上滚动页面`）、`click`/`press_element`（`正在点击页面元素`）、`type_text`/`type_element`（`正在输入内容`——**严禁把用户或 AI 输入的明文内容显示在 HUD 上，防止密码/敏感信息泄露**）。
- [ ] **`src/main/runtime/desktop-engine-tools.ts`**：
  - 在 `desktop_observe`、`desktop_open`、`desktop_act`、`desktop_guide` 的 `execute()` 入口调用 `engine.beginHudStep(...)`，在 `finally` 中调用 `engine.finishHudStep(...)`；传入 `context.run.runId`。
- [ ] **`src/main/runtime/desktop-runtime.ts`（或 run 结束钩子）**：
  - 当包含桌面操作的 `run` 完成、失败或被取消时，调用 `engine.endHudSession(runId)`，确保 HUD 在整轮任务结束后干净隐藏（而不是每调完一次工具闪一下）。
  - 在 HUD 点击 **Stop** 时：不仅调用 `engine.stopExecution('hud stop')`，还要通过 `desktopRuntime` 取消对应的 `activeRunId`（若仍在运行），防止模型收到单次工具失败后继续发起下一轮桌面操作。

### Phase 3：主进程跨平台悬浮窗管理器
- [ ] **新建 `src/main/desktop-engine/hud-window.ts`**（`DesktopHudController` 单例）：
  - **懒创建（Lazy Create）**：仅当首次收到 `snapshot.visible === true` 时创建 `BrowserWindow`，避免未使用桌面操控的用户常驻额外渲染进程。
  - **核心窗口参数（跨平台防踩坑）**：
    ```ts
    const hudWin = new BrowserWindow({
      width: 460,
      height: 56,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      focusable: false, // 关键：绝不抢占目标应用输入焦点
      alwaysOnTop: true,
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    ```
  - **平台置顶与防截屏保护**：
    - `hudWin.setContentProtection(true)`（macOS 对应 `NSWindowSharingNone`，Windows 对应 `WDA_EXCLUDEFROMCAPTURE`，从系统级防止被 ScreenCaptureKit / WGC 截入画面）。
    - macOS：`hudWin.setAlwaysOnTop(true, 'floating')`（或 `'status'`）+ `hudWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`。
    - Windows / Linux：`hudWin.setAlwaysOnTop(true, 'screen-saver')`。
    - 显示窗口必须使用 `hudWin.showInactive()`，**禁止使用 `hudWin.show()`**（后者会抢焦点）。
  - **初始定位与拖拽记忆**：
    - 首次显示定位到 `screen.getPrimaryDisplay().workArea`（或光标所在显示器）的顶部居中：`x = Math.round(workArea.x + (workArea.width - width) / 2)`，`y = workArea.y + 12`。
    - 监听 `moved` 事件记录用户拖拽后的坐标，同一应用会话内保持用户偏好的位置；如果显示器热插拔导致坐标越界，自动回弹到主屏顶部居中。
  - **动态尺寸切换**：
    - 折叠胶囊态：`width: 460, height: 56`（含外阴影安全边距）。
    - 展开态：`width: 460, height: 248`（底部向下展开，保持顶部 `y` 坐标不变）。
    - 通过 `DESKTOP_AUTOMATION_HUD_RESIZE` 动态 `setBounds({ x, y, width, height })`，避免透明大窗口盖住下方软件导致鼠标点不透。
- [ ] **`src/main/ipc/desktop-automation-handlers.ts` & `src/main/index.ts`**：
  - 在 `registerDesktopAutomationHandlers()` 中挂载 `DesktopHudController.attach(engine)` 并注册第 3.2 节的新增 IPC 处理器。
  - 在 `shutdownDesktopEngineOnQuit()` 中调用 `DesktopHudController.dispose()` 销毁悬浮窗，防止应用退出时残留隐藏窗口阻塞进程退出。

### Phase 4：独立轻量 Renderer 入口与墨纸风格 UI
- [ ] **构建配置（`electron.vite.config.ts`）**：
  - 在 `renderer.build.rollupOptions.input` 中增加第二个 HTML 入口：
    ```ts
    input: {
      index: resolve('src/renderer/index.html'),
      'desktop-hud': resolve('src/renderer/desktop-hud.html')
    }
    ```
  - **注意验证 `ola-bundle-manifest` 门禁**（`npm run verify:renderer-bundle`）：独立入口不引入主窗口重型依赖（xterm、mermaid、markdown 等），确保不增加主窗口首屏包体积，且 HUD 自身冷启动 < 100ms。
- [ ] **新建 `src/renderer/desktop-hud.html` & `src/renderer/src/desktop-hud-main.tsx`**：
  - 严格复用 `__OLA_RENDERER_CSP__` 占位符，body 背景透明（`background: transparent; overflow: hidden;`）。
  - 仅加载 React + Tailwind + 最小化 i18n（中/英文）。
- [ ] **新建 `src/renderer/src/components/desktop-hud/DesktopControlHud.tsx`**：
  - **视觉风格**：
    - 采用深色高对比磨砂胶囊（类似参考图，在浅色网页和深色 IDE 顶部均清晰可辨），圆角全胶囊（`rounded-full` 折叠态 / `rounded-2xl` 展开态），细描边 `border-white/15`，文字清晰克制，符合 Ola 整体审美。
    - 左侧状态圆点：运行中为柔和青绿/蓝色呼吸灯，暂停态为琥珀色常亮，停止中为中性灰。
  - **交互与布局**：
    - 胶囊空白区域设置 `-webkit-app-region: drag` 支持拖拽；所有按钮设置 `-webkit-app-region: no-drag` 确保点击灵敏。
    - 主体信息：`currentAction`（单行 `truncate`，鼠标悬停可看完整文案）+ 右侧元信息 `第 N 步 · mm:ss`（前端基于 `startedAt` 每秒递增，暂停态冻结计时）。
    - 右侧操作组：
      1. 展开/收起按钮 `ChevronDown`（旋转动画 + 调用 `DESKTOP_AUTOMATION_HUD_RESIZE`）。
      2. **暂停 / 继续** 按钮（运行态显示“暂停”，`paused` 态高亮显示“继续”）。
      3. **停止** 按钮（点击后立即进入 `stopping` 防重复点击状态，调用停止并中止当前 Run）。
    - 展开抽屉区域：
      - 显示当前模式（后台操控 / 前台接管）+ 目标应用名；
      - 最近 5 步执行流水（状态图标 + 动作描述）；
      - 底部右侧提供「回到 Ola」按钮（调用 `DESKTOP_AUTOMATION_HUD_FOCUS_MAIN`）和轻量提示 `连按两次 Esc 也可随时急停`。
- [ ] **多语言文案（`src/renderer/src/locales/{zh,en}/chat.json` 或独立 `desktop-hud` 命名空间）**：
  - 覆盖所有状态文案、按钮文本与快捷键提示。

---

## 5. 边缘场景与安全约束

1. **绝不泄露敏感输入**：`currentAction` 和 `recentSteps` 对 `type_text` / `type_element` 一律只显示“正在输入内容（N 字符）”，绝不回显明文。
2. **与用户手动介入联动**：当用户在接管期间手动操作键鼠触发 `paused_for_user`（`engine.ts` 现有逻辑）时，HUD 自动切换为琥珀色「已暂停（等待你操作）」，用户操作完可直接点 HUD 上的「继续」恢复。
3. **与双击 `Esc` 联动**：物理双击 `Esc` 触发急停后，HUD 短暂显示「已停止」（约 1.2s）后自动淡出隐藏。
4. **Windows / Linux 兼容兜底**：
   - 若部分 Linux 桌面环境（如部分 Wayland 合成器）不支持 `focusable: false` 或 `alwaysOnTop` 置顶，窗口管理器层需捕获异常并安全降级，不能阻断主流程。
   - 若系统禁用了透明窗口合成（Windows 极少数远程桌面环境），胶囊本身自带不透明深色背景兜底，确保文字可读。

---

## 6. 验证与验收标准

### 6.1 自动化测试与门禁
- [ ] 新增单元测试 `tests/desktop-engine/hud-state.test.ts`：
  - 验证 `beginHudStep` / `finishHudStep` 步数递增、最近 5 步截断、明文输入脱敏。
  - 验证 `pauseForUser` → `resumeFromUserPause` → `stopExecution` 状态流转与事件推送。
  - 验证 `endHudSession` 后 `visible` 变为 `false`。
- [ ] 新增单元测试 `tests/desktop-engine/hud-window.test.ts`（mock Electron `BrowserWindow` & `screen`）：
  - 验证懒创建、使用 `showInactive()`、`setContentProtection(true)`、`focusable: false`。
  - 验证折叠/展开 `resize` 调用与退出 `dispose()` 清理。
- [ ] 全量门禁通过：
  - `npm run typecheck`
  - `npm run lint:ci`
  - `npm run build`
  - `npm run verify:renderer-bundle`（确认主窗口首屏包体积未超预算）
  - `npm run test:desktop-engine`

### 6.2 真机手工验收清单（macOS 优先，Windows/Intel Mac 后续同标准复测）
1. **焦点无干扰**：让 Ola 操控 Chrome 滚动并点击，确认 HUD 弹出与每步文字刷新时 Chrome 始终保持前台激活，不丢键盘焦点。
2. **截屏无自拍**：在 HUD 显示状态下执行 `desktop_observe(include_frame: true)`，检查返回截图，确认画面中**看不到** HUD 悬浮条。
3. **实时进度准确**：连续多步操作时，确认步数递增、计时器每秒更新、动作短句易懂且不泄露输入明文。
4. **暂停与恢复**：执行中途点击 HUD「暂停」，确认 AI 立即停止后续动作且计时暂停；点击「继续」后可正常恢复。
5. **一键停止**：执行中途点击 HUD「停止」，确认不仅释放按键，且对应聊天会话的 Run 立即中止，不会继续发下一步桌面指令。
6. **拖拽与展开**：拖拽 HUD 到屏幕其他位置后展开/收起，确认位置不跳回、收起后透明区域不拦截下方软件点击、点「回到 Ola」能切回主窗口。
7. **自动隐身**：任务正常完成后 HUD 自动消失；退出 Ola 时进程干净退出无残留窗口。
