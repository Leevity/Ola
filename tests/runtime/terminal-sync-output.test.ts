import { describe, expect, it } from 'vitest'
import { scanSynchronizedOutputControls } from '../../src/renderer/src/lib/terminal-sync-output'

describe('terminal synchronized output controls', () => {
  it('recognizes begin and end sequences split across output chunks', () => {
    const first = scanSynchronizedOutputControls('', 'render\x1b[?20')
    expect(first).toEqual({ controls: [], trailingPrefix: '\x1b[?20' })

    const second = scanSynchronizedOutputControls(first.trailingPrefix, '26hframe\x1b[?2026')
    expect(second).toEqual({ controls: ['begin'], trailingPrefix: '\x1b[?2026' })

    const third = scanSynchronizedOutputControls(second.trailingPrefix, 'l')
    expect(third).toEqual({ controls: ['end'], trailingPrefix: '' })
  })

  it('preserves control order when a chunk closes and reopens synchronized output', () => {
    expect(scanSynchronizedOutputControls('', '\x1b[?2026hframe\x1b[?2026l\x1b[?2026h')).toEqual({
      controls: ['begin', 'end', 'begin'],
      trailingPrefix: ''
    })
  })
})
