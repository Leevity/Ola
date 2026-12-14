import { describe, expect, it } from 'vitest'
import { deriveCue, getCueStageKey, type Cue } from '../../src/renderer/src/components/chat/run-cue'
import type { RuntimeProjectionStatus } from '../../src/renderer/src/stores/runtime-projection-store'

describe('Task C run cue derivation', () => {
  const cases: Array<{
    status: RuntimeProjectionStatus
    pending: boolean
    expected: Cue
  }> = [
    { status: 'idle', pending: false, expected: 'none' },
    { status: 'preparing', pending: false, expected: 'running' },
    { status: 'thinking', pending: false, expected: 'running' },
    { status: 'executing', pending: false, expected: 'running' },
    { status: 'summarizing', pending: false, expected: 'running' },
    { status: 'waiting_user', pending: false, expected: 'needsInput' },
    { status: 'completed', pending: false, expected: 'none' },
    { status: 'partial', pending: false, expected: 'partial' },
    { status: 'failed', pending: false, expected: 'failed' },
    { status: 'canceled', pending: false, expected: 'none' },
    // Pending approval always takes precedence over every lifecycle status
    { status: 'idle', pending: true, expected: 'needsInput' },
    { status: 'preparing', pending: true, expected: 'needsInput' },
    { status: 'thinking', pending: true, expected: 'needsInput' },
    { status: 'executing', pending: true, expected: 'needsInput' },
    { status: 'summarizing', pending: true, expected: 'needsInput' },
    { status: 'waiting_user', pending: true, expected: 'needsInput' },
    { status: 'completed', pending: true, expected: 'needsInput' },
    { status: 'partial', pending: true, expected: 'needsInput' },
    { status: 'failed', pending: true, expected: 'needsInput' },
    { status: 'canceled', pending: true, expected: 'needsInput' }
  ]

  it.each(cases)(
    'derives $expected for status=$status and pending=$pending',
    ({ status, pending, expected }) => {
      expect(deriveCue(status, pending)).toBe(expected)
    }
  )

  it('produces stable stage keys that change only on phase transitions', () => {
    expect(getCueStageKey('running', 'preparing')).toBe('running:preparing')
    expect(getCueStageKey('running', 'thinking')).toBe('running:thinking')
    expect(getCueStageKey('running', 'executing')).toBe('running:executing')
    expect(getCueStageKey('running', 'summarizing')).toBe('running:summarizing')
    expect(getCueStageKey('needsInput', 'waiting_user')).toBe('needsInput')
    expect(getCueStageKey('failed', 'failed')).toBe('failed')
    expect(getCueStageKey('partial', 'partial')).toBe('partial')
    expect(getCueStageKey('none', 'completed')).toBe('none')
  })
})
