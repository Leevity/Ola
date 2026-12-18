import { useCallback, useEffect, useRef, useState } from 'react'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import type {
  VoiceCaptureState,
  VoiceSessionTarget,
  VoiceTranscribeRequest,
  VoiceTranscribeResult
} from '../../../shared/voice'

const TARGET_SAMPLE_RATE = 16000
const SPEECH_RMS_THRESHOLD = 0.015
const DEFAULT_SILENCE_AUTO_STOP_MS = 2200
const DEFAULT_MAX_DURATION_MS = 60000

export interface UseVoiceRecorderOptions {
  target: VoiceSessionTarget
  language?: 'auto' | 'zh' | 'en'
  silenceAutoStopMs?: number
  maxDurationMs?: number
  inputDeviceId?: string | null
  context?: VoiceTranscribeRequest['context']
  onResult?: (result: VoiceTranscribeResult) => void
  onError?: (code: string, message: string) => void
}

export interface UseVoiceRecorderResult {
  state: VoiceCaptureState
  level: number
  elapsedMs: number
  error: string | null
  start: () => Promise<void>
  stop: () => Promise<VoiceTranscribeResult | null>
  cancel: () => void
  toggle: () => Promise<void>
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i]
    sumSq += s * s
  }
  const rms = Math.sqrt(sumSq / samples.length)
  // Scale slightly so normal speech fills 0..1 visibly
  return Math.min(1, rms * 3.5)
}

function downsampleTo16kInt16(input: Float32Array, inputSampleRate: number): Int16Array {
  if (input.length === 0) return new Int16Array(0)
  if (inputSampleRate <= 0) return new Int16Array(0)

  const ratio = inputSampleRate / TARGET_SAMPLE_RATE
  const outputLength = Math.max(1, Math.floor(input.length / ratio))
  const output = new Int16Array(outputLength)

  for (let i = 0; i < outputLength; i += 1) {
    const srcIndex = i * ratio
    const index0 = Math.floor(srcIndex)
    const index1 = Math.min(index0 + 1, input.length - 1)
    const frac = srcIndex - index0
    const sample = input[index0] * (1 - frac) + input[index1] * frac
    const clamped = Math.max(-1, Math.min(1, sample))
    output[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
  }

  return output
}

function concatInt16ChunksToLeBytes(chunks: Int16Array[]): Uint8Array {
  let totalSamples = 0
  for (const chunk of chunks) {
    totalSamples += chunk.length
  }
  const buffer = new ArrayBuffer(totalSamples * 2)
  const view = new DataView(buffer)
  let offset = 0
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      view.setInt16(offset, chunk[i], true)
      offset += 2
    }
  }
  return new Uint8Array(buffer)
}

export function useVoiceRecorder(options: UseVoiceRecorderOptions): UseVoiceRecorderResult {
  const [state, setState] = useState<VoiceCaptureState>('idle')
  const [level, setLevel] = useState(0)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const stateRef = useRef<VoiceCaptureState>('idle')
  const optionsRef = useRef(options)
  optionsRef.current = options

  const streamRef = useRef<MediaStream | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const processorNodeRef = useRef<ScriptProcessorNode | null>(null)
  const chunksRef = useRef<Int16Array[]>([])
  const startedAtRef = useRef<number>(0)
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const hasDetectedSpeechRef = useRef(false)
  const lastSpeechAtRef = useRef<number>(0)
  const autoStoppingRef = useRef(false)
  const mountedRef = useRef(true)

  const updateState = useCallback((next: VoiceCaptureState) => {
    stateRef.current = next
    if (mountedRef.current) {
      setState(next)
    }
  }, [])

  const cleanupAudio = useCallback(() => {
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current)
      elapsedTimerRef.current = null
    }

    if (processorNodeRef.current) {
      processorNodeRef.current.onaudioprocess = null
      try {
        processorNodeRef.current.disconnect()
      } catch {
        // Ignore disconnect errors on already-closed graph
      }
      processorNodeRef.current = null
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect()
      } catch {
        // Ignore disconnect errors
      }
      sourceNodeRef.current = null
    }

    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop()
        } catch {
          // Ignore track stop errors
        }
      }
      streamRef.current = null
    }

    if (audioContextRef.current) {
      const ctx = audioContextRef.current
      audioContextRef.current = null
      void ctx.close().catch(() => {})
    }

    hasDetectedSpeechRef.current = false
    lastSpeechAtRef.current = 0
    autoStoppingRef.current = false

    if (mountedRef.current) {
      setLevel(0)
    }
  }, [])

  const stop = useCallback(async (): Promise<VoiceTranscribeResult | null> => {
    if (stateRef.current !== 'listening') return null

    const recordedChunks = chunksRef.current
    chunksRef.current = []
    cleanupAudio()
    updateState('transcribing')

    const pcmBytes = concatInt16ChunksToLeBytes(recordedChunks)
    const { target, language, context, onResult, onError } = optionsRef.current

    const request: VoiceTranscribeRequest = {
      pcmBytes,
      sampleRate: TARGET_SAMPLE_RATE,
      target,
      language,
      context
    }

    try {
      const result = (await ipcClient.invoke(
        IPC.VOICE_TRANSCRIBE,
        request
      )) as VoiceTranscribeResult
      if (!result || typeof result !== 'object') {
        const msg = 'Invalid transcription response'
        if (mountedRef.current) setError(msg)
        updateState('error')
        onError?.('STT_UNKNOWN_ERROR', msg)
        return null
      }

      if (result.ok) {
        if (mountedRef.current) {
          setError(null)
          setElapsedMs(0)
        }
        updateState('idle')
        onResult?.(result)
        return result
      }

      const code = result.errorCode ?? 'STT_UNKNOWN_ERROR'
      const msg = result.errorMessage ?? code
      if (mountedRef.current) setError(msg)
      updateState('error')
      onError?.(code, msg)
      return result
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (mountedRef.current) setError(msg)
      updateState('error')
      onError?.('STT_UNKNOWN_ERROR', msg)
      return null
    }
  }, [cleanupAudio, updateState])

  const cancel = useCallback(() => {
    chunksRef.current = []
    cleanupAudio()
    if (mountedRef.current) {
      setElapsedMs(0)
      setError(null)
    }
    updateState('idle')
  }, [cleanupAudio, updateState])

  const start = useCallback(async (): Promise<void> => {
    if (stateRef.current === 'listening' || stateRef.current === 'transcribing') return

    const { inputDeviceId, onError } = optionsRef.current
    if (mountedRef.current) {
      setError(null)
      setElapsedMs(0)
      setLevel(0)
    }
    chunksRef.current = []
    hasDetectedSpeechRef.current = false
    lastSpeechAtRef.current = 0
    autoStoppingRef.current = false

    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = 'Microphone capture is not available in this environment'
      if (mountedRef.current) setError(msg)
      updateState('error')
      onError?.('MIC_PERMISSION_DENIED', msg)
      return
    }

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: inputDeviceId ? { exact: inputDeviceId } : undefined,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
    } catch (err) {
      const errName = err instanceof Error ? err.name : ''
      const msg = err instanceof Error ? err.message : String(err)
      const isDenied =
        errName === 'NotAllowedError' ||
        errName === 'PermissionDeniedError' ||
        /permission|denied|not allowed/i.test(msg)
      const code = isDenied ? 'MIC_PERMISSION_DENIED' : 'STT_UNKNOWN_ERROR'
      if (mountedRef.current) setError(msg)
      updateState('error')
      onError?.(code, msg)
      return
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const audioContext = new AudioCtx()
      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }

      const sourceNode = audioContext.createMediaStreamSource(stream)
      const processorNode = audioContext.createScriptProcessor(4096, 1, 1)

      streamRef.current = stream
      audioContextRef.current = audioContext
      sourceNodeRef.current = sourceNode
      processorNodeRef.current = processorNode
      startedAtRef.current = performance.now()

      processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
        if (stateRef.current !== 'listening') return
        const inputData = event.inputBuffer.getChannelData(0)
        const rms = computeRms(inputData)
        if (mountedRef.current) {
          setLevel(rms)
        }

        const downsampled = downsampleTo16kInt16(inputData, audioContext.sampleRate)
        if (downsampled.length > 0) {
          chunksRef.current.push(downsampled)
        }

        const now = performance.now()
        if (rms >= SPEECH_RMS_THRESHOLD) {
          hasDetectedSpeechRef.current = true
          lastSpeechAtRef.current = now
        } else {
          const silenceLimit = optionsRef.current.silenceAutoStopMs ?? DEFAULT_SILENCE_AUTO_STOP_MS
          if (
            silenceLimit > 0 &&
            hasDetectedSpeechRef.current &&
            !autoStoppingRef.current &&
            now - lastSpeechAtRef.current >= silenceLimit
          ) {
            autoStoppingRef.current = true
            void stop()
          }
        }
      }

      sourceNode.connect(processorNode)
      processorNode.connect(audioContext.destination)

      updateState('listening')

      elapsedTimerRef.current = setInterval(() => {
        if (stateRef.current !== 'listening') return
        const elapsed = Math.max(0, Math.round(performance.now() - startedAtRef.current))
        if (mountedRef.current) {
          setElapsedMs(elapsed)
        }
        const maxDuration = optionsRef.current.maxDurationMs ?? DEFAULT_MAX_DURATION_MS
        if (maxDuration > 0 && elapsed >= maxDuration && !autoStoppingRef.current) {
          autoStoppingRef.current = true
          void stop()
        }
      }, 100)
    } catch (err) {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // Ignore
        }
      }
      cleanupAudio()
      const msg = err instanceof Error ? err.message : String(err)
      if (mountedRef.current) setError(msg)
      updateState('error')
      onError?.('STT_UNKNOWN_ERROR', msg)
    }
  }, [cleanupAudio, stop, updateState])

  const toggle = useCallback(async (): Promise<void> => {
    if (stateRef.current === 'listening') {
      await stop()
    } else if (stateRef.current === 'idle' || stateRef.current === 'error') {
      await start()
    }
  }, [start, stop])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cleanupAudio()
    }
  }, [cleanupAudio])

  return {
    state,
    level,
    elapsedMs,
    error,
    start,
    stop,
    cancel,
    toggle
  }
}
