import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_VOICE_CONFIG, type VoiceConfig } from '../../src/shared/voice'
import {
  isLoopbackUrl,
  SttError,
  testSttConnection,
  transcribeAudioWithProvider
} from '../../src/main/voice/stt-providers'

const SAMPLE_WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00])

function makeConfig(overrides: Partial<VoiceConfig>): VoiceConfig {
  return {
    ...DEFAULT_VOICE_CONFIG,
    ...overrides
  }
}

describe('voice stt-providers', () => {
  it('sends multipart/form-data request for openai and groq providers', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ text: 'hello world' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )

    const text = await transcribeAudioWithProvider({
      wavBytes: SAMPLE_WAV,
      config: makeConfig({
        provider: 'groq',
        model: 'whisper-large-v3-turbo',
        customApiKey: 'gsk_test_key',
        language: 'zh'
      }),
      fetchImpl: fetchMock
    })

    expect(text).toBe('hello world')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
    expect(init?.method).toBe('POST')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer gsk_test_key')
    expect(init?.body).toBeInstanceOf(FormData)

    const form = init?.body as FormData
    expect(form.get('model')).toBe('whisper-large-v3-turbo')
    expect(form.get('language')).toBe('zh')
    expect(form.get('file')).toBeTruthy()
  })

  it('sends inlineData generateContent request for gemini provider', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '点左边那个按钮' }] } }]
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }
      )
    )

    const text = await transcribeAudioWithProvider({
      wavBytes: SAMPLE_WAV,
      config: makeConfig({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        customApiKey: 'gemini_test_key',
        language: 'auto'
      }),
      fetchImpl: fetchMock
    })

    expect(text).toBe('点左边那个按钮')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
    )
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('gemini_test_key')
    const body = JSON.parse(String(init?.body))
    const parts = body.contents[0].parts
    expect(parts[0].text).toContain('Transcribe verbatim')
    expect(parts[1].inlineData.mimeType).toBe('audio/wav')
    expect(parts[1].inlineData.data).toBe(Buffer.from(SAMPLE_WAV).toString('base64'))
  })

  it('accepts loopback hosts for whisper-local and passes redirect: error', async () => {
    for (const url of [
      'http://127.0.0.1:8080/v1',
      'http://localhost:8080/v1',
      'http://[::1]:8080/v1'
    ]) {
      expect(isLoopbackUrl(url)).toBe(true)

      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ text: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      )

      const text = await transcribeAudioWithProvider({
        wavBytes: SAMPLE_WAV,
        config: makeConfig({
          provider: 'whisper-local',
          customBaseUrl: url,
          model: 'whisper-1'
        }),
        fetchImpl: fetchMock
      })

      expect(text).toBe('ok')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][1]?.redirect).toBe('error')
    }
  })

  it('rejects non-loopback hosts for whisper-local with STT_LOOPBACK_REQUIRED without calling fetch', async () => {
    const forbiddenUrls = [
      'http://192.168.1.10:8080/v1',
      'https://evil.com/v1',
      'http://10.0.0.1:8080/v1'
    ]

    for (const url of forbiddenUrls) {
      expect(isLoopbackUrl(url)).toBe(false)

      const fetchMock = vi.fn<typeof fetch>()
      let caught: unknown
      try {
        await transcribeAudioWithProvider({
          wavBytes: SAMPLE_WAV,
          config: makeConfig({
            provider: 'whisper-local',
            customBaseUrl: url
          }),
          fetchImpl: fetchMock
        })
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(SttError)
      expect((caught as SttError).code).toBe('STT_LOOPBACK_REQUIRED')
      expect(fetchMock).not.toHaveBeenCalled()

      const testRes = await testSttConnection(
        makeConfig({
          provider: 'whisper-local',
          customBaseUrl: url
        }),
        fetchMock
      )
      expect(testRes.ok).toBe(false)
      expect(testRes.errorCode).toBe('STT_LOOPBACK_REQUIRED')
      expect(fetchMock).not.toHaveBeenCalled()
    }
  })
})
