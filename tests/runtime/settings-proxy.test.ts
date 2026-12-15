import { describe, expect, it } from 'vitest'
import { buildProxyConfig } from '../../src/main/ipc/settings-handlers'
import {
  DEFAULT_OPEN_SETTINGS_SHORTCUT,
  buildShortcutFromKeyEvent,
  matchesShortcutEvent,
  toWorkbenchShortcutLabel
} from '../../src/renderer/src/lib/shortcut-utils'

describe('system proxy config builder', () => {
  it('returns system mode when proxy url is empty', () => {
    expect(buildProxyConfig('')).toEqual({ mode: 'system' })
    expect(buildProxyConfig('   ')).toEqual({ mode: 'system' })
  })

  it('builds fixed_servers config with default and custom bypass rules', () => {
    expect(buildProxyConfig('http://127.0.0.1:7890')).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: 'localhost,127.0.0.1,<local>'
    })

    expect(buildProxyConfig('socks5://127.0.0.1:1080', 'localhost,*.internal')).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'socks5://127.0.0.1:1080',
      proxyBypassRules: 'localhost,*.internal'
    })
  })
})

describe('custom shortcut utilities', () => {
  it('records modifier+key combinations and rejects bare or modifier-only keys', () => {
    expect(
      buildShortcutFromKeyEvent({
        key: ',',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false
      })
    ).toBe('Mod+,')

    expect(
      buildShortcutFromKeyEvent({
        key: 'k',
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: true
      })
    ).toBe('Mod+Shift+K')

    // Reject bare key without Mod/Alt
    expect(
      buildShortcutFromKeyEvent({
        key: 'a',
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false
      })
    ).toBeNull()

    // Reject modifier-only key
    expect(
      buildShortcutFromKeyEvent({
        key: 'Meta',
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false
      })
    ).toBeNull()
  })

  it('matches KeyboardEvents against recorded shortcuts accurately', () => {
    expect(
      matchesShortcutEvent(
        { key: ',', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        DEFAULT_OPEN_SETTINGS_SHORTCUT
      )
    ).toBe(true)

    expect(
      matchesShortcutEvent(
        { key: 'p', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false },
        'Mod+Alt+P'
      )
    ).toBe(true)

    expect(
      matchesShortcutEvent(
        { key: 'p', metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        'Mod+Alt+P'
      )
    ).toBe(false)

    expect(toWorkbenchShortcutLabel('Mod+,')).toBe('Ctrl+,')
  })
})
