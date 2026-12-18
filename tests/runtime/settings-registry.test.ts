import { describe, expect, it } from 'vitest'
import {
  SETTINGS_REGISTRY,
  SETTINGS_SEARCH_ROWS,
  SETTINGS_SECTIONS,
  getSettingsPage,
  matchSettingsPages,
  matchSettingsRows,
  resolveSettingsNavigationTarget
} from '../../src/renderer/src/components/settings/settings-registry'

const fallbackTranslate = (_key: string, defaultValue?: string): string => defaultValue ?? ''

describe('settings navigation registry', () => {
  it('registers the 11 visible top-level settings pages with distinct icons across all entries', () => {
    const visiblePages = SETTINGS_REGISTRY.filter((page) => !page.hidden)
    expect(visiblePages.map((page) => page.id)).toEqual([
      'general',
      'preferences',
      'provider',
      'plugin',
      'permission',
      'voice',
      'usage',
      'data',
      'pet',
      'experimental',
      'about'
    ])
    const icons = SETTINGS_REGISTRY.map((page) => page.icon)
    expect(new Set(icons).size).toBe(icons.length)
  })

  it('keeps every settings section connected to at least one visible registered page', () => {
    for (const section of SETTINGS_SECTIONS) {
      expect(SETTINGS_REGISTRY.some((page) => page.section === section.id && !page.hidden)).toBe(
        true
      )
    }
  })

  it('preserves backward-compatible legacy navigation targets and sub-page parent anchors', () => {
    expect(resolveSettingsNavigationTarget('hooks')).toBe('general')
    expect(resolveSettingsNavigationTarget('aiCoding')).toBe('general')
    expect(resolveSettingsNavigationTarget('analytics')).toBe('usage')
    expect(resolveSettingsNavigationTarget('wiki')).toBe('projectIntelligence')
    expect(resolveSettingsNavigationTarget('ai-models')).toBe('provider')
    expect(resolveSettingsNavigationTarget('personalization')).toBe('preferences')

    expect(getSettingsPage('system')).toMatchObject({
      parentPageId: 'general',
      anchorId: 'shell',
      hidden: true
    })
    expect(getSettingsPage('memory')).toMatchObject({
      parentPageId: 'preferences',
      anchorId: 'memory',
      hidden: true
    })
    expect(getSettingsPage('mcp')).toMatchObject({
      parentPageId: 'plugin',
      anchorId: 'mcp',
      hidden: true
    })
    expect(getSettingsPage('model')).toMatchObject({
      parentPageId: 'provider',
      anchorId: 'model-selection',
      hidden: true
    })
  })

  it('provides bilingual deep-link search rows and matches both Chinese and English queries', () => {
    expect(SETTINGS_SEARCH_ROWS.length).toBeGreaterThanOrEqual(45)

    const proxyMatches = matchSettingsRows('代理', fallbackTranslate)
    expect(proxyMatches.some((row) => row.page === 'general' && row.subTab === 'network')).toBe(
      true
    )

    const vacuumMatches = matchSettingsRows('vacuum', fallbackTranslate)
    expect(vacuumMatches.some((row) => row.page === 'data')).toBe(true)

    const shortcutMatches = matchSettingsRows('shortcut', fallbackTranslate)
    expect(
      shortcutMatches.some((row) => row.page === 'preferences' && row.subTab === 'shortcuts')
    ).toBe(true)

    const pageMatches = matchSettingsPages('provider', fallbackTranslate)
    expect(pageMatches.some((page) => page.id === 'provider')).toBe(true)
  })
})
