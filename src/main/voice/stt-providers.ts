import type {
  VoiceConfig,
  VoiceErrorCode,
  VoiceSttProviderType,
  VoiceTestConnectionResult
} from '../../shared/voice'
import {
  getProviderMainMirrorSnapshot,
  resolveMainProviderSecret
} from '../providers/provider-main-store'
import {
  getLocalVoiceWorkerHost,
  LocalVoiceWorkerError,
  type LocalVoiceWorkerHost
} from './local-voice-worker-host'
import { getVoiceModelManager, type VoiceModelManager } from './voice-model-manager'

const DEFAULT_BASE_URLS: Record<VoiceSttProviderType, string> = {
  openai: 'https://api.openai.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  'openai-compatible': '',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  'whisper-local': 'http://127.0.0.1:8080/v1',
  'local-sherpa': ''
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', '::1', '[::1]', 'localhost'])

const GEMINI_TRANSCRIBE_PROMPT =
  'Transcribe verbatim, output only the transcript text. Do not add commentary or timestamps.'

export class SttError extends Error {
  readonly code: VoiceErrorCode

  constructor(code: VoiceErrorCode, message: string) {
    super(message)
    this.name = 'SttError'
    this.code = code
  }
}

export interface SttProviderCredentials {
  baseUrl: string
  apiKey: string
}

export interface SttTranscribeInput {
  wavBytes: Uint8Array
  pcmBytes?: Uint8Array
  sampleRate?: number
  config: VoiceConfig
  language?: 'auto' | 'zh' | 'en'
  fetchImpl?: typeof fetch
  credentialsOverride?: Partial<SttProviderCredentials>
  modelManager?: Pick<VoiceModelManager, 'isModelInstalled' | 'getModelDir'>
  workerHost?: Pick<LocalVoiceWorkerHost, 'transcribePcm16' | 'checkHealth'>
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return LOOPBACK_HOSTNAMES.has(host)
  } catch {
    return false
  }
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '')
}

export async function resolveSttCredentials(
  config: VoiceConfig,
  override?: Partial<SttProviderCredentials>
): Promise<SttProviderCredentials> {
  let linkedBaseUrl = ''
  let linkedApiKey = ''

  if (config.linkedProviderId) {
    try {
      const snapshot = getProviderMainMirrorSnapshot()
      const matched = snapshot.providers.find((p) => p.id === config.linkedProviderId)
      if (matched) {
        linkedBaseUrl = matched.baseUrl?.trim() ?? ''
        linkedApiKey = (await resolveMainProviderSecret(matched.id))?.trim() ?? ''
      }
    } catch {
      // Fallback to custom credentials when provider mirror is unavailable (e.g. unit tests)
    }
  }

  const customBaseUrl = config.customBaseUrl?.trim() ?? ''
  const customApiKey = config.customApiKey?.trim() ?? ''
  const defaultBaseUrl = DEFAULT_BASE_URLS[config.provider] ?? ''

  const baseUrl = normalizeBaseUrl(
    override?.baseUrl ?? (customBaseUrl || linkedBaseUrl || defaultBaseUrl)
  )
  const apiKey = (override?.apiKey ?? (linkedApiKey || customApiKey)).trim()

  return { baseUrl, apiKey }
}

function assertValidEndpoint(provider: VoiceSttProviderType, baseUrl: string): void {
  if (!baseUrl) {
    throw new SttError('STT_NETWORK_ERROR', `Missing base URL for STT provider "${provider}"`)
  }
  if (provider === 'whisper-local' && !isLoopbackUrl(baseUrl)) {
    throw new SttError(
      'STT_LOOPBACK_REQUIRED',
      `whisper-local endpoint must use a loopback host (127.0.0.1, ::1, or localhost), got: ${baseUrl}`
    )
  }
}

function mapHttpStatusToError(status: number, bodyText: string): SttError {
  if (status === 401 || status === 403) {
    return new SttError('STT_AUTH_ERROR', `STT authentication failed (${status}): ${bodyText}`)
  }
  return new SttError('STT_NETWORK_ERROR', `STT request failed (${status}): ${bodyText}`)
}

async function transcribeOpenAiCompatible(
  wavBytes: Uint8Array,
  provider: VoiceSttProviderType,
  baseUrl: string,
  apiKey: string,
  model: string,
  language: 'auto' | 'zh' | 'en',
  fetchImpl: typeof fetch
): Promise<string> {
  if (provider !== 'whisper-local' && !apiKey) {
    throw new SttError('STT_AUTH_ERROR', `API key is required for STT provider "${provider}"`)
  }

  const endpoint = `${baseUrl}/audio/transcriptions`
  const formData = new FormData()
  const arrayBuffer = wavBytes.buffer.slice(
    wavBytes.byteOffset,
    wavBytes.byteOffset + wavBytes.byteLength
  ) as ArrayBuffer
  formData.append('file', new Blob([arrayBuffer], { type: 'audio/wav' }), 'audio.wav')
  formData.append('model', model || 'whisper-1')
  if (language && language !== 'auto') {
    formData.append('language', language)
  }

  const headers: Record<string, string> = {}
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`
  }

  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: formData,
      redirect: provider === 'whisper-local' ? 'error' : 'follow'
    })
  } catch (error) {
    throw new SttError(
      'STT_NETWORK_ERROR',
      error instanceof Error ? error.message : 'STT network request failed'
    )
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw mapHttpStatusToError(response.status, bodyText.slice(0, 300))
  }

  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    const data = (await response.json()) as { text?: unknown }
    return typeof data.text === 'string' ? data.text.trim() : ''
  }

  const text = await response.text()
  try {
    const parsed = JSON.parse(text) as { text?: unknown }
    if (typeof parsed.text === 'string') return parsed.text.trim()
  } catch {
    // Plain text response
  }
  return text.trim()
}

async function transcribeGemini(
  wavBytes: Uint8Array,
  baseUrl: string,
  apiKey: string,
  model: string,
  language: 'auto' | 'zh' | 'en',
  fetchImpl: typeof fetch
): Promise<string> {
  if (!apiKey) {
    throw new SttError('STT_AUTH_ERROR', 'API key is required for Gemini STT')
  }

  const resolvedModel = model || 'gemini-2.5-flash'
  const endpoint = `${baseUrl}/models/${encodeURIComponent(resolvedModel)}:generateContent`
  const base64Audio = Buffer.from(
    wavBytes.buffer,
    wavBytes.byteOffset,
    wavBytes.byteLength
  ).toString('base64')

  const prompt =
    language && language !== 'auto'
      ? `${GEMINI_TRANSCRIBE_PROMPT} Primary language: ${language}.`
      : GEMINI_TRANSCRIBE_PROMPT

  let response: Response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: 'audio/wav',
                  data: base64Audio
                }
              }
            ]
          }
        ]
      })
    })
  } catch (error) {
    throw new SttError(
      'STT_NETWORK_ERROR',
      error instanceof Error ? error.message : 'Gemini STT network request failed'
    )
  }

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '')
    throw mapHttpStatusToError(response.status, bodyText.slice(0, 300))
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>
      }
    }>
  }

  const parts = data.candidates?.[0]?.content?.parts ?? []
  return parts
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim()
}

function extractPcmFromWavOrRaw(wavBytes: Uint8Array, pcmBytes?: Uint8Array): Uint8Array {
  if (pcmBytes && pcmBytes.byteLength > 0) {
    return pcmBytes
  }
  if (
    wavBytes.byteLength > 44 &&
    wavBytes[0] === 0x52 &&
    wavBytes[1] === 0x49 &&
    wavBytes[2] === 0x46 &&
    wavBytes[3] === 0x46
  ) {
    return wavBytes.subarray(44)
  }
  return wavBytes
}

export async function transcribeAudioWithProvider(input: SttTranscribeInput): Promise<string> {
  const { wavBytes, config, fetchImpl = fetch, credentialsOverride } = input
  const language = input.language ?? config.language ?? 'auto'

  if (config.provider === 'local-sherpa') {
    const modelManager = input.modelManager ?? getVoiceModelManager()
    const workerHost = input.workerHost ?? getLocalVoiceWorkerHost()
    const modelId = config.localAsrModelId || 'sense-voice-small-int8'

    if (!modelManager.isModelInstalled(modelId)) {
      throw new SttError(
        'LOCAL_MODEL_NOT_INSTALLED',
        `Local ASR model "${modelId}" is not installed`
      )
    }

    const pcmBytes = extractPcmFromWavOrRaw(wavBytes, input.pcmBytes)
    const sampleRate = input.sampleRate && input.sampleRate > 0 ? input.sampleRate : 16000
    const modelDir = modelManager.getModelDir(modelId)

    try {
      const result = await workerHost.transcribePcm16(pcmBytes, sampleRate, modelDir, language)
      return result.text.trim()
    } catch (error) {
      if (error instanceof LocalVoiceWorkerError) {
        throw new SttError(error.code, error.message)
      }
      throw new SttError(
        'LOCAL_INFERENCE_FAILED',
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  const { baseUrl, apiKey } = await resolveSttCredentials(config, credentialsOverride)

  assertValidEndpoint(config.provider, baseUrl)

  if (config.provider === 'gemini') {
    return transcribeGemini(wavBytes, baseUrl, apiKey, config.model, language, fetchImpl)
  }

  return transcribeOpenAiCompatible(
    wavBytes,
    config.provider,
    baseUrl,
    apiKey,
    config.model,
    language,
    fetchImpl
  )
}

export async function testSttConnection(
  config: VoiceConfig,
  fetchImpl: typeof fetch = fetch,
  credentialsOverride?: Partial<SttProviderCredentials>
): Promise<VoiceTestConnectionResult> {
  const startedAt = Date.now()
  try {
    if (config.provider === 'local-sherpa') {
      const workerHost = getLocalVoiceWorkerHost()
      const modelManager = getVoiceModelManager()
      const modelId = config.localAsrModelId || 'sense-voice-small-int8'

      const health = await workerHost.checkHealth()
      const latencyMs = Date.now() - startedAt
      if (!health.available) {
        return {
          ok: false,
          provider: config.provider,
          latencyMs,
          errorCode: 'LOCAL_RUNTIME_UNAVAILABLE',
          errorMessage: health.error ?? 'Local sherpa-onnx runtime is unavailable'
        }
      }
      if (!modelManager.isModelInstalled(modelId)) {
        return {
          ok: false,
          provider: config.provider,
          latencyMs,
          errorCode: 'LOCAL_MODEL_NOT_INSTALLED',
          errorMessage: `Local ASR model "${modelId}" is not installed`
        }
      }
      return {
        ok: true,
        provider: config.provider,
        latencyMs
      }
    }

    const { baseUrl, apiKey } = await resolveSttCredentials(config, credentialsOverride)
    assertValidEndpoint(config.provider, baseUrl)

    if (config.provider !== 'whisper-local' && !apiKey) {
      return {
        ok: false,
        provider: config.provider,
        errorCode: 'STT_AUTH_ERROR',
        errorMessage: `API key is required for STT provider "${config.provider}"`
      }
    }

    const endpoint =
      config.provider === 'gemini'
        ? `${baseUrl}/models/${encodeURIComponent(config.model || 'gemini-2.5-flash')}`
        : `${baseUrl}/models`

    const headers: Record<string, string> = {}
    if (config.provider === 'gemini') {
      headers['x-goog-api-key'] = apiKey
    } else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers,
      redirect: config.provider === 'whisper-local' ? 'error' : 'follow'
    })

    const latencyMs = Date.now() - startedAt
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        provider: config.provider,
        latencyMs,
        errorCode: 'STT_AUTH_ERROR',
        errorMessage: `Authentication failed (${response.status})`
      }
    }

    // Some local whisper servers do not implement GET /models (404/405), which still proves reachability
    if (!response.ok && !(config.provider === 'whisper-local' && response.status === 404)) {
      return {
        ok: false,
        provider: config.provider,
        latencyMs,
        errorCode: 'STT_NETWORK_ERROR',
        errorMessage: `Endpoint returned HTTP ${response.status}`
      }
    }

    return {
      ok: true,
      provider: config.provider,
      latencyMs
    }
  } catch (error) {
    if (error instanceof SttError) {
      return {
        ok: false,
        provider: config.provider,
        latencyMs: Date.now() - startedAt,
        errorCode: error.code,
        errorMessage: error.message
      }
    }
    return {
      ok: false,
      provider: config.provider,
      latencyMs: Date.now() - startedAt,
      errorCode: 'STT_NETWORK_ERROR',
      errorMessage: error instanceof Error ? error.message : String(error)
    }
  }
}
