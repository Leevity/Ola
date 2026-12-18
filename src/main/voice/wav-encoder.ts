import type { VoiceErrorCode } from '../../shared/voice'

export const DEFAULT_SAMPLE_RATE = 16000
export const MIN_AUDIO_DURATION_MS = 300
export const MAX_WAV_BYTES = 25 * 1024 * 1024
const WAV_HEADER_BYTES = 44
const NUM_CHANNELS = 1
const BITS_PER_SAMPLE = 16
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8

export class WavEncodeError extends Error {
  readonly code: VoiceErrorCode

  constructor(code: VoiceErrorCode, message: string) {
    super(message)
    this.name = 'WavEncodeError'
    this.code = code
  }
}

export function calculatePcmDurationMs(
  byteLength: number,
  sampleRate: number = DEFAULT_SAMPLE_RATE
): number {
  if (!Number.isFinite(byteLength) || byteLength <= 0) return 0
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return 0
  return Math.round((byteLength / (sampleRate * NUM_CHANNELS * BYTES_PER_SAMPLE)) * 1000)
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

export function encodePcmToWav(
  pcmBytes: Uint8Array,
  sampleRate: number = DEFAULT_SAMPLE_RATE
): { wavBytes: Uint8Array; durationMs: number } {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new WavEncodeError('STT_UNKNOWN_ERROR', 'Invalid audio sample rate')
  }

  const dataSize = pcmBytes.byteLength
  const durationMs = calculatePcmDurationMs(dataSize, sampleRate)
  if (durationMs < MIN_AUDIO_DURATION_MS) {
    throw new WavEncodeError(
      'AUDIO_TOO_SHORT',
      `Audio duration ${durationMs}ms is shorter than minimum ${MIN_AUDIO_DURATION_MS}ms`
    )
  }

  const totalSize = WAV_HEADER_BYTES + dataSize
  if (totalSize > MAX_WAV_BYTES) {
    throw new WavEncodeError(
      'STT_UNKNOWN_ERROR',
      `Encoded WAV size ${totalSize} bytes exceeds maximum ${MAX_WAV_BYTES} bytes`
    )
  }

  const wavBytes = new Uint8Array(totalSize)
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
  const byteRate = sampleRate * NUM_CHANNELS * BYTES_PER_SAMPLE
  const blockAlign = NUM_CHANNELS * BYTES_PER_SAMPLE

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, NUM_CHANNELS, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, BITS_PER_SAMPLE, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataSize, true)

  wavBytes.set(pcmBytes, WAV_HEADER_BYTES)

  return { wavBytes, durationMs }
}
