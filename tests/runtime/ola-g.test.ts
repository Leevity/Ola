import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_ASSIST_CONSENT,
  canRunAssist,
  normalizeAssistConsent
} from '../../src/renderer/src/lib/recommendation/consent'

describe('Task G independent model assist consent & legacy compatibility', () => {
  it('normalizes missing, null, legacy, and corrupted consent safely to opt-out', () => {
    expect(normalizeAssistConsent(undefined)).toEqual(DEFAULT_ASSIST_CONSENT)
    expect(normalizeAssistConsent(null)).toEqual(DEFAULT_ASSIST_CONSENT)
    expect(normalizeAssistConsent('yes')).toEqual(DEFAULT_ASSIST_CONSENT)
    expect(normalizeAssistConsent([])).toEqual(DEFAULT_ASSIST_CONSENT)
    expect(normalizeAssistConsent({ version: 2, inline: true, next: true })).toEqual(
      DEFAULT_ASSIST_CONSENT
    )
    expect(normalizeAssistConsent({ version: 1, inline: 'true', next: 1 })).toEqual({
      version: 1,
      inline: false,
      next: false
    })
    expect(normalizeAssistConsent({ version: 1, inline: true, next: false })).toEqual({
      version: 1,
      inline: true,
      next: false
    })
  })

  it('denies requests when unhydrated, unconsented, disabled, or provider unavailable', () => {
    // Unhydrated
    expect(
      canRunAssist({
        kind: 'inline',
        hydrated: false,
        consent: { version: 1, inline: true, next: true },
        binding: null,
        providerAvailable: true
      })
    ).toBe(false)

    // Cold-start / legacy null binding without explicit consent
    expect(
      canRunAssist({
        kind: 'inline',
        hydrated: true,
        consent: undefined,
        binding: null,
        providerAvailable: true
      })
    ).toBe(false)
    expect(
      canRunAssist({
        kind: 'next',
        hydrated: true,
        consent: null,
        binding: { providerId: 'p1', modelId: 'm1' },
        providerAvailable: true
      })
    ).toBe(false)

    // Explicit disabled binding blocks even if consented
    expect(
      canRunAssist({
        kind: 'inline',
        hydrated: true,
        consent: { version: 1, inline: true, next: true },
        binding: 'disabled',
        providerAvailable: true
      })
    ).toBe(false)

    // Provider unavailable blocks
    expect(
      canRunAssist({
        kind: 'next',
        hydrated: true,
        consent: { version: 1, inline: true, next: true },
        binding: null,
        providerAvailable: false
      })
    ).toBe(false)
  })

  it('enforces independent inline vs next toggles with zero unconsented calls', () => {
    const providerCall = vi.fn()
    const maybeInvoke = (
      kind: 'inline' | 'next',
      consent: { version: 1; inline: boolean; next: boolean },
      binding: null | 'disabled' | { providerId: string; modelId: string }
    ): void => {
      if (
        canRunAssist({
          kind,
          hydrated: true,
          consent,
          binding,
          providerAvailable: true
        })
      ) {
        providerCall(kind)
      }
    }

    // Only inline consented -> next makes 0 calls
    maybeInvoke('inline', { version: 1, inline: true, next: false }, null)
    maybeInvoke('next', { version: 1, inline: true, next: false }, null)
    expect(providerCall).toHaveBeenCalledTimes(1)
    expect(providerCall).toHaveBeenCalledWith('inline')

    // Turning off inline while keeping next on -> inline makes 0 calls
    providerCall.mockClear()
    maybeInvoke(
      'inline',
      { version: 1, inline: false, next: true },
      { providerId: 'p1', modelId: 'm1' }
    )
    maybeInvoke(
      'next',
      { version: 1, inline: false, next: true },
      { providerId: 'p1', modelId: 'm1' }
    )
    expect(providerCall).toHaveBeenCalledTimes(1)
    expect(providerCall).toHaveBeenCalledWith('next')
  })
})
