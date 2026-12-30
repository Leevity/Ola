import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const installerLanguages = [
  'LANG_ENGLISH',
  'LANG_GERMAN',
  'LANG_FRENCH',
  'LANG_SPANISHINTERNATIONAL',
  'LANG_SIMPCHINESE',
  'LANG_TRADCHINESE',
  'LANG_JAPANESE',
  'LANG_KOREAN',
  'LANG_ITALIAN',
  'LANG_DUTCH',
  'LANG_DANISH',
  'LANG_SWEDISH',
  'LANG_NORWEGIAN',
  'LANG_FINNISH',
  'LANG_RUSSIAN',
  'LANG_PORTUGUESE',
  'LANG_PORTUGUESEBR',
  'LANG_POLISH',
  'LANG_UKRAINIAN',
  'LANG_CZECH',
  'LANG_SLOVAK',
  'LANG_HUNGARIAN',
  'LANG_ARABIC',
  'LANG_TURKISH',
  'LANG_THAI',
  'LANG_VIETNAMESE'
]

const customLangStrings = [
  'OLA_WELCOME_TITLE',
  'OLA_WELCOME_TEXT',
  'OLA_FINISH_TITLE',
  'OLA_FINISH_TEXT',
  'OLA_UNCONFIRM_TEXT'
]

describe('NSIS installer LangString coverage', () => {
  it('defines every custom LangString for every bundled installer language', () => {
    const source = readFileSync('build/installer.nsh', 'utf8')
    const defined = new Set<string>()
    for (const match of source.matchAll(/^\s*LangString\s+(\S+)\s+\$\{(LANG_[A-Z]+)\}/gm)) {
      defined.add(match[1] + ':' + match[2])
    }

    const missing: string[] = []
    for (const key of customLangStrings) {
      for (const lang of installerLanguages) {
        if (!defined.has(key + ':' + lang)) missing.push(key + ' ' + lang)
      }
    }
    expect(missing).toEqual([])
  })
})
