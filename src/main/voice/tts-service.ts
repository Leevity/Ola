import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import { IPC } from '../../shared/ipc/contract'
import { createLogger } from '../../shared/logger'
import {
  DEFAULT_VOICE_CONFIG,
  type VoiceConfig,
  type VoiceTtsEventPayload,
  type VoiceTtsSpeakRequest,
  type VoiceTtsSpeakResult
} from '../../shared/voice'
import { getDesktopEngineService } from '../desktop-engine/engine'
import { getDesktopHudController } from '../desktop-engine/hud-window'
import { readSettings } from '../ipc/settings-handlers'
import { safeSendMessagePackToWindow } from '../window-ipc'
import {
  getLocalVoiceWorkerHost,
  LocalVoiceWorkerError,
  type LocalVoiceWorkerHost
} from './local-voice-worker-host'
import { resolveSttCredentials } from './stt-providers'
import { getVoiceModelManager, type VoiceModelManager } from './voice-model-manager'

const log = createLogger('tts-service')

const WAV_HEADER_BYTES = 44

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

export function encodeFloat32SamplesToWav(
  samples: Float32Array,
  sampleRate: number
): { wavBytes: Uint8Array; durationMs: number } {
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 24000
  const dataSize = samples.length * 2
  const wavBytes = new Uint8Array(WAV_HEADER_BYTES + dataSize)
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, safeRate, true)
  view.setUint32(28, safeRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)

  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
    view.setInt16(WAV_HEADER_BYTES + i * 2, int16, true)
  }

  const durationMs = Math.round((samples.length / safeRate) * 1000)
  return { wavBytes, durationMs }
}

export function cleanTextForTts(raw: string): string {
  if (!raw || typeof raw !== 'string') return ''

  let text = raw
  // Replace fenced code blocks with a short spoken placeholder
  text = text.replace(/```[\s\S]*?```/g, ' code omitted ')
  // Remove markdown images ![alt](url) -> alt
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  // Unwrap inline code `foo` -> foo
  text = text.replace(/`([^`]+)`/g, '$1')
  // Strip headings, blockquotes, list markers
  text = text.replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/gm, '')
  // Strip emphasis/strikethrough markers
  text = text.replace(/(\*\*|__|~~|\*|_)/g, '')
  // Strip simple HTML tags
  text = text.replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim()

  return text
}

export function splitTextForTts(text: string, maxChunkLen = 120): string[] {
  const normalized = text.trim()
  if (!normalized) return []
  const limit = Math.max(16, Math.floor(maxChunkLen))

  // Split into sentence-like segments keeping terminal punctuation attached
  const rawSegments = normalized
    .split(/(?<=[。！？.!?\n])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  const chunks: string[] = []
  let current = ''

  const pushCurrent = (): void => {
    if (current.trim()) {
      chunks.push(current.trim())
      current = ''
    }
  }

  for (const segment of rawSegments) {
    if (segment.length <= limit) {
      if (!current) {
        current = segment
      } else if (current.length + 1 + segment.length <= limit) {
        current = `${current} ${segment}`
      } else {
        pushCurrent()
        current = segment
      }
      continue
    }

    pushCurrent()
    // Long sentence: split on clause punctuation first, then hard-slice if needed
    const subParts = segment
      .split(/(?<=[，,；;：:])/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0)

    for (const part of subParts) {
      if (part.length <= limit) {
        if (!current) {
          current = part
        } else if (current.length + 1 + part.length <= limit) {
          current = `${current} ${part}`
        } else {
          pushCurrent()
          current = part
        }
      } else {
        pushCurrent()
        for (let i = 0; i < part.length; i += limit) {
          const slice = part.slice(i, i + limit).trim()
          if (slice) chunks.push(slice)
        }
      }
    }
  }

  pushCurrent()
  return chunks
}

function concatFloat32Arrays(arrays: Float32Array[]): Float32Array {
  let totalLength = 0
  for (const arr of arrays) {
    totalLength += arr.length
  }
  const merged = new Float32Array(totalLength)
  let offset = 0
  for (const arr of arrays) {
    merged.set(arr, offset)
    offset += arr.length
  }
  return merged
}

export type DesktopAnnouncementKind = 'paused' | 'stopped' | 'completed'

const DESKTOP_ANNOUNCEMENT_TEXT: Record<'zh' | 'en', Record<DesktopAnnouncementKind, string>> = {
  zh: {
    paused: '桌面接管已暂停。',
    stopped: '桌面接管已停止。',
    completed: '桌面接管已完成。'
  },
  en: {
    paused: 'Desktop takeover paused.',
    stopped: 'Desktop takeover stopped.',
    completed: 'Desktop takeover completed.'
  }
}

function readSafeAppLanguage(): string {
  try {
    const raw = readSettings().language
    return typeof raw === 'string' ? raw : ''
  } catch {
    return ''
  }
}

export function resolveDesktopAnnouncementText(
  kind: DesktopAnnouncementKind,
  config: VoiceConfig,
  appLanguage = ''
): string {
  let locale: 'zh' | 'en' = 'en'
  if (config.language === 'zh') {
    locale = 'zh'
  } else if (config.language === 'en') {
    locale = 'en'
  } else if (appLanguage.toLowerCase().startsWith('zh')) {
    locale = 'zh'
  } else if (
    config.tts?.localModelId === 'kokoro-multi-lang-v1-int8' &&
    (config.tts?.speakerId ?? 0) >= 45
  ) {
    locale = 'zh'
  }
  return DESKTOP_ANNOUNCEMENT_TEXT[locale][kind]
}

export interface TtsServiceDependencies {
  getConfig?: () => VoiceConfig
  getAppLanguage?: () => string
  modelManager?: Pick<VoiceModelManager, 'isModelInstalled' | 'getModelDir'>
  workerHost?: Pick<LocalVoiceWorkerHost, 'synthesize'>
  fetchImpl?: typeof fetch
}

export class TtsService {
  private readonly getConfigFn: () => VoiceConfig
  private readonly getAppLanguageFn: () => string
  private readonly modelManager: Pick<VoiceModelManager, 'isModelInstalled' | 'getModelDir'>
  private readonly workerHost: Pick<LocalVoiceWorkerHost, 'synthesize'>
  private readonly fetchImpl: typeof fetch

  private readonly activeRequests = new Map<string, AbortController>()
  private desktopAnnouncementsAttached = false
  private desktopListeners: Array<{ event: string; handler: (...args: unknown[]) => void }> = []

  constructor(deps: TtsServiceDependencies = {}) {
    this.getConfigFn = deps.getConfig ?? (() => DEFAULT_VOICE_CONFIG)
    this.getAppLanguageFn = deps.getAppLanguage ?? readSafeAppLanguage
    this.modelManager = deps.modelManager ?? getVoiceModelManager()
    this.workerHost = deps.workerHost ?? getLocalVoiceWorkerHost()
    this.fetchImpl = deps.fetchImpl ?? fetch
  }

  async speak(req: VoiceTtsSpeakRequest): Promise<VoiceTtsSpeakResult> {
    const requestId = req.requestId?.trim() || randomUUID()
    const config = this.getConfigFn()
    const ttsConfig = config.tts

    if (!ttsConfig?.enabled || ttsConfig.provider === 'disabled') {
      return {
        ok: false,
        requestId,
        errorCode: 'TTS_DISABLED',
        errorMessage: 'Text-to-speech is disabled'
      }
    }

    const cleanedText = cleanTextForTts(req.text)
    if (!cleanedText) {
      return {
        ok: false,
        requestId,
        errorCode: 'TTS_EMPTY_TEXT',
        errorMessage: 'No speakable text after cleaning'
      }
    }

    const speed = Math.max(0.6, Math.min(1.6, req.speed ?? ttsConfig.speed ?? 1.0))
    const speakerId = Number.isFinite(req.speakerId)
      ? (req.speakerId as number)
      : (ttsConfig.speakerId ?? 0)

    const controller = new AbortController()
    this.activeRequests.set(requestId, controller)

    try {
      if (ttsConfig.provider === 'local-sherpa') {
        const modelId = ttsConfig.localModelId || 'kokoro-multi-lang-v1-int8'
        if (!this.modelManager.isModelInstalled(modelId)) {
          return {
            ok: false,
            requestId,
            errorCode: 'LOCAL_MODEL_NOT_INSTALLED',
            errorMessage: `Local TTS model "${modelId}" is not installed`
          }
        }

        const modelDir = this.modelManager.getModelDir(modelId)
        const chunks = splitTextForTts(cleanedText, 120)
        const sampleParts: Float32Array[] = []
        let sampleRate = 24000

        for (const chunk of chunks) {
          if (controller.signal.aborted) {
            return {
              ok: false,
              requestId,
              errorCode: 'LOCAL_INFERENCE_FAILED',
              errorMessage: 'TTS request cancelled'
            }
          }

          const synthesized = await this.workerHost.synthesize({
            text: chunk,
            modelDir,
            modelId,
            speakerId,
            speed
          })

          if (controller.signal.aborted) {
            return {
              ok: false,
              requestId,
              errorCode: 'LOCAL_INFERENCE_FAILED',
              errorMessage: 'TTS request cancelled'
            }
          }

          sampleRate = synthesized.sampleRate || sampleRate
          sampleParts.push(synthesized.samples)
        }

        const merged = concatFloat32Arrays(sampleParts)
        const { wavBytes, durationMs } = encodeFloat32SamplesToWav(merged, sampleRate)
        return {
          ok: true,
          requestId,
          wavBytes,
          sampleRate,
          durationMs
        }
      }

      if (ttsConfig.provider === 'openai' || ttsConfig.provider === 'openai-compatible') {
        const { baseUrl, apiKey } = await resolveSttCredentials(config)
        if (!baseUrl) {
          return {
            ok: false,
            requestId,
            errorCode: 'STT_NETWORK_ERROR',
            errorMessage: 'Missing base URL for cloud TTS provider'
          }
        }
        if (!apiKey) {
          return {
            ok: false,
            requestId,
            errorCode: 'STT_AUTH_ERROR',
            errorMessage: 'API key is required for cloud TTS provider'
          }
        }

        const response = await this.fetchImpl(`${baseUrl}/audio/speech`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: 'tts-1',
            voice: 'alloy',
            input: cleanedText,
            speed,
            response_format: 'wav'
          }),
          signal: controller.signal
        })

        if (!response.ok) {
          const bodyText = await response.text().catch(() => '')
          const errorCode =
            response.status === 401 || response.status === 403
              ? 'STT_AUTH_ERROR'
              : 'STT_NETWORK_ERROR'
          return {
            ok: false,
            requestId,
            errorCode,
            errorMessage: `TTS request failed (${response.status}): ${bodyText.slice(0, 200)}`
          }
        }

        const wavBytes = new Uint8Array(await response.arrayBuffer())
        return {
          ok: true,
          requestId,
          wavBytes,
          sampleRate: 24000,
          durationMs: 0
        }
      }

      return {
        ok: false,
        requestId,
        errorCode: 'TTS_DISABLED',
        errorMessage: `Unsupported TTS provider: ${String(ttsConfig.provider)}`
      }
    } catch (error) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          requestId,
          errorCode: 'LOCAL_INFERENCE_FAILED',
          errorMessage: 'TTS request cancelled'
        }
      }
      if (error instanceof LocalVoiceWorkerError) {
        return {
          ok: false,
          requestId,
          errorCode: error.code,
          errorMessage: error.message
        }
      }
      return {
        ok: false,
        requestId,
        errorCode: 'LOCAL_INFERENCE_FAILED',
        errorMessage: error instanceof Error ? error.message : String(error)
      }
    } finally {
      if (this.activeRequests.get(requestId) === controller) {
        this.activeRequests.delete(requestId)
      }
    }
  }

  stop(requestId?: string): { ok: boolean; stoppedIds: string[] } {
    const stoppedIds: string[] = []
    if (requestId) {
      const controller = this.activeRequests.get(requestId)
      if (controller) {
        controller.abort()
        this.activeRequests.delete(requestId)
        stoppedIds.push(requestId)
      }
    } else {
      for (const [id, controller] of this.activeRequests.entries()) {
        controller.abort()
        stoppedIds.push(id)
      }
      this.activeRequests.clear()
    }
    return { ok: true, stoppedIds }
  }

  private async announceDesktopEvent(text: string): Promise<void> {
    const config = this.getConfigFn()
    if (!config.tts?.enabled || !config.tts.announceDesktopEvents) return

    const result = await this.speak({
      text,
      source: 'desktop-hud'
    })
    if (!result.ok || !result.wavBytes) return

    try {
      const hudWin = getDesktopHudController().getWindow()
      const targetWindow = BrowserWindow.getAllWindows().find(
        (win) => !win.isDestroyed() && win !== hudWin
      )
      if (!targetWindow) return

      const payload: VoiceTtsEventPayload = {
        type: 'audio',
        requestId: result.requestId,
        source: 'desktop-hud',
        wavBytes: result.wavBytes,
        sampleRate: result.sampleRate,
        durationMs: result.durationMs,
        text
      }
      // Security invariant: push audio event without ever calling win.focus()
      safeSendMessagePackToWindow(targetWindow, IPC.VOICE_TTS_EVENT, payload)
    } catch (error) {
      log.warn('Failed to push desktop TTS announcement to window', { error })
    }
  }

  attachDesktopEngineAnnouncements(): void {
    if (this.desktopAnnouncementsAttached) return
    this.desktopAnnouncementsAttached = true

    try {
      const engine = getDesktopEngineService()

      const announce = (kind: DesktopAnnouncementKind): void => {
        const config = this.getConfigFn()
        const text = resolveDesktopAnnouncementText(kind, config, this.getAppLanguageFn())
        void this.announceDesktopEvent(text)
      }
      const onPaused = (): void => {
        announce('paused')
      }
      const onEmergencyStop = (): void => {
        announce('stopped')
      }
      const onSessionEnded = (): void => {
        announce('completed')
      }

      engine.on('paused-for-user', onPaused)
      engine.on('emergency-stop', onEmergencyStop)
      engine.on('hud-session-ended', onSessionEnded)

      this.desktopListeners = [
        { event: 'paused-for-user', handler: onPaused },
        { event: 'emergency-stop', handler: onEmergencyStop },
        { event: 'hud-session-ended', handler: onSessionEnded }
      ]
    } catch (error) {
      log.warn('Failed to attach desktop engine TTS announcements', { error })
    }
  }

  dispose(): void {
    this.stop()
    if (this.desktopAnnouncementsAttached) {
      try {
        const engine = getDesktopEngineService()
        for (const { event, handler } of this.desktopListeners) {
          engine.off(event, handler)
        }
      } catch {
        // ignore
      }
      this.desktopListeners = []
      this.desktopAnnouncementsAttached = false
    }
  }
}

let singletonTtsService: TtsService | null = null

export function getTtsService(getConfig?: () => VoiceConfig): TtsService {
  if (!singletonTtsService) {
    singletonTtsService = new TtsService({ getConfig })
  }
  return singletonTtsService
}

export function resetTtsServiceForTests(): void {
  if (singletonTtsService) {
    singletonTtsService.dispose()
    singletonTtsService = null
  }
}
