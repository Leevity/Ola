# Ola 语音输入与桌面接管语音指挥 详细设计落地方案

> **目标仓库**：`/Volumes/WorkDisk/vibecoding/Ola`  
> **参考实现**：`/Volumes/WorkDisk/vibecoding/freefall/src/freefall/audio/`（`stt.py`、`voice.py`、`local_speech.py`）  
> **状态**：设计定稿，待分阶段实施

---

## 1. 背景与目标

Ola 已具备完整的桌面自动化引擎（`src/main/desktop-engine/`）、无焦点置顶控制浮窗 HUD（`DesktopControlHud.tsx` + `hud-window.ts`）、以及聊天运行中的中途插话队列（`PendingQueue.tsx` + `use-chat-actions.ts`）。但在以下两个高频场景中仍缺少语音闭环：

1. **客户端日常聊天语音输入**：在聊天输入框（`InputArea.tsx`）中，用户希望像使用语音听写一样，按下麦克风按钮或快捷键直接说话，实时转成文字填入输入框（或确认后直接发送），支持中英文混说。
2. **桌面接管过程中的语音指挥**：当 Ola 正在前台接管（`drive`）或后台操控（`background`）其他应用时，用户无法方便切回 Ola 主窗口打字纠偏。用户希望在**不抢占被控应用焦点**的前提下，直接通过全局快捷键（Push-to-Talk）或悬浮 HUD 上的麦克风按钮进行语音指挥：
   - **本地快通道指令**（暂停、继续、停止、回到 Ola）：毫秒级本地拦截执行，不走大模型往返。
   - **语义纠偏指令**（例如“点左边那个蓝色按钮”、“别点发送，先保存草稿”、“往下滚一点看看第二封邮件”）：实时转写后注入当前运行中的桌面任务（Steer / 插话引导），并在 HUD 上展示确认反馈。

### 1.1 非目标（本期明确不做）

- 不在 Phase 1/2 中引入复杂的全双工语音对话（TTS 朗读回复 / Realtime WebRTC 双向音视频），聚焦 **语音转写（STT）+ 指令路由 + 运行中 Steer**。
- 不在 Phase 1/2 中内置大模型权重到安装包（避免 dmg 膨胀数百 MB）；本地离线模型作为 Phase 3 可选按需下载项，并带 SHA-256 校验。
- 不绕过现有 `safety-gate.ts` 和 `fast-model-risk-decider.ts` 的高风险动作审批机制。

---

## 2. 架构设计原则与安全不变量

1. **焦点安全（Focus-Safe）**：桌面接管期间，语音采集、转写、HUD 状态更新与快捷键触发**绝不能**调用 `mainWindow.focus()` 或让 HUD 获得系统焦点（保持 `focusable: false`、`showInactive()`、`setContentProtection(true)`），防止打断被控目标应用（如 Chrome、微信、Excel）的焦点状态。
2. **安全门禁不可绕过**：语音指挥注入的语义纠偏，必须经过标准 Agent Tool 调用链与 `safety-gate.ts` 校验；高风险动作（发送、支付、删除等）在非完全访问或硬门禁场景下仍需人工确认。**本地快通道仅允许白名单只读/收敛类控制指令（暂停、继续、停止、切回 Ola），严禁将“确认放行高风险操作”做成模糊语音自动放行。**
3. **API Key 留在主进程**：所有云端 STT HTTP 请求（OpenAI / Groq / OpenAI-Compatible / Gemini / DeepSeek）均由 Electron Main Process 发起，Renderer 与 HUD 只采集 PCM 音频并通过 IPC 传递，绝不向 Renderer 暴露明文 Key。
4. **本地 Whisper 严格 Loopback 限制（借鉴 Freefall `stt.py`）**：`whisper-local` 模式强制校验 endpoint 的 hostname 仅允许 `127.0.0.1`、`::1` 或 `localhost`，且禁用 HTTP 重定向（`redirect: 'error'`），防止 SSRF 或音频外泄。
5. **macOS 权限与签名完备**：
   - `electron-builder.yml` 已有 `NSMicrophoneUsageDescription`，`src/main/index.ts` 的 `configureBuiltInBrowserPermissions()` 已放行 `media` 权限。
   - **必须补齐** `build/entitlements.mac.plist` 中的 `<key>com.apple.security.device.audio-input</key><true/>`，否则开启 `hardenedRuntime: true` 的签名包在 macOS 上无法采集麦克风。
6. **回声与误触发防护**：音频采集默认开启浏览器 `echoCancellation: true`、`noiseSuppression: true`、`autoGainControl: true`；Phase 1/2 默认使用 **按住说话（PTT）/ 点击开关（Toggle）**，避免外放或环境人声误触发桌面操作。

---

## 3. 总体架构与数据流

```mermaid
flowchart LR
  subgraph Capture["采集层（Renderer / HUD）"]
    MicChat["InputArea 麦克风按钮<br/>(Web Audio 16kHz Mono PCM)"]
    MicHud["DesktopControlHud 语音按钮<br/>+ 全局 PTT 快捷键"]
  end

  subgraph Main["主进程 VoiceService (src/main/voice/)"]
    Perm["macOS 麦克风权限检查<br/>systemPreferences"]
    Wav["WAV 16kHz Mono 编码器"]
    STT["Pluggable STT Router<br/>(OpenAI / Groq / Compatible /<br/>Gemini / Whisper-Local)"]
    Router["VoiceCommandRouter<br/>本地快通道 vs 语义文本"]
  end

  subgraph Targets["执行目标"]
    ChatInput["聊天输入框回填 / 自动发送"]
    DeskCtrl["DesktopEngineService<br/>pause / resume / stop"]
    Steer["活跃会话 Steer 注入<br/>(use-chat-actions / PendingQueue)"]
    HudUI["HUD 实时状态回显<br/>(波形 / 转写预览 / 错误提示)"]
  end

  MicChat -->|IPC: VOICE_TRANSCRIBE| Wav
  MicHud -->|IPC: VOICE_TRANSCRIBE target=desktop-steer| Wav
  Perm -.-> MicChat
  Perm -.-> MicHud
  Wav --> STT --> Router
  Router -->|chat 模式| ChatInput
  Router -->|快通道: 暂停/继续/停止| DeskCtrl
  Router -->|语义纠偏| Steer
  Router -->|状态广播| HudUI
```

### 3.1 为什么采用“Renderer Web Audio 采集 + Main Process STT 转写”

- **零原生二进制依赖**：Electron 内置 Chromium `navigator.mediaDevices.getUserMedia` + `AudioWorklet`（或 `ScriptProcessorNode` fallback）可直接采集麦克风并重采样为 16kHz 16-bit Mono PCM，无需编译 `portaudio` / `sox` 原生 addon，macOS / Windows / Linux 跨平台开箱即用。
- **HUD 窗口直接采集注意事项**：`DesktopControlHud` 是独立的 `BrowserWindow`（`desktop-hud.html`），属于 `webContents.getType() === 'window'`，已命中 `src/main/index.ts` 的 `media` 权限放行逻辑，可以直接在 HUD 窗口内启动/停止录音，**无需唤醒或聚焦主窗口**。
- **全局 PTT 快捷键架构**：
  - 在 Main Process 通过 `globalShortcut` 注册可配置的快捷键（默认如 `Option+Space` / `Alt+Shift+V`，避免与 macOS Spotlight `Cmd+Space` 冲突），或复用 `ola-desktop-helper` 的底层按键事件监听实现真正的“按住开始、松开发送”（Hold-to-Talk）。
  - Phase 2 先实现 `globalShortcut` 触发 **Toggle 模式（按一次开始说，再按一次/静音超时自动结束发送）**，同时预留 `desktop-helper` 按键按住/抬起事件接口以升级真 Hold-to-Talk。

---

## 4. 核心数据模型与 IPC 契约

### 4.1 共享类型定义：`src/shared/voice.ts`（新增）

```ts
export type VoiceSttProviderType =
  | 'openai'
  | 'groq'
  | 'openai-compatible'
  | 'gemini'
  | 'whisper-local'

export type VoiceTriggerMode = 'toggle' | 'hold' | 'vad'

export type VoiceSessionTarget = 'chat' | 'desktop-steer'

export type VoiceCaptureState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'routing'
  | 'error'

export interface VoiceConfig {
  enabled: boolean
  provider: VoiceSttProviderType
  /** 复用 Ola 已配置的 Provider ID（如果用户选择绑定现有模型服务商） */
  linkedProviderId: string | null
  /** 自定义 STT 接口地址（openai-compatible 或 whisper-local 时使用） */
  customBaseUrl: string | null
  /** 自定义 API Key（存储在安全配置中，前端读取时脱敏） */
  customApiKey?: string | null
  /** STT 模型名称，如 whisper-1 / whisper-large-v3-turbo / gemini-2.5-flash */
  model: string
  /** 语言偏好：auto | zh | en */
  language: 'auto' | 'zh' | 'en'
  /** 聊天输入框转写完成后是否自动发送（默认 false，填入输入框供核对） */
  chatAutoSend: boolean
  /** 桌面接管语音指挥开关 */
  desktopSteeringEnabled: boolean
  /** 桌面接管触发模式（Phase 2 默认 toggle，Phase 3 支持 vad） */
  desktopTriggerMode: VoiceTriggerMode
  /** 全局语音指挥快捷键（Electron Accelerator 格式） */
  globalShortcut: string
  /** 静音自动停止超时（毫秒，默认 2200ms，0 表示仅手动停止） */
  silenceAutoStopMs: number
  /** 单次录音最长时长（毫秒，默认 60000ms） */
  maxDurationMs: number
  /** 指定麦克风设备 ID（null 表示系统默认） */
  inputDeviceId: string | null
}

export interface VoicePermissionStatus {
  platform: NodeJS.Platform
  microphone: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
}

export interface VoiceTranscribeRequest {
  /** 16kHz 16-bit signed LE mono PCM bytes */
  pcmBytes: Uint8Array
  sampleRate: number
  target: VoiceSessionTarget
  /** 可选语言覆盖 */
  language?: 'auto' | 'zh' | 'en'
  /** 桌面接管上下文（用于提示词纠偏与路由） */
  context?: {
    workspaceId?: string
    sessionId?: string
    activeApp?: string | null
    currentAction?: string | null
  }
}

export type VoiceFastCommand = 'pause' | 'resume' | 'stop' | 'focus-main'

export interface VoiceTranscribeResult {
  ok: boolean
  text: string
  durationMs: number
  provider: VoiceSttProviderType
  /** 若 target === 'desktop-steer' 且命中本地快通道，返回对应指令 */
  fastCommand?: VoiceFastCommand | null
  /** 是否已在主进程直接执行了快通道动作 */
  executedLocally?: boolean
  errorCode?:
    | 'VOICE_DISABLED'
    | 'MIC_PERMISSION_DENIED'
    | 'AUDIO_TOO_SHORT'
    | 'STT_AUTH_ERROR'
    | 'STT_NETWORK_ERROR'
    | 'STT_LOOPBACK_REQUIRED'
    | 'STT_EMPTY_RESULT'
    | 'STT_UNKNOWN_ERROR'
  errorMessage?: string
}

export interface VoiceHudStateSnapshot {
  captureState: VoiceCaptureState
  /** 0..1 实时麦克风音量电平（供 HUD/输入框波形渲染） */
  level: number
  /** 最近一次识别出的文本（HUD 展示 3~4 秒后淡出） */
  lastTranscript: string | null
  /** 最近一次快通道动作标签 */
  lastFastCommand: VoiceFastCommand | null
  lastError: string | null
  updatedAt: number
}
```

### 4.2 IPC 契约扩展：`src/shared/ipc/contract.ts`

在 `IPC` 常量表中新增语音模块通道：

```ts
// Voice input & desktop steering
VOICE_CONFIG_GET: 'voice:config:get',
VOICE_CONFIG_UPDATE: 'voice:config:update',
VOICE_CHECK_PERMISSION: 'voice:permission:check',
VOICE_REQUEST_PERMISSION: 'voice:permission:request',
VOICE_OPEN_PERMISSION_SETTINGS: 'voice:permission:open-settings',
VOICE_TRANSCRIBE: 'voice:transcribe',
VOICE_TEST_CONNECTION: 'voice:test-connection',
VOICE_HUD_TRIGGER: 'voice:hud:trigger',         // Main -> HUD: 全局快捷键触发开始/停止录音
VOICE_STEER_INJECT: 'voice:steer:inject',       // Main -> 主窗口 Renderer: 将语义指挥文本注入活跃会话 Steer
VOICE_STATE_CHANGED: 'voice:state:changed',     // Main -> All Windows: 广播 VoiceHudStateSnapshot
```

所有新增 IPC Handler 必须沿用 `src/main/ipc/desktop-automation-handlers.ts` 的安全模式：
- 使用 `registerMessagePackHandler` 注册（支持 `Uint8Array` 零 base64 膨胀传输 PCM 音频）；
- 严格校验 `isTrustedRendererIpcEvent(event)` 与 `isTrustedDesktopHudSender(event)`。

---

## 5. 分阶段详细设计

### Phase 1：语音基础设施 + 客户端聊天语音输入（P0，必做）

**交付目标**：用户在 Ola 聊天框中点击麦克风按钮（或按输入框快捷热键）说话，实时看到音量波形，说完自动或手动结束，转写文字填入 `InputArea.tsx`（可选自动发送），并可在设置页配置 STT 服务商与测试麦克风。

#### 1.1 主进程语音核心模块（`src/main/voice/`）

| 文件路径 | 职责 |
|---|---|
| `src/main/voice/wav-encoder.ts` | 纯 TypeScript 实现 16kHz 16-bit Mono PCM -> WAV 头部封装（44 字节 RIFF header），校验最小有效音频时长（如 `< 300ms` 返回 `AUDIO_TOO_SHORT`）与最大体积上限（25MB）。 |
| `src/main/voice/stt-providers.ts` | 可插拔 STT 适配器，借鉴 Freefall `stt.py` 设计，支持：<br>1. `openai` / `groq` / `openai-compatible`：`POST {baseUrl}/audio/transcriptions`（`multipart/form-data`，`file=audio.wav`，`model`，`language`）；<br>2. `gemini`：`POST .../models/{model}:generateContent`（`inlineData: { mimeType: 'audio/wav', data: base64 }` + 严格转写 Prompt：“Transcribe verbatim, output only the transcript text”）；<br>3. `whisper-local`：连接本地 `whisper.cpp` / `faster-whisper` OpenAI-compatible HTTP 服务，**强制校验 hostname ∈ {`127.0.0.1`, `::1`, `localhost`} 且 `redirect: 'error'`**。<br>支持优先复用用户在 Ola Provider 设置中已配置的 API Key（通过 `linkedProviderId` 从主进程 Provider 配置读取），避免用户重复填 Key。 |
| `src/main/voice/voice-service.ts` | 单例 `VoiceService`：管理 `VoiceConfig` 持久化（通过 `readSettings` / `setSettingsValue('voiceConfig', ...)`）、权限查询（macOS `systemPreferences.getMediaAccessStatus('microphone')` / `askForMediaAccess('microphone')`）、调用 `stt-providers.ts` 完成转写、维护状态快照与错误码映射。 |
| `src/main/ipc/voice-handlers.ts` | 注册 `VOICE_*` 系列 IPC Handler；macOS 打开隐私面板复用 `x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone`；在主进程启动引导中调用 `hydrateVoiceConfig()` 与 `registerVoiceHandlers()`。 |

#### 1.2 macOS 打包权限补齐

- 修改 `build/entitlements.mac.plist`：新增 `<key>com.apple.security.device.audio-input</key><true/>`。
- 确认 `electron-builder.yml` 中 `NSMicrophoneUsageDescription` 描述清晰。

#### 1.3 渲染进程音频采集 Hook（`src/renderer/src/hooks/use-voice-recorder.ts`）

- 封装 `navigator.mediaDevices.getUserMedia({ audio: { deviceId, channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })`。
- 使用 `AudioContext` + `AudioWorkletNode`（提供 `ScriptProcessorNode` 兜底）实时将浏览器原生采样率（44.1k/48k）线性降采样至 **16kHz Int16 Mono PCM**。
- 实时计算 RMS 能量值（0..1）用于 UI 波形动画与 **静音自动停止检测**（连续 `silenceAutoStopMs` 低于阈值且此前已检测到有效人声，则自动停止并触发转写）。
- 严格资源回收：停止或组件卸载时立即 `track.stop()` 并 `audioContext.close()`，确保 macOS 菜单栏橙色麦克风指示灯及时熄灭。

#### 1.4 聊天输入框集成（`src/renderer/src/components/chat/InputArea.tsx`）

- 在输入栏右侧操作区（附件 / 技能按钮旁）新增 `VoiceInputButton` 组件（`src/renderer/src/components/chat/input-area/VoiceInputButton.tsx`）：
  - **Idle**：麦克风图标；Hover 显示快捷键与提示。
  - **Listening**：红色呼吸脉冲 + 动态音量柱 + 录音计时 + 点击停止（按 `Esc` 取消不转写）。
  - **Transcribing**：旋转加载态，禁止重复点击。
- 转写完成后：
  - 若 `chatAutoSend === false`（默认）：将识别文本插入当前光标位置（若已有文本则智能补空格/换行），保留用户二次编辑或直接按回车发送的权利。
  - 若 `chatAutoSend === true`：直接触发发送。
  - 若发生权限拒绝：弹出引导 Toast，提供“打开系统麦克风设置”按钮直达 `VOICE_OPEN_PERMISSION_SETTINGS`。

#### 1.5 设置面板（`src/renderer/src/components/settings/VoiceSettingsPanel.tsx`）

- 在 `settings-registry.ts` 与 `settings-panel-resolver.tsx` 注册「语音与语音指挥 / Voice」设置入口（并在 `DesktopAutomationPanel.tsx` 中放一个快捷跳转入口）。
- 配置项包含：
  - 语音功能总开关 & 麦克风权限状态卡片（带“授权 / 前往系统设置”按钮）
  - STT 服务商选择（OpenAI / Groq / 自定义兼容接口 / Gemini / 本地 Whisper 服务）
  - 复用已有模型服务商或填写独立 Base URL / API Key / Model
  - 识别语言（自动 / 中文 / 英文）、聊天识别后自动发送开关
  - 麦克风设备下拉选择 + **“试说一句”在线测试按钮**（现场录音并回显转写结果与耗时）
  - 桌面接管语音指挥开关、全局快捷键录制、静音自动停止时长
- 完整中英文国际化文案：`src/renderer/src/locales/zh/settings.json`、`en/settings.json`、`zh/chat.json`、`en/chat.json`。

---

### Phase 2：桌面接管语音指挥（P0，核心差异化能力）

**交付目标**：当 Ola 正在接管桌面执行任务时，用户无需切回 Ola 窗口，按全局快捷键或点 HUD 麦克风按钮说话即可实时指挥：说“停 / 暂停 / 继续 / 回主界面”立即本地响应；说具体操作纠偏（如“点右上角那个关闭”、“换成第二个标签页”）直接注入当前运行中的桌面任务流。

#### 2.1 本地快通道路由器（`src/main/voice/voice-command-router.ts`）

采用确定性正则/词典匹配（去除标点、首尾空白后匹配，支持中英文短语），**仅在 `target === 'desktop-steer'` 且文本长度 ≤ 12 字符（中文）或 ≤ 4 词（英文）时启用**，避免把长句误判为停止指令（例如“等一下，帮我把停止按钮点掉”不应触发停止）：

| 指令类型 | 中文示例触发词 | 英文示例触发词 | 主进程执行动作 |
|---|---|---|---|
| `stop` | `停止`、`停下`、`别动了`、`取消任务`、`中止` | `stop`、`abort`、`cancel`、`halt` | 调用 `engine.stopExecution('voice stop')` + `desktopRuntime.request('run.cancel', ...)` |
| `pause` | `暂停`、`等一下`、`先停一下`、`让我来` | `pause`、`wait`、`hold on` | 调用 `engine.pauseForUser('voice pause')` |
| `resume` | `继续`、`继续执行`、`接着做`、`恢复` | `resume`、`continue`、`go ahead` | 调用 `engine.resumeFromUserPause()` |
| `focus-main` | `回到ola`、`打开ola`、`回到主界面`、`看聊天` | `show ola`、`back to ola`、`open ola` | 调用 `hud.focusMainWindow()` |

- 未命中快通道的所有非空文本，判定为 **语义纠偏指令（Semantic Steer）**。

#### 2.2 语义纠偏注入当前桌面任务（Mid-Run Steer）

1. 主进程 `VoiceService` 收到 `target === 'desktop-steer'` 的语义文本后，从 `engine.getHudSnapshot()` 获取当前的 `activeWorkspaceId` 与 `activeRunId`。
2. 定位该 `activeWorkspaceId` 对应的主窗口（`BrowserWindow`），通过 `safeSendMessagePackToWindow(win, IPC.VOICE_STEER_INJECT, { workspaceId, runId, text, source: 'voice-hud', timestamp })` 投递事件（**不调用 `win.focus()`**）。
3. 渲染进程全局监听 `IPC.VOICE_STEER_INJECT`（挂载在聊天运行层 / `use-chat-actions.ts`）：
   - 将语音文本构造成带明确前缀的 Steer 消息（例如 `[语音指挥] ${text}`），入队并调用现有 `promotePendingSessionMessageForImmediateDispatch`（与 `PendingQueue.tsx` 的 Steer 按钮完全走同一条成熟链路），让运行中的 Agent 在下一个决策步立即采纳用户的纠偏意图。
   - 若当前任务处于 `paused` 状态且用户发出了新的语义指令，先注入并在 HUD 提示“已注入指令，点击继续执行”；如果正在运行，直接无缝 Steer。

#### 2.3 桌面控制浮窗 HUD 改造（`DesktopControlHud.tsx` + `hud-window.ts`）

- **窗口宽度微调**：`src/main/desktop-engine/hud-window.ts` 中将 `HUD_COLLAPSED_WIDTH` 从 `460` 适度放宽至 `510`（同步调整 `HUD_EXPANDED_WIDTH = 510`），确保新增麦克风按钮后胶囊栏不拥挤。
- **胶囊栏新增语音按钮**：在 `DesktopControlHud.tsx` 的“暂停”按钮左侧增加麦克风按钮：
  - 支持直接点击开始/停止录音（因 HUD 为 `focusable: false`，点击按钮触发录音不会抢占外部应用焦点）。
  - 监听主进程广播的 `IPC.VOICE_HUD_TRIGGER`（全局快捷键触发），自动开始/停止录音。
  - **视觉反馈**：
    - 录音中：麦克风按钮高亮红点 + 迷你 3 条动态声波；顶部主文案区临时显示“正在听你指挥…（再按快捷键或停顿结束）”。
    - 转写中：显示“正在识别…”。
    - 识别完成：在胶囊下方浮现一行轻量回显条（或复用展开区顶部）展示 `「点左边第二个选项」已发送指挥` / `已语音暂停`，3.5 秒后自动恢复正常步骤展示。
- **HUD 国际化同步**：补充 `HUD_STRINGS.zh` / `HUD_STRINGS.en` 的语音状态文案，并同步支持读取持久化语言设置（而不仅依赖 `navigator.language`）。

#### 2.4 全局快捷键管理（`src/main/voice/voice-shortcut.ts`）

- 仅在 `desktopSteeringEnabled === true` 且桌面自动化处于 `running` 或 `paused` 状态时动态注册全局快捷键（任务结束后立即 `globalShortcut.unregister`），**平时不占用系统全局热键**，避免与其他软件快捷键冲突。
- 若快捷键注册失败（被其他应用占用），在 HUD 和设置页给出明确提示，引导更换组合键。

---

### Phase 3：免手操作 VAD 持续监听 + 本地离线模型（P1，增强演进）

在 Phase 1/2 跑通并经过真实桌面任务压测后推进：

1. **桌面接管免手模式（Always-Listening VAD，借鉴 Freefall `voice.py`）**：
   - 在 HUD 麦克风菜单中支持切换「按键说话（默认）」与「免手持续监听（实验）」。
   - 前端 `AudioWorklet` 运行轻量能量 VAD（或 `silero-vad` WASM），检测到人声停顿后自动切片送 STT。
   - 引入 Freefall 同款 **“是否对 Ola 说话 + 意图是否完整”轻量门控（`addressed_to_agent` & `intent_complete`）**（复用 Ola 现有的 `fast-model-risk-decider` 快速模型通道，默认阈值 `0.7`；若门控失败则 **Fail-Closed 忽略**，宁可漏听也绝不把旁人聊天误当指令执行）。
2. **本地离线语音模型（On-Device STT，借鉴 Freefall `local_speech.py`）**：
   - 优先支持中文准确率更高的 **`SenseVoiceSmall`（sherpa-onnx）** 或 **`whisper-large-v3-turbo`（whisper.cpp）**，而非偏重英文的 `parakeet:v3`。
   - 设置页提供模型管理器：一键下载、进度条、SHA-256 完整性校验、磁盘占用查看与一键删除，存放在 `app.getPath('userData')/voice-models/`。

---

## 6. 新增与修改文件清单

### 新增文件
- `src/shared/voice.ts` — 语音配置、权限、转写、快通道与 HUD 快照共享类型
- `src/main/voice/wav-encoder.ts` — 16kHz Mono PCM -> WAV 编码与时长/体积校验
- `src/main/voice/stt-providers.ts` — OpenAI / Groq / OpenAI-Compatible / Gemini / Whisper-Local 适配器
- `src/main/voice/voice-command-router.ts` — 桌面接管本地快通道指令匹配与语义路由
- `src/main/voice/voice-shortcut.ts` — 桌面接管期间动态全局快捷键管理
- `src/main/voice/voice-service.ts` — 主进程语音核心服务与配置持久化
- `src/main/ipc/voice-handlers.ts` — `VOICE_*` IPC 处理器与安全校验
- `src/renderer/src/hooks/use-voice-recorder.ts` — 跨窗口复用麦克风采集、16kHz 重采样、音量电平与静音检测 Hook
- `src/renderer/src/components/chat/input-area/VoiceInputButton.tsx` — 聊天输入框麦克风按钮与波形组件
- `src/renderer/src/components/settings/VoiceSettingsPanel.tsx` — 语音与语音指挥设置面板
- `tests/main/voice-wav-encoder.test.ts` — WAV 编码与边界校验单测
- `tests/main/voice-stt-providers.test.ts` — STT 适配器与 Loopback SSRF 防护单测
- `tests/main/voice-command-router.test.ts` — 中英文快通道匹配与长句防误判单测

### 修改文件
- `build/entitlements.mac.plist` — 增加 `com.apple.security.device.audio-input`
- `src/shared/ipc/contract.ts` — 新增 `VOICE_*` IPC 通道常量
- `src/main/index.ts`（或主进程 IPC 启动引导文件）— 注册 `hydrateVoiceConfig()`、`registerVoiceHandlers()` 与退出清理
- `src/main/desktop-engine/hud-window.ts` — 微调 HUD 宽度并联动动态全局快捷键启停
- `src/renderer/src/components/chat/InputArea.tsx` — 接入 `VoiceInputButton` 与转写回填/发送逻辑
- `src/renderer/src/hooks/use-chat-actions.ts` — 监听 `IPC.VOICE_STEER_INJECT` 并桥接至 `promotePendingSessionMessageForImmediateDispatch`
- `src/renderer/src/components/desktop-hud/DesktopControlHud.tsx` — 增加 HUD 麦克风按钮、实时语音状态与识别回显
- `src/renderer/src/components/settings/settings-registry.ts` & `settings-panel-resolver.tsx` — 注册 `VoiceSettingsPanel`
- `src/renderer/src/locales/{zh,en}/{chat,settings}.json` — 补齐完整中英文文案

---

## 7. 多 Agent 并行执行编排与验收门禁

为避免文件冲突并加快交付，可将 Phase 1 + Phase 2 拆分为 **4 个并行/流水线工作流（Workstreams）**：

1. **Workstream A（契约与权限底座，串行前置）**：
   - 负责 `src/shared/voice.ts`、`src/shared/ipc/contract.ts`、`build/entitlements.mac.plist`。
   - 完成后解锁 B、C、D 三个工作流并行推进。
2. **Workstream B（主进程 Voice Core + STT + 路由 + 单测）**：
   - 负责 `src/main/voice/*`、`src/main/ipc/voice-handlers.ts`、主进程启动注册、`tests/main/voice-*.test.ts`。
3. **Workstream C（聊天语音输入 + 设置页 + 国际化）**：
   - 负责 `use-voice-recorder.ts`、`VoiceInputButton.tsx`、`InputArea.tsx`、`VoiceSettingsPanel.tsx`、`settings-registry.ts`、`settings-panel-resolver.tsx`、`locales/{zh,en}/*`。
4. **Workstream D（桌面 HUD 语音指挥 + 运行中 Steer 桥接）**：
   - 负责 `hud-window.ts`、`DesktopControlHud.tsx`、`use-chat-actions.ts` 的 `VOICE_STEER_INJECT` 监听桥接（依赖 C 产出的 `use-voice-recorder.ts` 接口）。

### 验收门禁（Definition of Done）

1. **自动化验证必须全绿**：
   - `npx vitest run tests/main/voice-wav-encoder.test.ts tests/main/voice-stt-providers.test.ts tests/main/voice-command-router.test.ts`
   - `npm run typecheck`
   - `npm run lint:ci`
   - `npm run build`
2. **核心回归与安全核查**：
   - `whisper-local` 传入非 loopback 地址（如局域网 IP 或公网域名）必须返回 `STT_LOOPBACK_REQUIRED` 并拒绝发出请求。
   - 长句包含关键词（如“帮我点一下停止录屏按钮”）不得误触发 `stop` 快通道，必须走语义 Steer。
   - 桌面接管运行中点击 HUD 麦克风或按全局快捷键，被控应用（如 Chrome）焦点不丢失，HUD 不出现在截图里。
   - 录音结束后立即释放 `MediaStreamTrack` 和 `AudioContext`。
