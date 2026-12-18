import { describe, expect, it } from 'vitest'
import {
  calculatePcmDurationMs,
  DEFAULT_SAMPLE_RATE,
  encodePcmToWav,
  MAX_WAV_BYTES,
  WavEncodeError
} from '../../src/main/voice/wav-encoder'

describe('voice wav-encoder', () => {
  it('encodes 16kHz 16-bit mono PCM into a valid 44-byte RIFF WAV buffer', () => {
    // 1 second of 16kHz 16-bit mono PCM = 32,000 bytes
    const pcm = new Uint8Array(DEFAULT_SAMPLE_RATE * 2)
    pcm[0] = 0x12
    pcm[1] = 0x34

    const { wavBytes, durationMs } = encodePcmToWav(pcm, DEFAULT_SAMPLE_RATE)

    expect(durationMs).toBe(1000)
    expect(wavBytes.byteLength).toBe(44 + pcm.byteLength)

    const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
    const ascii = (start: number, len: number): string =>
      String.fromCharCode(...wavBytes.slice(start, start + len))

    expect(ascii(0, 4)).toBe('RIFF')
    expect(view.getUint32(4, true)).toBe(36 + pcm.byteLength)
    expect(ascii(8, 4)).toBe('WAVE')
    expect(ascii(12, 4)).toBe('fmt ')
    expect(view.getUint32(16, true)).toBe(16)
    expect(view.getUint16(20, true)).toBe(1) // PCM
    expect(view.getUint16(22, true)).toBe(1) // mono
    expect(view.getUint32(24, true)).toBe(16000) // sampleRate
    expect(view.getUint32(28, true)).toBe(32000) // byteRate
    expect(view.getUint16(32, true)).toBe(2) // blockAlign
    expect(view.getUint16(34, true)).toBe(16) // bitsPerSample
    expect(ascii(36, 4)).toBe('data')
    expect(view.getUint32(40, true)).toBe(pcm.byteLength)
    expect(wavBytes[44]).toBe(0x12)
    expect(wavBytes[45]).toBe(0x34)
  })

  it('calculates PCM duration accurately', () => {
    expect(calculatePcmDurationMs(32000, 16000)).toBe(1000)
    expect(calculatePcmDurationMs(9600, 16000)).toBe(300)
    expect(calculatePcmDurationMs(0, 16000)).toBe(0)
  })

  it('rejects audio shorter than 300ms with AUDIO_TOO_SHORT', () => {
    // 200ms at 16kHz 16-bit mono = 6400 bytes
    const shortPcm = new Uint8Array(6400)
    expect(() => encodePcmToWav(shortPcm, 16000)).toThrow(WavEncodeError)
    try {
      encodePcmToWav(shortPcm, 16000)
    } catch (error) {
      expect(error).toBeInstanceOf(WavEncodeError)
      expect((error as WavEncodeError).code).toBe('AUDIO_TOO_SHORT')
    }
  })

  it('rejects audio larger than 25MB', () => {
    const oversizedPcm = new Uint8Array(MAX_WAV_BYTES)
    expect(() => encodePcmToWav(oversizedPcm, 16000)).toThrow(WavEncodeError)
    try {
      encodePcmToWav(oversizedPcm, 16000)
    } catch (error) {
      expect(error).toBeInstanceOf(WavEncodeError)
      expect((error as WavEncodeError).code).toBe('STT_UNKNOWN_ERROR')
    }
  })
})
