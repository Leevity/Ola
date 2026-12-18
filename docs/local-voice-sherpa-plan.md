# Ola 全端本地语音（sherpa-onnx ASR + TTS）详细落地方案

> **目标仓库**：`/Volumes/WorkDisk/vibecoding/Ola`  
> **前置基础**：`docs/voice-input-and-desktop-steering-plan.md`（Phase 1 语音输入 + Phase 2 桌面接管语音指挥已落地）  
> **适用平台**：macOS（arm64 / x64）、Windows（x64）、Linux（x64 / arm64）全端统一，纯 CPU 实时运行，不依赖系统私有语音 API 或独立显卡  
> **状态**：设计定稿，待多 Agent 分阶段实施

---

## 1. 背景与目标

Ola 已完成基于云端 API 与本地 `whisper-local` HTTP 服务的语音输入与桌面接管语音指挥闭环。为满足**无 API Key、离线隐私、全端行为一致**的本地语音需求，本方案引入 **`sherpa-onnx` 全端统一本地语音底座**，一套引擎同时支撑：

1. **全端本地离线 ASR（语音转文字）**：默认集成 **`SenseVoiceSmall`（int8 量化，约 228 MB）**，中英混说、粤语、日韩与自动标点准确率显著优于同体积 Whisper，纯 CPU 下 10 秒音频约 0.2~0.5 秒出字。直接作为新的 `provider: 'local-sherpa'` 接入现有 `stt-providers.ts`，聊天输入框听写与桌面接管 HUD 语音指挥零改造无缝复用。
2. **全端本地离线 TTS（文字转语音）**：默认集成 **`Kokoro-82M`（中英多语 int8 量化，约 85~120 MB）**，可选 **`VITS-MeloTTS-zh_en`（约 160 MB）**，支持纯 CPU 实时合成自然人声。新增统一 `TtsService`：
   - 支持聊天消息一键朗读（AssistantMessage 操作栏）；
   - 支持桌面接管关键状态语音播报（可选开关：已暂停、已恢复、任务完成、遇到异常）；
   - 支持作为桌宠 `pet:tts` 的离线后端（无需配置云端 TTS Key）。
3. **内置轻量模型管理器与按需下载**：安装包不内置模型权重（避免 dmg / exe / AppImage 体积膨胀），模型统一按需下载到 `~/.ola/voice-models/`（遵循 `olaDataRoot()` 约定），支持国内镜像源切换、断点续传、SHA-256 完整性校验、Zip-Slip 路径防穿越解压与一键清理。
4. **预留本地 VAD（`silero_vad.onnx`，约 2 MB）**：与 ASR/TTS 共用同一套 `sherpa-onnx` Worker 架构，为后续全端“免手持续监听”模式铺平底座。

---

## 2. 架构设计原则与安全不变量

1. **全端统一，零平台分支**：ASR 推理、TTS 合成、音频播放（Renderer `AudioContext` 解码 PCM/WAV）、模型管理全部采用跨平台实现，macOS / Windows / Linux 行为完全一致。
2. **主进程永不阻塞（Worker 隔离 + 懒加载 + 空闲自动释放）**：
   - 所有 ONNX 模型加载与推理运行在独立的 Node `worker_threads` / `utilityProcess`（`local-voice-worker`）中，严禁在 Electron Main 主线程执行同步推理，防止卡死 UI 或桌面自动化心跳。
   - **热驻留 + 空闲释放**：首次调用时懒加载模型并常驻内存（后续识别 0.2s 级响应）；连续空闲超过 `idleUnloadMs`（默认 5 分钟）自动释放模型句柄回收内存，退出应用时强制销毁 Worker。
3. **下载与解压安全（满足 Ola `verify:network-download-safety`）**：
   - 下载必须使用可信白名单源（官方源 / 国内镜像源枚举，不接受前端传入任意 URL）；
   - 先写入 `.part` 临时文件，下载完成后强制校验 **SHA-256**，校验失败立即删除临时文件并报错；
   - 解压 tar.bz2 / zip 时必须逐条校验目标路径在 `modelDir` 内部（防 `../` 路径穿越与符号链接逃逸），全部解压完成后原子 rename 到最终版本目录。
4. **安装包体积与构建兼容性**：
   - `package.json` 中 `npmRebuild: false`，使用 N-API 预编译的 `sherpa-onnx-node`（通过动态 `require` 按需加载，打包时如未安装或缺失原生二进制也不阻塞主程序启动与单元测试，向前端返回明确的 `LOCAL_RUNTIME_UNAVAILABLE` 状态引导）。
   - 在 `electron-builder.yml` 的 `asarUnpack` 中声明解包 `local-voice-worker` 与 `sherpa-onnx-*` 原生库，防止 asar 内无法加载 `.node` / `.dylib` / `.dll` / `.so`。
5. **焦点安全与隐私**：本地 TTS 播报与 ASR 推理全程在后台完成，桌面接管期间播报状态提示绝不聚焦 Ola 主窗口；所有本地音频仅在内存/临时缓冲区处理，不落盘、不外发。
6. **MessagePack IPC 强制对齐**：所有新增 `VOICE_LOCAL_*` 和 `VOICE_TTS_*` 通道必须同步注册到 `src/shared/ipc/contract.ts` 与 `src/renderer/src/lib/ipc/messagepack-channel-routing.ts`（invoke 与 event 两侧缺一不可）。

---

## 3. 总体架构与数据流

```mermaid
flowchart LR
  subgraph UI["渲染层（全平台统一）"]
    Chat["InputArea / AssistantMessage<br/>(听写 + 消息朗读)"]
    Hud["DesktopControlHud<br/>(语音指挥 + 状态播报)"]
    Settings["VoiceSettingsPanel<br/>(模型下载 / 镜像 / 音色试听)"]
    Player["useTtsPlayer Hook<br/>(Web AudioContext 队列播放)"]
  end

  subgraph Main["主进程 (src/main/voice/)"]
    VoiceSvc["VoiceService<br/>(STT Router -> local-sherpa)"]
    TtsSvc["TtsService<br/>(TTS 调度 / 取消 / 播报策略)"]
    ModelMgr["VoiceModelManager<br/>(清单 / 镜像 / 断点下载 / SHA256)"]
    WorkerHost["LocalVoiceWorkerHost<br/>(进程守护 / 超时重启 / 空闲卸载)"]
  end

  subgraph Worker["独立推理进程 (local-voice-worker)"]
    SherpaASR["sherpa-onnx OfflineRecognizer<br/>(SenseVoiceSmall int8)"]
    SherpaTTS["sherpa-onnx OfflineTts<br/>(Kokoro-82M / MeloTTS)"]
  end

  Chat -->|VOICE_TRANSCRIBE| VoiceSvc
  Hud -->|VOICE_TRANSCRIBE target=desktop-steer| VoiceSvc
  VoiceSvc -->|provider=local-sherpa| WorkerHost --> SherpaASR
  Chat -->|VOICE_TTS_SPEAK| TtsSvc
  Hud -.->|接管状态事件| TtsSvc
  TtsSvc --> WorkerHost --> SherpaTTS
  WorkerHost -->|16-bit PCM / WAV| TtsSvc -->|VOICE_TTS_AUDIO| Player
  Settings -->|VOICE_MODEL_*| ModelMgr -->|下载进度广播| Settings
```

---

## 4. 数据模型与 IPC 契约扩展

### 4.1 共享类型扩展：`src/shared/voice.ts`

1. 扩展 `VoiceSttProviderType`：新增 `'local-sherpa'`。
2. 扩展 `VoiceErrorCode`：新增 `'LOCAL_RUNTIME_UNAVAILABLE' | 'LOCAL_MODEL_NOT_INSTALLED' | 'LOCAL_INFERENCE_FAILED' | 'TTS_DISABLED' | 'TTS_EMPTY_TEXT'`。
3. 新增本地模型与 TTS 类型：

```ts
export type LocalVoiceModelKind = 'asr' | 'tts' | 'vad'

export type LocalVoiceModelId =
  | 'sense-voice-small-int8'
  | 'kokoro-multi-lang-v1-int8'
  | 'vits-melo-tts-zh-en'
  | 'silero-vad'

export type VoiceModelMirrorId = 'auto' | 'official' | 'cn-mirror'

export type LocalVoiceModelInstallState =
  | 'not-installed'
  | 'downloading'
  | 'verifying'
  | 'extracting'
  | 'installed'
  | 'error'

export interface LocalVoiceModelCatalogItem {
  id: LocalVoiceModelId
  kind: LocalVoiceModelKind
  name: string
  description: string
  languages: string[]
  sizeBytes: number
  recommended: boolean
  /** 默认音色列表（仅 TTS 模型有效） */
  speakers?: Array<{ id: number; label: string; lang: 'zh' | 'en' | 'zh-en' }>
}

export interface LocalVoiceModelStatus {
  id: LocalVoiceModelId
  kind: LocalVoiceModelKind
  state: LocalVoiceModelInstallState
  installedVersion: string | null
  diskBytes: number
  /** 0..100 下载进度 */
  progressPercent: number
  downloadedBytes: number
  totalBytes: number
  errorMessage: string | null
}

export type VoiceTtsProviderType = 'local-sherpa' | 'openai' | 'openai-compatible' | 'disabled'

export interface VoiceTtsConfig {
  enabled: boolean
  provider: VoiceTtsProviderType
  /** 本地 TTS 选用的模型 ID */
  localModelId: 'kokoro-multi-lang-v1-int8' | 'vits-melo-tts-zh-en'
  /** 说话人 ID（对应模型的 speaker id） */
  speakerId: number
  /** 语速 0.6 ~ 1.6，默认 1.0 */
  speed: number
  /** 桌面接管关键节点（暂停/完成/异常）是否自动语音播报 */
  announceDesktopEvents: boolean
}

export interface VoiceTtsSpeakRequest {
  requestId?: string
  text: string
  /** 可选覆盖语速或说话人 */
  speed?: number
  speakerId?: number
  /** 来源标签，便于取消或策略控制 */
  source?: 'chat-message' | 'desktop-hud' | 'settings-test' | 'pet'
}

export interface VoiceTtsSpeakResult {
  ok: boolean
  requestId: string
  /** 合成出的 16-bit PCM WAV 字节（经 MessagePack 二进制直传） */
  wavBytes?: Uint8Array
  sampleRate?: number
  durationMs?: number
  errorCode?: VoiceErrorCode
  errorMessage?: string
}
```

4. 在 `VoiceConfig` 中新增：
   - `localAsrModelId: 'sense-voice-small-int8'`
   - `modelMirror: VoiceModelMirrorId`（默认 `'auto'`）
   - `localIdleUnloadMs: number`（默认 `300000`，即 5 分钟）
   - `tts: VoiceTtsConfig`

### 4.2 IPC 契约与 MessagePack 路由同步

在 `src/shared/ipc/contract.ts` 新增，并**同步写入** `src/renderer/src/lib/ipc/messagepack-channel-routing.ts`：

- **Invoke 通道（`MESSAGEPACK_INVOKE_CHANNELS`）**：
  - `VOICE_LOCAL_MODELS_LIST: 'voice:local:models:list'` — 返回模型目录 + 各模型安装状态 + 运行时可用性
  - `VOICE_LOCAL_MODEL_DOWNLOAD: 'voice:local:model:download'` — 启动指定模型下载（支持传入 mirror）
  - `VOICE_LOCAL_MODEL_CANCEL: 'voice:local:model:cancel'` — 取消正在进行的下载并清理 `.part`
  - `VOICE_LOCAL_MODEL_DELETE: 'voice:local:model:delete'` — 卸载并删除模型文件（先通知 Worker 释放句柄）
  - `VOICE_TTS_SPEAK: 'voice:tts:speak'` — 合成并返回 WAV 音频（或触发流式片段）
  - `VOICE_TTS_STOP: 'voice:tts:stop'` — 取消当前进行中的 TTS 合成任务
- **Event 通道（`MESSAGEPACK_EVENT_CHANNELS`）**：
  - `VOICE_LOCAL_MODEL_PROGRESS: 'voice:local:model:progress'` — 广播模型下载/校验/解压进度（节流 150ms）
  - `VOICE_TTS_EVENT: 'voice:tts:event'` — 桌面接管自动语音播报时，主进程向渲染层推送待播放音频或停止指令

---

## 5. 核心模块详细设计

### 5.1 模型清单与安全下载管理器（`src/main/voice/voice-model-manager.ts`）

- **存储路径**：`${olaDataRoot()}/voice-models/<modelId>/`，写入 `manifest.json` 记录版本、校验和与文件清单。
- **静态白名单清单（`src/main/voice/local-model-registry.ts`）**：
  - 内置经过验证的模型元数据（文件名、预期大小、SHA-256、官方源路径与国内镜像路径、必需模型文件列表如 `model.int8.onnx`、`tokens.txt`、`voices.bin`）。
  - 仅允许从清单中的 `LocalVoiceModelId` 下载，前端不可传入任意 URL。
- **安全下载与解压流水线**：
  1. 校验目标目录权限与磁盘空间；
  2. 流式下载至 `<modelId>.archive.part`，支持 `Range` 断点续传与 `AbortController` 取消；
  3. 节流（150ms）通过 `safeSendMessagePackToWindow` 广播 `VOICE_LOCAL_MODEL_PROGRESS`；
  4. 计算完整文件 SHA-256，与清单比对不符则立即删除 `.part` 并返回校验失败；
  5. 解压到 `<modelId>.staging/`，**严格校验每个归档条目的规范化路径必须位于 staging 目录内且禁止符号链接**；
  6. 校验必需 ONNX/词表文件均存在后，原子替换到 `<modelId>/`。

### 5.2 独立推理 Worker 与宿主守护（`src/main/voice/local-voice-worker.ts` + `local-voice-worker-host.ts`）

- **进程隔离**：通过 Node `worker_threads`（或 Electron `utilityProcess.fork`）启动独立推理 Worker，主进程与 Worker 之间采用带 `requestId` 的消息协议：
  - `asr:transcribe`（传入 `Float32Array` 或 `Int16Array` 16kHz Mono PCM + `modelDir` + `language`）-> 返回 `{ text, elapsedMs }`
  - `tts:synthesize`（传入 `text` + `modelDir` + `speakerId` + `speed`）-> 返回 `{ samples: Float32Array, sampleRate }`
  - `runtime:unload`（释放指定或全部模型实例）
  - `runtime:health`（检测 `sherpa-onnx-node` 是否可加载及当前常驻模型列表）
- **热缓存与自动释放**：
  - Worker 内缓存最近一次加载的 `OfflineRecognizer`（ASR）与 `OfflineTts`（TTS）实例；
  - 宿主 `LocalVoiceWorkerHost` 维护空闲定时器（默认 5 分钟无推理请求即发送 `runtime:unload` 或优雅终止 Worker 释放几百 MB 内存）；
  - 单次推理超时保护（ASR 30s、TTS 45s），超时或 Worker 异常崩溃时自动清理 pending Promise 并标记重建，绝不拖垮主进程。
- **文本切分优化（针对本地 TTS 长文本）**：
  - 合成前在 `tts-service.ts` 对文本做轻度清洗（去除 Markdown 符号、代码块替换为简短提示如“已省略代码块”），并按中文/英文句末标点（`。！？.!?\n`）拆分为短句（每段 ≤ 120 字）依次合成并拼接为单段 WAV（或逐句推送），避免长文本一次性推理延迟过高或显存/内存峰值过大。

### 5.3 本地 ASR 与现有 `VoiceService` 融合

- 修改 `src/main/voice/stt-providers.ts`：
  - 当 `config.provider === 'local-sherpa'` 时：
    1. 检查本地模型（`config.localAsrModelId`）是否已安装，未安装返回 `SttError('LOCAL_MODEL_NOT_INSTALLED', ...)`；
    2. 调用 `getLocalVoiceWorkerHost().transcribePcm16(pcmBytes, sampleRate, modelDir, language)`；
    3. 返回清洗后的转写文本。
  - `testSttConnection()` 对 `local-sherpa` 执行本地健康检查：验证运行时可用 + 模型文件完整，无需联网即可返回 `{ ok: true, latencyMs }`。
- 前端录音（`use-voice-recorder.ts`）、聊天听写（`VoiceInputButton.tsx`）、桌面 HUD 语音指挥（`DesktopControlHud.tsx`）与快通道（`voice-command-router.ts`）**自动支持本地离线 ASR**。

### 5.4 全端本地 TTS 服务与播放层

- **主进程 `src/main/voice/tts-service.ts`**：
  - 统一入口 `speak(req: VoiceTtsSpeakRequest): Promise<VoiceTtsSpeakResult>` 与 `stop(requestId?)`；
  - 支持 `provider: 'local-sherpa'`（走 `LocalVoiceWorkerHost` + `wav-encoder.ts` 封装 16-bit WAV）以及复用现有云端 OpenAI `/audio/speech`；
  - **桌面接管状态播报联动**：监听 `DesktopEngineService` 关键状态变更（仅当 `config.tts.enabled && config.tts.announceDesktopEvents` 为 true 时），在「语音暂停」「任务完成」「需要人工审批」时合成简短提示音并通过 `IPC.VOICE_TTS_EVENT` 推送到主窗口播放（**不抢焦点**）。
- **渲染层播放 Hook（`src/renderer/src/hooks/use-tts-player.ts`）**：
  - 封装跨平台 Web `AudioContext.decodeAudioData()` 播放 `Uint8Array` WAV 音频；
  - 支持播放队列、一键打断（`stop()`）、播放中状态指示（`speakingMessageId`），在组件卸载时安全释放 `AudioContext`；
  - 自动监听 `IPC.VOICE_TTS_EVENT` 播放桌面接管状态提示音。
- **聊天消息朗读按钮**：
  - 在 `AssistantActionBar.tsx` 增加朗读/停止按钮（`Volume2` / `Square`），仅在 `tts.enabled` 时显示，点击后调用 `IPC.VOICE_TTS_SPEAK` 朗读该条回复。

### 5.5 设置页本地模型管理与 TTS 配置（`VoiceSettingsPanel.tsx`）

在现有 `VoiceSettingsPanel.tsx` 中新增两个清晰区块：
1. **本地离线模型管理卡片**：
   - 下载镜像源切换（自动 / 国内镜像 / 官方源）；
   - 模型列表（`SenseVoiceSmall` ASR、`Kokoro-82M` TTS、`VITS-MeloTTS` TTS），逐项展示体积、语言标签、安装状态、实时下载进度条、取消按钮与一键删除按钮；
   - 当用户选择 `provider: 'local-sherpa'` 且尚未下载 ASR 模型时，内联展示“一键下载 SenseVoiceSmall (~228MB)”引导按钮。
2. **语音播报（TTS）设置卡片**：
   - TTS 总开关、引擎选择（本地离线 `sherpa-onnx` / 云端 OpenAI）、音色下拉、语速滑块（0.6x~1.6x）；
   - 「桌面接管状态语音播报」开关；
   - **「试听一句」按钮**（本地合成中英混读测试句并立即播放）。

---

## 6. 新增与修改文件清单

### 新增文件
- `src/main/voice/local-model-registry.ts` — 模型白名单清单、镜像源解析与 SHA-256/必需文件定义
- `src/main/voice/voice-model-manager.ts` — 断点续传下载、SHA-256 校验、防路径穿越解压、状态查询与清理
- `src/main/voice/local-voice-worker.ts` — 独立 `sherpa-onnx` ASR/TTS 推理 Worker（含热缓存与卸载）
- `src/main/voice/local-voice-worker-host.ts` — Worker 生命周期管理、超时保护与空闲自动释放
- `src/main/voice/tts-service.ts` — 全端统一 TTS 调度、Markdown 文本清洗分句与桌面接管播报联动
- `src/renderer/src/hooks/use-tts-player.ts` — 跨平台 Web Audio 播放队列与打断控制 Hook
- `tests/main/voice-model-manager.test.ts` — 镜像选择、SHA-256 校验失败回滚、Zip-Slip 路径穿越拦截单测
- `tests/main/voice-tts-service.test.ts` — Markdown 清洗分句、本地/云端路由、取消与错误码单测
- `tests/main/voice-local-worker-host.test.ts` — Worker 懒加载、空闲卸载与超时恢复单测

### 修改文件
- `src/shared/voice.ts` — 扩展 `'local-sherpa'`、本地模型与 TTS 类型及默认值
- `src/shared/ipc/contract.ts` — 新增 `VOICE_LOCAL_*` 与 `VOICE_TTS_*` 通道常量
- `src/renderer/src/lib/ipc/messagepack-channel-routing.ts` — **同步注册**所有新增 invoke/event 通道
- `src/main/voice/stt-providers.ts` — 接入 `'local-sherpa'` 本地 ASR 适配器与本地连接自检
- `src/main/voice/voice-service.ts` — 持久化 `localAsrModelId`、`modelMirror`、`localIdleUnloadMs` 与 `tts` 配置，应用退出时释放 Worker
- `src/main/ipc/voice-handlers.ts` — 注册模型管理与 TTS 相关 IPC Handler
- `src/renderer/src/components/settings/VoiceSettingsPanel.tsx` — 新增本地模型管理卡片与 TTS 配置/试听卡片
- `src/renderer/src/components/chat/assistant-message/AssistantActionBar.tsx` — 新增消息朗读/停止按钮
- `src/renderer/src/locales/{zh,en}/{settings,chat}.json` — 补齐完整中英文文案
- `electron.vite.config.ts` & `electron-builder.yml` — 配置 `local-voice-worker` 构建入口与 `asarUnpack`

---

## 7. 多 Agent 并行执行编排与验收门禁

拆分为 **4 个工作流（Workstreams）**，零文件写冲突：

1. **Workstream A（契约、IPC 与构建配置，串行前置）**：
   - `src/shared/voice.ts`、`src/shared/ipc/contract.ts`、`src/renderer/src/lib/ipc/messagepack-channel-routing.ts`、`electron.vite.config.ts`、`electron-builder.yml`。
2. **Workstream B（本地模型管理 + 安全下载/解压 + 单测，A 完成后启动）**：
   - `src/main/voice/local-model-registry.ts`、`src/main/voice/voice-model-manager.ts`、`tests/main/voice-model-manager.test.ts`。
3. **Workstream C（`sherpa-onnx` Worker + 本地 ASR 接入 + TTS 服务 + IPC + 单测，A/B 接口就绪后启动）**：
   - `src/main/voice/local-voice-worker.ts`、`src/main/voice/local-voice-worker-host.ts`、`src/main/voice/tts-service.ts`、`src/main/voice/stt-providers.ts`、`src/main/voice/voice-service.ts`、`src/main/ipc/voice-handlers.ts`、`tests/main/voice-tts-service.test.ts`、`tests/main/voice-local-worker-host.test.ts`。
4. **Workstream D（前端播放 Hook + 聊天朗读 + 设置页模型管理与 TTS 试听 + 国际化，A 完成后并行启动）**：
   - `src/renderer/src/hooks/use-tts-player.ts`、`src/renderer/src/components/settings/VoiceSettingsPanel.tsx`、`src/renderer/src/components/chat/assistant-message/AssistantActionBar.tsx`、`src/renderer/src/locales/{zh,en}/{settings,chat}.json`。

### 验收门禁（Definition of Done）
1. **自动化验证全绿**：
   - `npx vitest run tests/main/voice-*.test.ts tests/runtime/desktop-engine/hud-window.test.ts`
   - `npm run typecheck`
   - `npm run lint:ci`
   - `npm run build`
2. **安全与回归专项核查**：
   - 确认所有新增 `voice:local:*` 与 `voice:tts:*` 通道均已同步写入 `messagepack-channel-routing.ts`；
   - 单测覆盖 SHA-256 不匹配删除 `.part`、路径穿越（`../`）归档条目被拒绝、缺失模型返回 `LOCAL_MODEL_NOT_INSTALLED`；
   - 未安装 `sherpa-onnx-node` 原生包时，整个应用、单测与构建均不崩溃，并返回 `LOCAL_RUNTIME_UNAVAILABLE`。
