import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parentPort } from 'node:worker_threads'
import type { VoiceErrorCode } from '../../shared/voice'

export interface WorkerRequestMessage {
  id: string
  type: 'runtime:health' | 'runtime:unload' | 'asr:transcribe' | 'tts:synthesize'
  payload?: unknown
}

export interface WorkerResponseMessage {
  id: string
  ok: boolean
  data?: unknown
  errorCode?: VoiceErrorCode
  errorMessage?: string
}

interface SherpaRecognizerStream {
  acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void
}

interface SherpaOfflineRecognizer {
  createStream(): SherpaRecognizerStream
  decode(stream: SherpaRecognizerStream): void
  getResult(stream: SherpaRecognizerStream): { text?: string }
  free?: () => void
}

interface SherpaOfflineTts {
  generate(input: { text: string; sid: number; speed: number }): {
    samples: Float32Array | number[]
    sampleRate: number
  }
  sampleRate?: number
  free?: () => void
}

interface SherpaOnnxModule {
  OfflineRecognizer: new (config: Record<string, unknown>) => SherpaOfflineRecognizer
  OfflineTts: new (config: Record<string, unknown>) => SherpaOfflineTts
}

let cachedModule: SherpaOnnxModule | null = null
let moduleLoadAttempted = false
let moduleLoadError: string | null = null

function loadSherpaOnnx(): SherpaOnnxModule | null {
  if (moduleLoadAttempted) {
    return cachedModule
  }
  moduleLoadAttempted = true

  try {
    const req =
      typeof import.meta !== 'undefined' && typeof import.meta.url === 'string'
        ? createRequire(import.meta.url)
        : require
    const mod = req('sherpa-onnx-node') as SherpaOnnxModule
    if (
      !mod ||
      typeof mod.OfflineRecognizer !== 'function' ||
      typeof mod.OfflineTts !== 'function'
    ) {
      moduleLoadError =
        'sherpa-onnx-node loaded but missing OfflineRecognizer or OfflineTts exports'
      cachedModule = null
      return null
    }
    cachedModule = mod
    moduleLoadError = null
    return cachedModule
  } catch (error) {
    moduleLoadError = error instanceof Error ? error.message : String(error)
    cachedModule = null
    return null
  }
}

const asrCache = new Map<string, SherpaOfflineRecognizer>()
const ttsCache = new Map<string, SherpaOfflineTts>()

function int16LeBytesToFloat32(pcmBytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2)
  const samples = new Float32Array(sampleCount)
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, pcmBytes.byteLength)
  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / 32768
  }
  return samples
}

function getOrCreateAsrRecognizer(
  sherpa: SherpaOnnxModule,
  modelDir: string,
  language?: string
): SherpaOfflineRecognizer {
  const cacheKey = `${modelDir}::${language ?? 'auto'}`
  const existing = asrCache.get(cacheKey)
  if (existing) return existing

  const int8Model = join(modelDir, 'model.int8.onnx')
  const fp32Model = join(modelDir, 'model.onnx')
  const modelPath = existsSync(int8Model) ? int8Model : fp32Model
  const tokensPath = join(modelDir, 'tokens.txt')

  const recognizer = new sherpa.OfflineRecognizer({
    featConfig: {
      sampleRate: 16000,
      featureDim: 80
    },
    modelConfig: {
      senseVoice: {
        model: modelPath,
        language: language && language !== 'auto' ? language : '',
        useInverseTextNormalization: 1
      },
      tokens: tokensPath,
      numThreads: 2,
      provider: 'cpu',
      debug: 0
    }
  })

  asrCache.set(cacheKey, recognizer)
  return recognizer
}

function getOrCreateTtsEngine(
  sherpa: SherpaOnnxModule,
  modelDir: string,
  modelId: string
): SherpaOfflineTts {
  const existing = ttsCache.get(modelDir)
  if (existing) return existing

  const tokensPath = join(modelDir, 'tokens.txt')
  const voicesPath = join(modelDir, 'voices.bin')
  const isKokoro = modelId.includes('kokoro') || existsSync(voicesPath)

  let modelConfig: Record<string, unknown>

  if (isKokoro) {
    const int8Model = join(modelDir, 'model.int8.onnx')
    const fp32Model = join(modelDir, 'model.onnx')
    const modelPath = existsSync(int8Model) ? int8Model : fp32Model
    const dataDir = join(modelDir, 'espeak-ng-data')
    const dictDir = join(modelDir, 'dict')
    const lexiconCandidates = [
      join(modelDir, 'lexicon-us-en.txt'),
      join(modelDir, 'lexicon-zh.txt')
    ].filter((p) => existsSync(p))

    modelConfig = {
      kokoro: {
        model: modelPath,
        voices: voicesPath,
        tokens: tokensPath,
        dataDir: existsSync(dataDir) ? dataDir : '',
        dictDir: existsSync(dictDir) ? dictDir : '',
        lexicon: lexiconCandidates.join(',')
      },
      numThreads: 2,
      provider: 'cpu',
      debug: 0
    }
  } else {
    const fp32Model = join(modelDir, 'model.onnx')
    const int8Model = join(modelDir, 'model.int8.onnx')
    const modelPath = existsSync(fp32Model) ? fp32Model : int8Model
    const lexiconPath = join(modelDir, 'lexicon.txt')
    const dictDir = join(modelDir, 'dict')

    modelConfig = {
      vits: {
        model: modelPath,
        tokens: tokensPath,
        lexicon: existsSync(lexiconPath) ? lexiconPath : '',
        dictDir: existsSync(dictDir) ? dictDir : ''
      },
      numThreads: 2,
      provider: 'cpu',
      debug: 0
    }
  }

  const tts = new sherpa.OfflineTts({
    model: modelConfig,
    maxNumSentences: 1
  })

  ttsCache.set(modelDir, tts)
  return tts
}

function unloadModels(kind?: 'asr' | 'tts'): void {
  if (!kind || kind === 'asr') {
    for (const recognizer of asrCache.values()) {
      try {
        recognizer.free?.()
      } catch {
        // ignore cleanup error
      }
    }
    asrCache.clear()
  }
  if (!kind || kind === 'tts') {
    for (const tts of ttsCache.values()) {
      try {
        tts.free?.()
      } catch {
        // ignore cleanup error
      }
    }
    ttsCache.clear()
  }
}

function handleMessage(msg: WorkerRequestMessage): WorkerResponseMessage {
  const { id, type, payload } = msg

  if (type === 'runtime:health') {
    const sherpa = loadSherpaOnnx()
    const loadedModels = [
      ...Array.from(asrCache.keys()).map((k) => `asr:${k}`),
      ...Array.from(ttsCache.keys()).map((k) => `tts:${k}`)
    ]
    return {
      id,
      ok: true,
      data: {
        available: Boolean(sherpa),
        loadedModels,
        error: sherpa ? undefined : (moduleLoadError ?? 'sherpa-onnx-node is unavailable')
      }
    }
  }

  if (type === 'runtime:unload') {
    const req = (payload ?? {}) as { kind?: 'asr' | 'tts' }
    unloadModels(req.kind)
    return {
      id,
      ok: true,
      data: { unloaded: true }
    }
  }

  const sherpa = loadSherpaOnnx()
  if (!sherpa) {
    return {
      id,
      ok: false,
      errorCode: 'LOCAL_RUNTIME_UNAVAILABLE',
      errorMessage: moduleLoadError ?? 'sherpa-onnx-node native runtime is unavailable'
    }
  }

  if (type === 'asr:transcribe') {
    try {
      const req = payload as {
        pcmBytes: Uint8Array
        sampleRate: number
        modelDir: string
        language?: string
      }
      const startedAt = Date.now()
      const pcmBytes =
        req.pcmBytes instanceof Uint8Array ? req.pcmBytes : new Uint8Array(req.pcmBytes ?? [])
      const samples = int16LeBytesToFloat32(pcmBytes)
      const recognizer = getOrCreateAsrRecognizer(sherpa, req.modelDir, req.language)
      const stream = recognizer.createStream()
      stream.acceptWaveform({
        sampleRate: req.sampleRate || 16000,
        samples
      })
      recognizer.decode(stream)
      const result = recognizer.getResult(stream)
      const text = typeof result?.text === 'string' ? result.text.trim() : ''
      return {
        id,
        ok: true,
        data: {
          text,
          elapsedMs: Date.now() - startedAt
        }
      }
    } catch (error) {
      return {
        id,
        ok: false,
        errorCode: 'LOCAL_INFERENCE_FAILED',
        errorMessage: error instanceof Error ? error.message : String(error)
      }
    }
  }

  if (type === 'tts:synthesize') {
    try {
      const req = payload as {
        text: string
        modelDir: string
        modelId: string
        speakerId: number
        speed: number
      }
      const tts = getOrCreateTtsEngine(sherpa, req.modelDir, req.modelId)
      const audio = tts.generate({
        text: req.text,
        sid: Number.isFinite(req.speakerId) ? req.speakerId : 0,
        speed: Number.isFinite(req.speed) ? req.speed : 1.0
      })
      const samples =
        audio.samples instanceof Float32Array ? audio.samples : Float32Array.from(audio.samples)
      const sampleRate = audio.sampleRate || tts.sampleRate || 24000
      return {
        id,
        ok: true,
        data: {
          samples,
          sampleRate
        }
      }
    } catch (error) {
      return {
        id,
        ok: false,
        errorCode: 'LOCAL_INFERENCE_FAILED',
        errorMessage: error instanceof Error ? error.message : String(error)
      }
    }
  }

  return {
    id,
    ok: false,
    errorCode: 'LOCAL_INFERENCE_FAILED',
    errorMessage: `Unknown worker message type: ${String(type)}`
  }
}

if (parentPort) {
  parentPort.on('message', (msg: WorkerRequestMessage) => {
    const response = handleMessage(msg)
    parentPort?.postMessage(response)
  })
}
