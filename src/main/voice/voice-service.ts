import { BrowserWindow, systemPreferences } from 'electron'
import { IPC } from '../../shared/ipc/contract'
import { createLogger } from '../../shared/logger'
import {
  DEFAULT_VOICE_CONFIG,
  DEFAULT_VOICE_TTS_CONFIG,
  type VoiceConfig,
  type VoiceModelMirrorId,
  type VoicePermissionStatus,
  type VoiceSteerInjectPayload,
  type VoiceSttProviderType,
  type VoiceTestConnectionResult,
  type VoiceTranscribeRequest,
  type VoiceTranscribeResult,
  type VoiceTriggerMode,
  type VoiceTtsConfig,
  type VoiceTtsProviderType
} from '../../shared/voice'
import { getDesktopEngineService } from '../desktop-engine/engine'
import { getDesktopHudController } from '../desktop-engine/hud-window'
import { readSettings, setSettingsValue } from '../ipc/settings-handlers'
import { desktopRuntime } from '../runtime/desktop-runtime'
import { getRegisteredWindowWorkspace, safeSendMessagePackToWindow } from '../window-ipc'
import { getLocalVoiceWorkerHost } from './local-voice-worker-host'
import { SttError, testSttConnection, transcribeAudioWithProvider } from './stt-providers'
import { getTtsService } from './tts-service'
import { matchVoiceFastCommand } from './voice-command-router'
import { getVoiceShortcutManager } from './voice-shortcut'
import { DEFAULT_SAMPLE_RATE, encodePcmToWav, WavEncodeError } from './wav-encoder'

const VOICE_CONFIG_SETTINGS_KEY = 'voiceConfig'
const log = createLogger('voice-service')

const VALID_PROVIDERS = new Set<VoiceSttProviderType>([
  'openai',
  'groq',
  'openai-compatible',
  'gemini',
  'whisper-local',
  'local-sherpa'
])

const VALID_TRIGGER_MODES = new Set<VoiceTriggerMode>(['toggle', 'hold', 'vad'])
const VALID_MODEL_MIRRORS = new Set<VoiceModelMirrorId>(['auto', 'official', 'cn-mirror'])
const VALID_TTS_PROVIDERS = new Set<VoiceTtsProviderType>([
  'local-sherpa',
  'openai',
  'openai-compatible',
  'disabled'
])

function sanitizeVoiceTtsConfigPatch(raw: unknown): Partial<VoiceTtsConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const input = raw as Record<string, unknown>
  const patch: Partial<VoiceTtsConfig> = {}

  if (typeof input.enabled === 'boolean') {
    patch.enabled = input.enabled
  }
  if (
    typeof input.provider === 'string' &&
    VALID_TTS_PROVIDERS.has(input.provider as VoiceTtsProviderType)
  ) {
    patch.provider = input.provider as VoiceTtsProviderType
  }
  if (
    input.localModelId === 'kokoro-multi-lang-v1-int8' ||
    input.localModelId === 'vits-melo-tts-zh-en'
  ) {
    patch.localModelId = input.localModelId
  }
  if (
    typeof input.speakerId === 'number' &&
    Number.isFinite(input.speakerId) &&
    input.speakerId >= 0 &&
    input.speakerId <= 1024
  ) {
    patch.speakerId = Math.round(input.speakerId)
  }
  if (typeof input.speed === 'number' && Number.isFinite(input.speed)) {
    patch.speed = Math.round(Math.max(0.6, Math.min(1.6, input.speed)) * 100) / 100
  }
  if (typeof input.announceDesktopEvents === 'boolean') {
    patch.announceDesktopEvents = input.announceDesktopEvents
  }

  return patch
}

function sanitizeVoiceConfigPatch(raw: unknown): Partial<VoiceConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const input = raw as Record<string, unknown>
  const patch: Partial<VoiceConfig> = {}

  if (typeof input.enabled === 'boolean') {
    patch.enabled = input.enabled
  }
  if (
    typeof input.provider === 'string' &&
    VALID_PROVIDERS.has(input.provider as VoiceSttProviderType)
  ) {
    patch.provider = input.provider as VoiceSttProviderType
  }
  if (input.linkedProviderId === null || typeof input.linkedProviderId === 'string') {
    patch.linkedProviderId =
      typeof input.linkedProviderId === 'string' && input.linkedProviderId.trim()
        ? input.linkedProviderId.trim().slice(0, 128)
        : null
  }
  if (input.customBaseUrl === null || typeof input.customBaseUrl === 'string') {
    patch.customBaseUrl =
      typeof input.customBaseUrl === 'string' && input.customBaseUrl.trim()
        ? input.customBaseUrl.trim().slice(0, 512)
        : null
  }
  if (input.customApiKey === null || typeof input.customApiKey === 'string') {
    patch.customApiKey =
      typeof input.customApiKey === 'string' && input.customApiKey.trim()
        ? input.customApiKey.trim().slice(0, 512)
        : null
  }
  if (typeof input.model === 'string' && input.model.trim()) {
    patch.model = input.model.trim().slice(0, 128)
  }
  if (input.language === 'auto' || input.language === 'zh' || input.language === 'en') {
    patch.language = input.language
  }
  if (typeof input.chatAutoSend === 'boolean') {
    patch.chatAutoSend = input.chatAutoSend
  }
  if (typeof input.desktopSteeringEnabled === 'boolean') {
    patch.desktopSteeringEnabled = input.desktopSteeringEnabled
  }
  if (
    typeof input.desktopTriggerMode === 'string' &&
    VALID_TRIGGER_MODES.has(input.desktopTriggerMode as VoiceTriggerMode)
  ) {
    patch.desktopTriggerMode = input.desktopTriggerMode as VoiceTriggerMode
  }
  if (typeof input.globalShortcut === 'string') {
    patch.globalShortcut = input.globalShortcut.trim().slice(0, 64)
  }
  if (
    typeof input.silenceAutoStopMs === 'number' &&
    Number.isFinite(input.silenceAutoStopMs) &&
    input.silenceAutoStopMs >= 0 &&
    input.silenceAutoStopMs <= 30000
  ) {
    patch.silenceAutoStopMs = Math.round(input.silenceAutoStopMs)
  }
  if (
    typeof input.maxDurationMs === 'number' &&
    Number.isFinite(input.maxDurationMs) &&
    input.maxDurationMs >= 5000 &&
    input.maxDurationMs <= 300000
  ) {
    patch.maxDurationMs = Math.round(input.maxDurationMs)
  }
  if (input.inputDeviceId === null || typeof input.inputDeviceId === 'string') {
    patch.inputDeviceId =
      typeof input.inputDeviceId === 'string' && input.inputDeviceId.trim()
        ? input.inputDeviceId.trim().slice(0, 256)
        : null
  }
  if (input.localAsrModelId === 'sense-voice-small-int8') {
    patch.localAsrModelId = input.localAsrModelId
  }
  if (
    typeof input.modelMirror === 'string' &&
    VALID_MODEL_MIRRORS.has(input.modelMirror as VoiceModelMirrorId)
  ) {
    patch.modelMirror = input.modelMirror as VoiceModelMirrorId
  }
  if (
    typeof input.localIdleUnloadMs === 'number' &&
    Number.isFinite(input.localIdleUnloadMs) &&
    input.localIdleUnloadMs >= 0 &&
    input.localIdleUnloadMs <= 3_600_000
  ) {
    patch.localIdleUnloadMs = Math.round(input.localIdleUnloadMs)
  }
  if (input.tts && typeof input.tts === 'object' && !Array.isArray(input.tts)) {
    const ttsPatch = sanitizeVoiceTtsConfigPatch(input.tts)
    if (Object.keys(ttsPatch).length > 0) {
      patch.tts = ttsPatch as VoiceTtsConfig
    }
  }

  return patch
}

export class VoiceService {
  private config: VoiceConfig = { ...DEFAULT_VOICE_CONFIG }

  hydrateConfig(): void {
    try {
      const raw = readSettings()[VOICE_CONFIG_SETTINGS_KEY]
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const patch = sanitizeVoiceConfigPatch(raw)
        this.config = {
          ...DEFAULT_VOICE_CONFIG,
          ...patch,
          tts: {
            ...DEFAULT_VOICE_TTS_CONFIG,
            ...(patch.tts ?? {})
          },
          hasCustomApiKey: Boolean(patch.customApiKey)
        }
        getLocalVoiceWorkerHost().setIdleUnloadMs(this.config.localIdleUnloadMs)
      }
    } catch (error) {
      log.warn('Failed to hydrate voice config from settings', { error })
    }
  }

  getInternalConfig(): VoiceConfig {
    return {
      ...this.config,
      tts: { ...this.config.tts }
    }
  }

  getPublicConfig(): VoiceConfig {
    return {
      ...this.config,
      tts: { ...this.config.tts },
      customApiKey: null,
      hasCustomApiKey: Boolean(this.config.customApiKey),
      shortcutConflict: getVoiceShortcutManager().getHasConflict()
    }
  }

  private broadcastState(): void {
    const publicConfig = this.getPublicConfig()
    const payload = {
      captureState: 'idle' as const,
      level: 0,
      lastTranscript: null,
      lastFastCommand: null,
      lastError: null,
      shortcutConflict: Boolean(publicConfig.shortcutConflict),
      config: publicConfig,
      updatedAt: Date.now()
    }
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          safeSendMessagePackToWindow(win, IPC.VOICE_STATE_CHANGED, payload)
        }
      }
    } catch (error) {
      log.warn('Failed to broadcast voice state update', { error })
    }
  }

  updateConfig(rawPatch: unknown): VoiceConfig {
    const patch = sanitizeVoiceConfigPatch(rawPatch)
    const nextCustomApiKey =
      patch.customApiKey === undefined ? (this.config.customApiKey ?? null) : patch.customApiKey

    this.config = {
      ...this.config,
      ...patch,
      tts: {
        ...this.config.tts,
        ...(patch.tts ?? {})
      },
      customApiKey: nextCustomApiKey,
      hasCustomApiKey: Boolean(nextCustomApiKey)
    }

    void setSettingsValue(VOICE_CONFIG_SETTINGS_KEY, this.config).catch((error) => {
      log.warn('Failed to persist voice config', { error })
    })

    getLocalVoiceWorkerHost().setIdleUnloadMs(this.config.localIdleUnloadMs)
    getVoiceShortcutManager().syncConfig(this.config)
    this.broadcastState()
    return this.getPublicConfig()
  }

  syncDesktopTakeoverState(active: boolean): void {
    const prevConflict = getVoiceShortcutManager().getHasConflict()
    getVoiceShortcutManager().syncState(active, this.config)
    if (getVoiceShortcutManager().getHasConflict() !== prevConflict) {
      this.broadcastState()
    }
  }

  checkPermission(): VoicePermissionStatus {
    if (process.platform === 'darwin') {
      try {
        const status = systemPreferences.getMediaAccessStatus('microphone')
        if (
          status === 'granted' ||
          status === 'denied' ||
          status === 'restricted' ||
          status === 'not-determined'
        ) {
          return { platform: process.platform, microphone: status }
        }
        return { platform: process.platform, microphone: 'unknown' }
      } catch {
        return { platform: process.platform, microphone: 'unknown' }
      }
    }
    return { platform: process.platform, microphone: 'granted' }
  }

  async requestPermission(): Promise<VoicePermissionStatus> {
    if (process.platform === 'darwin') {
      try {
        const granted = await systemPreferences.askForMediaAccess('microphone')
        return {
          platform: process.platform,
          microphone: granted ? 'granted' : 'denied'
        }
      } catch {
        return { platform: process.platform, microphone: 'unknown' }
      }
    }
    return { platform: process.platform, microphone: 'granted' }
  }

  async testConnection(): Promise<VoiceTestConnectionResult> {
    return testSttConnection(this.config)
  }

  async transcribe(req: VoiceTranscribeRequest): Promise<VoiceTranscribeResult> {
    if (!this.config.enabled) {
      return {
        ok: false,
        text: '',
        durationMs: 0,
        provider: this.config.provider,
        errorCode: 'VOICE_DISABLED',
        errorMessage: 'Voice input is disabled'
      }
    }

    let wavBytes: Uint8Array
    let pcmBytes: Uint8Array
    let sampleRate: number
    let durationMs: number
    try {
      pcmBytes =
        req.pcmBytes instanceof Uint8Array ? req.pcmBytes : new Uint8Array(req.pcmBytes ?? [])
      sampleRate =
        typeof req.sampleRate === 'number' && req.sampleRate > 0
          ? req.sampleRate
          : DEFAULT_SAMPLE_RATE
      const encoded = encodePcmToWav(pcmBytes, sampleRate)
      wavBytes = encoded.wavBytes
      durationMs = encoded.durationMs
    } catch (error) {
      if (error instanceof WavEncodeError) {
        return {
          ok: false,
          text: '',
          durationMs: 0,
          provider: this.config.provider,
          errorCode: error.code,
          errorMessage: error.message
        }
      }
      return {
        ok: false,
        text: '',
        durationMs: 0,
        provider: this.config.provider,
        errorCode: 'STT_UNKNOWN_ERROR',
        errorMessage: error instanceof Error ? error.message : String(error)
      }
    }

    let text: string
    try {
      text = await transcribeAudioWithProvider({
        wavBytes,
        pcmBytes,
        sampleRate,
        config: this.config,
        language: req.language
      })
    } catch (error) {
      if (error instanceof SttError) {
        return {
          ok: false,
          text: '',
          durationMs,
          provider: this.config.provider,
          errorCode: error.code,
          errorMessage: error.message
        }
      }
      return {
        ok: false,
        text: '',
        durationMs,
        provider: this.config.provider,
        errorCode: 'STT_UNKNOWN_ERROR',
        errorMessage: error instanceof Error ? error.message : String(error)
      }
    }

    const trimmedText = text.trim()
    if (!trimmedText) {
      return {
        ok: false,
        text: '',
        durationMs,
        provider: this.config.provider,
        errorCode: 'STT_EMPTY_RESULT',
        errorMessage: 'Empty transcription result'
      }
    }

    if (req.target === 'desktop-steer') {
      return this.handleDesktopSteerTranscript(trimmedText, durationMs, req)
    }

    return {
      ok: true,
      text: trimmedText,
      durationMs,
      provider: this.config.provider,
      fastCommand: null,
      executedLocally: false
    }
  }

  private async handleDesktopSteerTranscript(
    text: string,
    durationMs: number,
    req: VoiceTranscribeRequest
  ): Promise<VoiceTranscribeResult> {
    const engine = getDesktopEngineService()
    const fastCommand = matchVoiceFastCommand(text, 'desktop-steer')

    if (fastCommand) {
      if (fastCommand === 'stop') {
        const snap = engine.getHudSnapshot()
        engine.stopExecution('voice stop')
        if (snap.activeRunId && snap.activeWorkspaceId) {
          try {
            await desktopRuntime.request('run.cancel', {
              workspaceId: snap.activeWorkspaceId,
              runId: snap.activeRunId
            })
          } catch (error) {
            log.warn('Failed to cancel active TS Runtime run on voice stop', {
              runId: snap.activeRunId,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        }
      } else if (fastCommand === 'pause') {
        engine.pauseForUser('voice pause')
      } else if (fastCommand === 'resume') {
        engine.resumeFromUserPause()
      } else if (fastCommand === 'focus-main') {
        getDesktopHudController().focusMainWindow()
      }

      return {
        ok: true,
        text,
        durationMs,
        provider: this.config.provider,
        fastCommand,
        executedLocally: true
      }
    }

    // Semantic Steer: deliver to the active workspace's main window without focusing it
    const snap = engine.getHudSnapshot()
    const workspaceId = snap.activeWorkspaceId ?? req.context?.workspaceId ?? ''
    const runId = snap.activeRunId ?? null
    const hudWin = getDesktopHudController().getWindow()

    const candidateWindows = BrowserWindow.getAllWindows().filter(
      (win) => !win.isDestroyed() && win !== hudWin
    )
    const targetWindow =
      (workspaceId
        ? candidateWindows.find((win) => getRegisteredWindowWorkspace(win) === workspaceId)
        : undefined) ?? candidateWindows[0]

    if (targetWindow) {
      const payload: VoiceSteerInjectPayload = {
        workspaceId,
        runId,
        text,
        source: 'voice-hud',
        timestamp: Date.now()
      }
      safeSendMessagePackToWindow(targetWindow, IPC.VOICE_STEER_INJECT, payload)
    } else {
      log.warn('No target window found for voice semantic steer injection', { workspaceId, runId })
    }

    return {
      ok: true,
      text,
      durationMs,
      provider: this.config.provider,
      fastCommand: null,
      executedLocally: false
    }
  }

  dispose(): void {
    getVoiceShortcutManager().dispose()
    getTtsService().dispose()
    void getLocalVoiceWorkerHost().dispose()
  }
}

let singleton: VoiceService | null = null

export function getVoiceService(): VoiceService {
  if (!singleton) {
    singleton = new VoiceService()
  }
  return singleton
}
