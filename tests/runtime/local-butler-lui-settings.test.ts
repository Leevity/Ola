import { describe, expect, it, vi } from 'vitest'
import { ButlerActionConfirmStore } from '../../src/main/local-llm/butler-action-confirm-store'
import {
  executeButlerLocalTool,
  normalizeButlerSettingValue,
  SETTINGS_WHITELIST
} from '../../src/main/local-llm/butler-local-tools'

describe('WP-LUI-1: Butler live settings sync, normalization, and expanded whitelist', () => {
  it('aligns proxy keys with settings-store and covers expanded safe settings', () => {
    expect(SETTINGS_WHITELIST.has('systemProxyUrl')).toBe(true)
    expect(SETTINGS_WHITELIST.has('systemProxyBypassRules')).toBe(true)
    expect(SETTINGS_WHITELIST.has('systemProxy')).toBe(false)
    expect(SETTINGS_WHITELIST.has('proxyBypassRules')).toBe(false)
    expect(SETTINGS_WHITELIST.has('language')).toBe(true)
    expect(SETTINGS_WHITELIST.has('theme')).toBe(true)
    expect(SETTINGS_WHITELIST.has('themePreset')).toBe(true)
    expect(SETTINGS_WHITELIST.has('fontSize')).toBe(true)
    expect(SETTINGS_WHITELIST.has('projectDefaultDirectory')).toBe(true)
    expect(SETTINGS_WHITELIST.has('defaultTaskProfile')).toBe(true)
    expect(SETTINGS_WHITELIST.has('webSearchEnabled')).toBe(true)
    expect(SETTINGS_WHITELIST.has('memoryAutomationEnabled')).toBe(true)
  })

  it('normalizes natural language values for language, theme, profile, and booleans', () => {
    expect(normalizeButlerSettingValue('language', '简体中文')).toEqual({ ok: true, value: 'zh' })
    expect(normalizeButlerSettingValue('language', 'zh-CN')).toEqual({ ok: true, value: 'zh' })
    expect(normalizeButlerSettingValue('language', 'English')).toEqual({ ok: true, value: 'en' })
    expect(normalizeButlerSettingValue('theme', '深色')).toEqual({ ok: true, value: 'dark' })
    expect(normalizeButlerSettingValue('theme', '暗黑模式')).toEqual({ ok: true, value: 'dark' })
    expect(normalizeButlerSettingValue('theme', '浅色')).toEqual({ ok: true, value: 'light' })
    expect(normalizeButlerSettingValue('theme', '跟随系统')).toEqual({ ok: true, value: 'system' })
    expect(normalizeButlerSettingValue('defaultTaskProfile', '研发模式')).toEqual({
      ok: true,
      value: 'code'
    })
    expect(normalizeButlerSettingValue('defaultTaskProfile', '办公')).toEqual({
      ok: true,
      value: 'work'
    })
    expect(normalizeButlerSettingValue('webSearchEnabled', '开启')).toEqual({
      ok: true,
      value: true
    })
    expect(normalizeButlerSettingValue('memoryAutomationEnabled', '关闭')).toEqual({
      ok: true,
      value: false
    })
    expect(normalizeButlerSettingValue('systemProxyUrl', 'invalid-url').ok).toBe(false)
    expect(normalizeButlerSettingValue('systemProxyUrl', 'http://127.0.0.1:7890')).toEqual({
      ok: true,
      value: 'http://127.0.0.1:7890'
    })
    expect(normalizeButlerSettingValue('systemProxyUrl', '清空')).toEqual({ ok: true, value: '' })
    expect(normalizeButlerSettingValue('fontSize', '18px')).toEqual({ ok: true, value: 18 })
    expect(normalizeButlerSettingValue('fontSize', 99).ok).toBe(false)
  })

  it('supports batch patch, broadcasts LOCAL_LLM_SETTINGS_APPLIED payload, and returns undoPatch', async () => {
    const confirmStore = new ButlerActionConfirmStore()
    const currentSettings: Record<string, unknown> = {
      language: 'en',
      theme: 'light'
    }
    const mergedPatches: Array<Record<string, unknown>> = []
    const broadcastPayloads: Array<{
      patch: Record<string, unknown>
      source: 'butler'
      appliedAt: number
    }> = []
    const trayLanguages: string[] = []

    const exec = await executeButlerLocalTool(
      'settings_update',
      {
        patch: {
          language: '中文',
          theme: '暗黑'
        }
      },
      '/tmp',
      {
        confirmStore,
        readSettings: () => currentSettings,
        mergeSettings: async (patch) => {
          mergedPatches.push(patch)
          Object.assign(currentSettings, patch)
        },
        updateTrayLanguage: (lang) => {
          trayLanguages.push(lang)
        },
        broadcastSettingsApplied: (payload) => {
          broadcastPayloads.push(payload)
        }
      }
    )

    expect(exec.handled).toBe(true)
    expect(exec.pendingAction).toBeDefined()
    expect(exec.pendingAction?.riskLevel).toBe('low')
    expect(exec.pendingAction?.undoPatch).toEqual({ language: 'en', theme: 'light' })

    const confirmResult = await confirmStore.confirmAction(exec.pendingAction!.actionId)
    expect(confirmResult.ok).toBe(true)
    expect(confirmResult.undoPatch).toEqual({ language: 'en', theme: 'light' })
    expect(mergedPatches).toEqual([{ language: 'zh', theme: 'dark' }])
    expect(trayLanguages).toEqual(['zh'])
    expect(broadcastPayloads).toHaveLength(1)
    expect(broadcastPayloads[0].source).toBe('butler')
    expect(broadcastPayloads[0].patch).toEqual({ language: 'zh', theme: 'dark' })
  })

  it('blocks non-whitelisted sensitive keys', async () => {
    const exec = await executeButlerLocalTool(
      'settings_update',
      { key: 'apiKey', value: 'sk-secret-123456' },
      '/tmp',
      {
        readSettings: () => ({}),
        mergeSettings: vi.fn()
      }
    )
    expect(exec.handled).toBe(true)
    expect(exec.pendingAction).toBeUndefined()
    expect(exec.text).toContain('安全拦截')
  })
})
