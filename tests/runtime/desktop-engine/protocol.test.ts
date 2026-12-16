import { describe, expect, it } from 'vitest'
import {
  MEDIA_HEADER_BYTES,
  MEDIA_KIND_SCREEN_FRAME,
  OWNER_APP_ROLE,
  OWNER_BRAIN_ROLE,
  decodeMediaFrame,
  encodeMediaFrame
} from '../../../src/shared/freefall-protocol'

describe('freefall-protocol 13B binary media codec', () => {
  it('encodes and decodes big-endian >BdI header with payload intact', () => {
    const payload = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
    const ts = 1734350123.456
    const seq = 42_001

    const wire = encodeMediaFrame({
      kind: MEDIA_KIND_SCREEN_FRAME,
      ts,
      seq,
      payload
    })

    expect(wire.byteLength).toBe(MEDIA_HEADER_BYTES + payload.byteLength)
    expect(wire[0]).toBe(MEDIA_KIND_SCREEN_FRAME)

    const decoded = decodeMediaFrame(wire)
    expect(decoded).not.toBeNull()
    expect(decoded?.kind).toBe(MEDIA_KIND_SCREEN_FRAME)
    expect(decoded?.ts).toBeCloseTo(ts, 6)
    expect(decoded?.seq).toBe(seq)
    expect(Array.from(decoded?.payload ?? [])).toEqual(Array.from(payload))
  })

  it('rejects buffers shorter than 13 bytes', () => {
    expect(decodeMediaFrame(new Uint8Array(0))).toBeNull()
    expect(decodeMediaFrame(new Uint8Array(12))).toBeNull()
  })

  it('handles maximum uint32 sequence numbers without sign overflow', () => {
    const maxSeq = 0xffff_ffff
    const wire = encodeMediaFrame({
      kind: MEDIA_KIND_SCREEN_FRAME,
      ts: 1.25,
      seq: maxSeq,
      payload: new Uint8Array([1, 2, 3])
    })
    const decoded = decodeMediaFrame(wire)
    expect(decoded?.seq).toBe(maxSeq)
  })

  it('exposes canonical HMAC role prefixes', () => {
    expect(OWNER_APP_ROLE).toBe('freefall owner app\n')
    expect(OWNER_BRAIN_ROLE).toBe('freefall owner brain\n')
  })
})
