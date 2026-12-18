import { useCallback, useEffect, useState } from 'react'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import type {
  VoiceConfig,
  VoiceTtsEventPayload,
  VoiceTtsSpeakRequest,
  VoiceTtsSpeakResult
} from '../../../shared/voice'

export interface TtsSpeakOptions {
  id: string
  text: string
  speed?: number
  speakerId?: number
  source?: VoiceTtsSpeakRequest['source']
}

export interface UseTtsPlayerResult {
  isPlaying: boolean
  isLoading: boolean
  activeId: string | null
  speak: (options: TtsSpeakOptions) => Promise<VoiceTtsSpeakResult>
  stop: () => void
  playWavBytes: (wavBytes: Uint8Array, id?: string) => Promise<void>
}

interface PlaybackSnapshot {
  isPlaying: boolean
  isLoading: boolean
  activeId: string | null
}

interface QueuedAudioItem {
  id: string
  wavBytes: Uint8Array
  resolve: () => void
  reject: (err: unknown) => void
}

type SnapshotListener = (snapshot: PlaybackSnapshot) => void

let sharedAudioContext: AudioContext | null = null
let activeSourceNode: AudioBufferSourceNode | null = null
let playbackQueue: QueuedAudioItem[] = []
let isDrainingQueue = false
let playbackGeneration = 0
let currentSnapshot: PlaybackSnapshot = {
  isPlaying: false,
  isLoading: false,
  activeId: null
}

const snapshotListeners = new Set<SnapshotListener>()
let ipcSubscriberCount = 0
let ipcUnsubscribe: (() => void) | null = null

function emitSnapshot(next: Partial<PlaybackSnapshot>): void {
  currentSnapshot = { ...currentSnapshot, ...next }
  for (const listener of snapshotListeners) {
    listener(currentSnapshot)
  }
}

function getAudioContext(): AudioContext {
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    return sharedAudioContext
  }
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioCtx) {
    throw new Error('Web Audio API is not available in this environment')
  }
  sharedAudioContext = new AudioCtx()
  return sharedAudioContext
}

function toArrayBufferCopy(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function stopCurrentSource(): void {
  if (activeSourceNode) {
    try {
      activeSourceNode.onended = null
      activeSourceNode.stop()
      activeSourceNode.disconnect()
    } catch {
      // Ignore already-stopped source node
    }
    activeSourceNode = null
  }
}

function clearQueue(): void {
  const pending = playbackQueue
  playbackQueue = []
  for (const item of pending) {
    item.resolve()
  }
}

function stopLocalPlayback(): void {
  playbackGeneration += 1
  stopCurrentSource()
  clearQueue()
  isDrainingQueue = false
  emitSnapshot({ isPlaying: false, isLoading: false, activeId: null })
}

async function drainQueue(): Promise<void> {
  if (isDrainingQueue) return
  isDrainingQueue = true

  while (playbackQueue.length > 0) {
    const item = playbackQueue.shift()
    if (!item) break
    const gen = playbackGeneration

    try {
      const ctx = getAudioContext()
      if (ctx.state === 'suspended') {
        await ctx.resume()
      }
      if (gen !== playbackGeneration) {
        item.resolve()
        break
      }

      const audioBuffer = await ctx.decodeAudioData(toArrayBufferCopy(item.wavBytes))
      if (gen !== playbackGeneration) {
        item.resolve()
        break
      }

      emitSnapshot({ isPlaying: true, isLoading: false, activeId: item.id })

      await new Promise<void>((resolve) => {
        const source = ctx.createBufferSource()
        source.buffer = audioBuffer
        source.connect(ctx.destination)
        activeSourceNode = source

        source.onended = () => {
          if (activeSourceNode === source) {
            activeSourceNode = null
          }
          try {
            source.disconnect()
          } catch {
            // Ignore disconnect errors
          }
          resolve()
        }

        source.start(0)
      })

      item.resolve()
    } catch (err) {
      item.reject(err)
    }
  }

  isDrainingQueue = false
  if (playbackQueue.length === 0 && !activeSourceNode) {
    emitSnapshot({ isPlaying: false, isLoading: false, activeId: null })
  }
}

function enqueueWavBytes(wavBytes: Uint8Array, id: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    playbackQueue.push({ id, wavBytes, resolve, reject })
    void drainQueue()
  })
}

function playWavBytesImmediate(wavBytes: Uint8Array, id = 'tts-audio'): Promise<void> {
  stopLocalPlayback()
  return enqueueWavBytes(wavBytes, id)
}

function stopPlayback(): void {
  stopLocalPlayback()
  void ipcClient.invoke(IPC.VOICE_TTS_STOP).catch(() => {
    // Ignore stop errors if main process has no active synthesis
  })
}

async function speakText(options: TtsSpeakOptions): Promise<VoiceTtsSpeakResult> {
  const trimmed = options.text.trim()
  if (!trimmed) {
    return {
      ok: false,
      requestId: options.id,
      errorCode: 'TTS_EMPTY_TEXT',
      errorMessage: 'Text is empty'
    }
  }

  stopLocalPlayback()
  const gen = playbackGeneration
  emitSnapshot({ isPlaying: false, isLoading: true, activeId: options.id })

  try {
    const request: VoiceTtsSpeakRequest = {
      requestId: options.id,
      text: trimmed,
      speed: options.speed,
      speakerId: options.speakerId,
      source: options.source
    }
    const result = (await ipcClient.invoke(IPC.VOICE_TTS_SPEAK, request)) as VoiceTtsSpeakResult

    if (gen !== playbackGeneration) {
      return result
    }

    if (!result || !result.ok || !result.wavBytes || result.wavBytes.byteLength === 0) {
      emitSnapshot({ isPlaying: false, isLoading: false, activeId: null })
      return (
        result ?? {
          ok: false,
          requestId: options.id,
          errorCode: 'LOCAL_INFERENCE_FAILED',
          errorMessage: 'Empty TTS response'
        }
      )
    }

    const bytes =
      result.wavBytes instanceof Uint8Array ? result.wavBytes : new Uint8Array(result.wavBytes)
    await enqueueWavBytes(bytes, options.id)
    return result
  } catch (err) {
    if (gen === playbackGeneration) {
      emitSnapshot({ isPlaying: false, isLoading: false, activeId: null })
    }
    return {
      ok: false,
      requestId: options.id,
      errorCode: 'LOCAL_INFERENCE_FAILED',
      errorMessage: err instanceof Error ? err.message : String(err)
    }
  }
}

function attachTtsEventSubscription(): void {
  ipcSubscriberCount += 1
  if (ipcSubscriberCount > 1 || ipcUnsubscribe) return

  ipcUnsubscribe = ipcClient.on(IPC.VOICE_TTS_EVENT, (raw: unknown) => {
    if (!raw || typeof raw !== 'object') return
    const payload = raw as VoiceTtsEventPayload
    if (payload.type === 'stop') {
      stopLocalPlayback()
      return
    }
    if (payload.type === 'audio' && payload.wavBytes) {
      const bytes =
        payload.wavBytes instanceof Uint8Array ? payload.wavBytes : new Uint8Array(payload.wavBytes)
      if (bytes.byteLength === 0) return
      const id = payload.requestId ?? payload.source ?? 'tts-event'
      void enqueueWavBytes(bytes, id).catch(() => {
        // Ignore background playback decode failures
      })
    }
  })
}

function detachTtsEventSubscription(): void {
  ipcSubscriberCount = Math.max(0, ipcSubscriberCount - 1)
  if (ipcSubscriberCount === 0 && ipcUnsubscribe) {
    ipcUnsubscribe()
    ipcUnsubscribe = null
    if (!activeSourceNode && playbackQueue.length === 0 && sharedAudioContext) {
      void sharedAudioContext.close().catch(() => {
        // Ignore close errors
      })
      sharedAudioContext = null
    }
  }
}

export function useGlobalTtsListener(enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    attachTtsEventSubscription()
    return () => {
      detachTtsEventSubscription()
    }
  }, [enabled])
}

export function useTtsPlayer(): UseTtsPlayerResult {
  const [snapshot, setSnapshot] = useState<PlaybackSnapshot>(currentSnapshot)

  useEffect(() => {
    snapshotListeners.add(setSnapshot)
    setSnapshot(currentSnapshot)
    attachTtsEventSubscription()
    return () => {
      snapshotListeners.delete(setSnapshot)
      detachTtsEventSubscription()
    }
  }, [])

  const speak = useCallback((options: TtsSpeakOptions) => speakText(options), [])
  const stop = useCallback(() => stopPlayback(), [])
  const playWavBytes = useCallback(
    (wavBytes: Uint8Array, id?: string) => playWavBytesImmediate(wavBytes, id),
    []
  )

  return {
    isPlaying: snapshot.isPlaying,
    isLoading: snapshot.isLoading,
    activeId: snapshot.activeId,
    speak,
    stop,
    playWavBytes
  }
}

// --- Lightweight cached hook for checking whether TTS is enabled ---

let cachedTtsEnabled: boolean | null = null
let ttsConfigFetchPromise: Promise<void> | null = null
let ttsConfigSubCount = 0
let ttsConfigUnsubscribe: (() => void) | null = null
const ttsEnabledListeners = new Set<(enabled: boolean) => void>()

function updateCachedTtsEnabled(enabled: boolean): void {
  if (cachedTtsEnabled === enabled) return
  cachedTtsEnabled = enabled
  for (const listener of ttsEnabledListeners) {
    listener(enabled)
  }
}

function ensureTtsConfigLoaded(): void {
  if (cachedTtsEnabled !== null || ttsConfigFetchPromise) return
  ttsConfigFetchPromise = ipcClient
    .invoke(IPC.VOICE_CONFIG_GET)
    .then((raw) => {
      if (raw && typeof raw === 'object') {
        const cfg = raw as Partial<VoiceConfig>
        updateCachedTtsEnabled(Boolean(cfg.tts?.enabled && cfg.tts?.provider !== 'disabled'))
      } else {
        updateCachedTtsEnabled(false)
      }
    })
    .catch(() => {
      updateCachedTtsEnabled(false)
    })
    .finally(() => {
      ttsConfigFetchPromise = null
    })
}

export function useVoiceTtsEnabled(): boolean {
  const [enabled, setEnabled] = useState<boolean>(cachedTtsEnabled ?? false)

  useEffect(() => {
    ttsEnabledListeners.add(setEnabled)
    if (cachedTtsEnabled !== null) {
      setEnabled(cachedTtsEnabled)
    } else {
      ensureTtsConfigLoaded()
    }

    ttsConfigSubCount += 1
    if (ttsConfigSubCount === 1 && !ttsConfigUnsubscribe) {
      const offVoice = ipcClient.on(IPC.VOICE_STATE_CHANGED, (data: unknown) => {
        if (!data || typeof data !== 'object') return
        const payload = data as { config?: VoiceConfig }
        if (payload.config?.tts) {
          updateCachedTtsEnabled(
            Boolean(payload.config.tts.enabled && payload.config.tts.provider !== 'disabled')
          )
        }
      })
      const offSettings = ipcClient.on(IPC.SETTINGS_CHANGED, () => {
        cachedTtsEnabled = null
        ensureTtsConfigLoaded()
      })
      ttsConfigUnsubscribe = () => {
        offVoice()
        offSettings()
      }
    }

    return () => {
      ttsEnabledListeners.delete(setEnabled)
      ttsConfigSubCount = Math.max(0, ttsConfigSubCount - 1)
      if (ttsConfigSubCount === 0 && ttsConfigUnsubscribe) {
        ttsConfigUnsubscribe()
        ttsConfigUnsubscribe = null
      }
    }
  }, [])

  return enabled
}
