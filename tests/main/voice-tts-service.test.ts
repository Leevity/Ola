import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_VOICE_CONFIG,
  DEFAULT_VOICE_TTS_CONFIG,
  type VoiceConfig
} from '../../src/shared/voice'
import { LocalVoiceWorkerError } from '../../src/main/voice/local-voice-worker-host'
import {
  cleanTextForTts,
  resolveDesktopAnnouncementText,
  splitTextForTts,
  TtsService
} from '../../src/main/voice/tts-service'

function makeConfig(overrides: Partial<VoiceConfig['tts']> = {}): VoiceConfig {
  return {
    ...DEFAULT_VOICE_CONFIG,
    tts: {
      ...DEFAULT_VOICE_TTS_CONFIG,
      enabled: true,
      provider: 'local-sherpa',
      ...overrides
    }
  }
}

describe('voice tts-service', () => {
  it('cleans markdown syntax, replaces fenced code blocks, and collapses whitespace', () => {
    const raw = [
      '# Hello **World**',
      '',
      'Check [this link](https://example.com) and `inlineCode`.',
      '```ts',
      'const x = 1',
      '```',
      '- item one',
      '> quote   text'
    ].join('\n')

    const cleaned = cleanTextForTts(raw)
    expect(cleaned).not.toContain('#')
    expect(cleaned).not.toContain('**')
    expect(cleaned).not.toContain('https://example.com')
    expect(cleaned).not.toContain('const x = 1')
    expect(cleaned).toContain('Hello World')
    expect(cleaned).toContain('this link')
    expect(cleaned).toContain('inlineCode')
    expect(cleaned).toContain('code omitted')
    expect(cleaned).toContain('item one')
    expect(cleaned).toContain('quote text')
  })

  it('splits CJK and English text into sentence chunks <= maxChunkLen', () => {
    const text = '第一句话结束了。第二句话也结束了！Third sentence here. Fourth sentence?'
    const chunks = splitTextForTts(text, 25)
    expect(chunks.length).toBeGreaterThanOrEqual(3)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(25)
    }
  })

  it('returns TTS_DISABLED when tts is disabled or provider is disabled', async () => {
    const service = new TtsService({
      getConfig: () => makeConfig({ enabled: false })
    })
    const res = await service.speak({ text: 'Hello' })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('TTS_DISABLED')

    const service2 = new TtsService({
      getConfig: () => makeConfig({ enabled: true, provider: 'disabled' })
    })
    const res2 = await service2.speak({ text: 'Hello' })
    expect(res2.ok).toBe(false)
    expect(res2.errorCode).toBe('TTS_DISABLED')
  })

  it('returns TTS_EMPTY_TEXT when cleaned text is empty', async () => {
    const service = new TtsService({
      getConfig: () => makeConfig()
    })
    const res = await service.speak({ text: '   ***   ' })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('TTS_EMPTY_TEXT')
  })

  it('returns LOCAL_MODEL_NOT_INSTALLED when local TTS model is missing', async () => {
    const service = new TtsService({
      getConfig: () => makeConfig(),
      modelManager: {
        isModelInstalled: () => false,
        getModelDir: () => '/tmp/nonexistent'
      },
      workerHost: {
        synthesize: vi.fn()
      }
    })

    const res = await service.speak({ text: 'Hello local TTS' })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('LOCAL_MODEL_NOT_INSTALLED')
  })

  it('returns LOCAL_RUNTIME_UNAVAILABLE when worker host reports runtime unavailable', async () => {
    const service = new TtsService({
      getConfig: () => makeConfig(),
      modelManager: {
        isModelInstalled: () => true,
        getModelDir: () => '/tmp/kokoro'
      },
      workerHost: {
        synthesize: vi
          .fn()
          .mockRejectedValue(
            new LocalVoiceWorkerError('LOCAL_RUNTIME_UNAVAILABLE', 'sherpa-onnx-node missing')
          )
      }
    })

    const res = await service.speak({ text: 'Hello local TTS' })
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('LOCAL_RUNTIME_UNAVAILABLE')
  })

  it('synthesizes local TTS chunks into valid WAV bytes', async () => {
    const synthesize = vi.fn().mockResolvedValue({
      samples: new Float32Array([0, 0.5, -0.5, 0.25]),
      sampleRate: 24000
    })

    const service = new TtsService({
      getConfig: () => makeConfig({ speakerId: 45, speed: 1.1 }),
      modelManager: {
        isModelInstalled: () => true,
        getModelDir: () => '/tmp/kokoro'
      },
      workerHost: {
        synthesize
      }
    })

    const res = await service.speak({
      requestId: 'req-wav-1',
      text: '你好世界。Hello world.'
    })

    expect(res.ok).toBe(true)
    expect(res.requestId).toBe('req-wav-1')
    expect(res.sampleRate).toBe(24000)
    expect(res.wavBytes).toBeInstanceOf(Uint8Array)
    // Verify RIFF / WAVE header
    const header = String.fromCharCode(...Array.from(res.wavBytes!.subarray(0, 4)))
    const wave = String.fromCharCode(...Array.from(res.wavBytes!.subarray(8, 12)))
    expect(header).toBe('RIFF')
    expect(wave).toBe('WAVE')
    expect(res.wavBytes!.byteLength).toBeGreaterThan(44)
    expect(synthesize).toHaveBeenCalledTimes(1)
  })

  it('cancels an in-flight synthesis when stop() is called', async () => {
    let resolveFirst!: (val: { samples: Float32Array; sampleRate: number }) => void
    const firstChunkPromise = new Promise<{ samples: Float32Array; sampleRate: number }>((r) => {
      resolveFirst = r
    })

    const synthesize = vi.fn().mockReturnValueOnce(firstChunkPromise)
    const service = new TtsService({
      getConfig: () => makeConfig(),
      modelManager: {
        isModelInstalled: () => true,
        getModelDir: () => '/tmp/kokoro'
      },
      workerHost: {
        synthesize
      }
    })

    const speakPromise = service.speak({
      requestId: 'req-cancel-1',
      text: 'First sentence. Second sentence.'
    })

    const stopRes = service.stop('req-cancel-1')
    expect(stopRes.ok).toBe(true)
    expect(stopRes.stoppedIds).toEqual(['req-cancel-1'])

    resolveFirst({ samples: new Float32Array([0.1, 0.2]), sampleRate: 24000 })
    const result = await speakPromise
    expect(result.ok).toBe(false)
    expect(result.errorMessage).toContain('cancelled')
  })

  it('resolves localized desktop takeover announcement text for zh and en', () => {
    const zhConfig = { ...makeConfig(), language: 'zh' as const }
    const enConfig = { ...makeConfig(), language: 'en' as const }
    const autoZhSpeakerConfig = { ...makeConfig({ speakerId: 47 }), language: 'auto' as const }
    const autoEnSpeakerConfig = { ...makeConfig({ speakerId: 0 }), language: 'auto' as const }

    expect(resolveDesktopAnnouncementText('paused', zhConfig)).toBe('桌面接管已暂停。')
    expect(resolveDesktopAnnouncementText('stopped', zhConfig)).toBe('桌面接管已停止。')
    expect(resolveDesktopAnnouncementText('completed', zhConfig)).toBe('桌面接管已完成。')
    expect(resolveDesktopAnnouncementText('paused', enConfig, 'zh-CN')).toBe(
      'Desktop takeover paused.'
    )
    expect(resolveDesktopAnnouncementText('completed', autoEnSpeakerConfig, 'zh-CN')).toBe(
      '桌面接管已完成。'
    )
    expect(resolveDesktopAnnouncementText('stopped', autoZhSpeakerConfig, 'en')).toBe(
      '桌面接管已停止。'
    )
  })
})
