import i18n, { type BackendModule } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { normalizeLanguageCode, SUPPORTED_LANGUAGE_CODES } from '@renderer/lib/i18n-language'

type LocaleNamespace = Record<string, unknown>

// Keep only core first-paint English fallback namespaces eager; secondary namespaces
// (settings, ssh, pet, cowork, agent, credentials, login) and all other 15 languages
// load lazily through lazyLocaleBackend (still awaited by i18nReady when active).
const CORE_EAGER_EN_NAMESPACES = ['common', 'layout', 'chat'] as const
const ALL_NAMESPACES = [
  'agent',
  'chat',
  'common',
  'cowork',
  'credentials',
  'layout',
  'login',
  'pet',
  'settings',
  'ssh'
] as const

const fallbackModules = import.meta.glob(
  ['./en/common.json', './en/layout.json', './en/chat.json'],
  {
    eager: true,
    import: 'default'
  }
) as Record<string, LocaleNamespace>

const lazyModules = import.meta.glob([
  './*/*.json',
  '!./en/common.json',
  '!./en/layout.json',
  '!./en/chat.json'
])

function namespacesFor(
  modules: Record<string, LocaleNamespace>,
  language: string
): Record<string, LocaleNamespace> {
  const namespaces: Record<string, LocaleNamespace> = {}
  for (const [path, content] of Object.entries(modules)) {
    const match = path.match(/\.\/([^/]+)\/([^/]+)\.json$/)
    if (!match || match[1] !== language) continue
    namespaces[match[2]] = content
  }
  return namespaces
}

const fallbackResources = namespacesFor(fallbackModules, 'en')
void CORE_EAGER_EN_NAMESPACES

// Stores and tool handlers call i18n.t('chat:…') imperatively, outside React, so they
// cannot suspend on a namespace. Load every namespace of the active language up front
// and let callers await i18nReady; secondary fallbacks and the other 15 languages stay lazy.
const namespaces = [...ALL_NAMESPACES]

const lazyLocaleBackend: BackendModule = {
  type: 'backend',
  init: () => {},
  read: (language, namespace, callback) => {
    const load = lazyModules[`./${language}/${namespace}.json`]
    if (!load) {
      callback(null, {})
      return
    }
    load()
      .then((mod) => callback(null, (mod as { default: LocaleNamespace }).default))
      .catch((error: unknown) => callback(error as Error, null))
  }
}

export const i18nReady: Promise<unknown> = i18n
  .use(lazyLocaleBackend)
  .use(initReactI18next)
  .init({
    partialBundledLanguages: true,
    resources: { en: fallbackResources },
    ns: namespaces,
    lng: normalizeLanguageCode(useSettingsStore.getState().language),
    supportedLngs: [...SUPPORTED_LANGUAGE_CODES],
    fallbackLng: 'en',
    nonExplicitSupportedLngs: true,
    defaultNS: 'common',
    load: 'currentOnly',
    interpolation: {
      escapeValue: false
    }
  })

export default i18n
