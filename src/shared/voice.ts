/**
 * Shared types and defaults for Ola Voice Input (Phase 1) and
 * Desktop Takeover Voice Steering (Phase 2), with Phase 3 extension points.
 */

export type VoiceSttProviderType =
  | 'openai'
  | 'groq'
  | 'openai-compatible'
  | 'gemini'
  | 'whisper-local'
  | 'local-sherpa'

export type VoiceTriggerMode = 'toggle' | 'hold' | 'vad'

export type VoiceSessionTarget = 'chat' | 'desktop-steer'

export type VoiceCaptureState = 'idle' | 'listening' | 'transcribing' | 'routing' | 'error'

export interface VoiceConfig {
  enabled: boolean
  provider: VoiceSttProviderType
  /** Reuse an existing Ola Provider ID if bound to a configured model provider */
  linkedProviderId: string | null
  /** Custom STT endpoint URL (used for openai-compatible or whisper-local) */
  customBaseUrl: string | null
  /** Custom API Key (stored in main process settings; redacted when sent to renderer) */
  customApiKey?: string | null
  /** Read-only indicator returned to renderer so plaintext API key is never exposed */
  hasCustomApiKey?: boolean
  /** STT model name, e.g. whisper-1 / whisper-large-v3-turbo / gemini-2.5-flash */
  model: string
  /** Language preference: auto | zh | en */
  language: 'auto' | 'zh' | 'en'
  /** Whether to auto-send after chat transcription (default false: insert into input box) */
  chatAutoSend: boolean
  /** Enable voice steering during desktop takeover */
  desktopSteeringEnabled: boolean
  /** Desktop takeover trigger mode (Phase 2 default toggle, Phase 3 supports vad/hold) */
  desktopTriggerMode: VoiceTriggerMode
  /** Global voice steering shortcut (Electron Accelerator format) */
  globalShortcut: string
  /** Silence auto-stop timeout in ms (default 2200ms, 0 = manual stop only) */
  silenceAutoStopMs: number
  /** Maximum single recording duration in ms (default 60000ms) */
  maxDurationMs: number
  /** Specific microphone device ID (null = system default) */
  inputDeviceId: string | null
  /** Read-only runtime indicator: true when global shortcut registration conflicted */
  shortcutConflict?: boolean
  /** Local offline ASR model ID (when provider === 'local-sherpa') */
  localAsrModelId: 'sense-voice-small-int8'
  /** Download mirror preference for local voice models */
  modelMirror: VoiceModelMirrorId
  /** Idle timeout in ms before unloading local ONNX models (default 300000 = 5 min) */
  localIdleUnloadMs: number
  /** Local/cloud TTS configuration */
  tts: VoiceTtsConfig
}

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
  /** Default speaker list (valid for TTS models only) */
  speakers?: Array<{ id: number; label: string; lang: 'zh' | 'en' | 'zh-en' }>
}

export interface LocalVoiceModelStatus {
  id: LocalVoiceModelId
  kind: LocalVoiceModelKind
  state: LocalVoiceModelInstallState
  installedVersion: string | null
  diskBytes: number
  /** 0..100 download progress */
  progressPercent: number
  downloadedBytes: number
  totalBytes: number
  errorMessage: string | null
}

export interface LocalVoiceModelsListResponse {
  runtimeAvailable: boolean
  runtimeError?: string | null
  modelsDir: string
  catalog: LocalVoiceModelCatalogItem[]
  statuses: Record<LocalVoiceModelId, LocalVoiceModelStatus>
}

export type VoiceTtsProviderType = 'local-sherpa' | 'openai' | 'openai-compatible' | 'disabled'

export interface VoiceTtsConfig {
  enabled: boolean
  provider: VoiceTtsProviderType
  /** Local TTS model ID */
  localModelId: 'kokoro-multi-lang-v1-int8' | 'vits-melo-tts-zh-en'
  /** Speaker ID corresponding to the selected TTS model */
  speakerId: number
  /** Speech rate 0.6 ~ 1.6, default 1.0 */
  speed: number
  /** Automatically announce key desktop takeover events (pause/done/error) */
  announceDesktopEvents: boolean
}

export const DEFAULT_VOICE_TTS_CONFIG: VoiceTtsConfig = {
  enabled: false,
  provider: 'local-sherpa',
  localModelId: 'kokoro-multi-lang-v1-int8',
  speakerId: 0,
  speed: 1.0,
  announceDesktopEvents: false
}

export interface VoiceTtsSpeakRequest {
  requestId?: string
  text: string
  /** Optional speed or speaker override */
  speed?: number
  speakerId?: number
  /** Source tag for cancellation or policy routing */
  source?: 'chat-message' | 'desktop-hud' | 'settings-test' | 'pet'
}

export interface VoiceTtsSpeakResult {
  ok: boolean
  requestId: string
  /** Synthesized 16-bit PCM WAV bytes (transferred via MessagePack binary) */
  wavBytes?: Uint8Array
  sampleRate?: number
  durationMs?: number
  errorCode?: VoiceErrorCode
  errorMessage?: string
}

export interface VoiceTtsEventPayload {
  type: 'audio' | 'stop'
  requestId?: string
  source?: VoiceTtsSpeakRequest['source']
  wavBytes?: Uint8Array
  sampleRate?: number
  durationMs?: number
  text?: string
}

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  enabled: true,
  provider: 'openai',
  linkedProviderId: null,
  customBaseUrl: null,
  customApiKey: null,
  hasCustomApiKey: false,
  model: 'whisper-1',
  language: 'auto',
  chatAutoSend: false,
  desktopSteeringEnabled: true,
  desktopTriggerMode: 'toggle',
  globalShortcut: 'Alt+Shift+V',
  silenceAutoStopMs: 2200,
  maxDurationMs: 60000,
  inputDeviceId: null,
  localAsrModelId: 'sense-voice-small-int8',
  modelMirror: 'auto',
  localIdleUnloadMs: 300000,
  tts: { ...DEFAULT_VOICE_TTS_CONFIG }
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
  /** Optional language override */
  language?: 'auto' | 'zh' | 'en'
  /** Desktop takeover context (used for prompt hints and routing) */
  context?: {
    workspaceId?: string
    sessionId?: string
    activeApp?: string | null
    currentAction?: string | null
  }
}

export type VoiceFastCommand = 'pause' | 'resume' | 'stop' | 'focus-main'

export type VoiceErrorCode =
  | 'VOICE_DISABLED'
  | 'MIC_PERMISSION_DENIED'
  | 'AUDIO_TOO_SHORT'
  | 'STT_AUTH_ERROR'
  | 'STT_NETWORK_ERROR'
  | 'STT_LOOPBACK_REQUIRED'
  | 'STT_EMPTY_RESULT'
  | 'STT_UNKNOWN_ERROR'
  | 'LOCAL_RUNTIME_UNAVAILABLE'
  | 'LOCAL_MODEL_NOT_INSTALLED'
  | 'LOCAL_INFERENCE_FAILED'
  | 'TTS_DISABLED'
  | 'TTS_EMPTY_TEXT'

export interface VoiceTranscribeResult {
  ok: boolean
  text: string
  durationMs: number
  provider: VoiceSttProviderType
  /** If target === 'desktop-steer' and matched local fast-path, returns the command */
  fastCommand?: VoiceFastCommand | null
  /** Whether the fast-path action was already executed locally in main process */
  executedLocally?: boolean
  errorCode?: VoiceErrorCode
  errorMessage?: string
}

export interface VoiceHudStateSnapshot {
  captureState: VoiceCaptureState
  /** 0..1 real-time microphone volume level (for HUD/input waveform rendering) */
  level: number
  /** Most recent transcribed text (shown in HUD for 3-4 seconds before fading) */
  lastTranscript: string | null
  /** Most recent fast-path command tag */
  lastFastCommand: VoiceFastCommand | null
  lastError: string | null
  /** Whether global shortcut registration failed (e.g. conflict with another app) */
  shortcutConflict?: boolean
  /** Latest sanitized public voice config for hot-sync across windows */
  config?: VoiceConfig
  updatedAt: number
}

export const DEFAULT_VOICE_HUD_STATE_SNAPSHOT: VoiceHudStateSnapshot = {
  captureState: 'idle',
  level: 0,
  lastTranscript: null,
  lastFastCommand: null,
  lastError: null,
  shortcutConflict: false,
  updatedAt: 0
}

export interface VoiceHudTriggerPayload {
  action: 'toggle' | 'start' | 'stop'
  source: 'shortcut' | 'hud'
}

export interface VoiceSteerInjectPayload {
  workspaceId: string
  runId: string | null
  text: string
  source: 'voice-hud'
  timestamp: number
}

export interface VoiceTestConnectionResult {
  ok: boolean
  provider: VoiceSttProviderType
  latencyMs?: number
  errorCode?: VoiceErrorCode
  errorMessage?: string
}
