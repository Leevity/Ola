import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  DEFAULT_SYSTEM_PROXY_BYPASS_RULES,
  useSettingsStore
} from '@renderer/stores/settings-store'
import {
  DraftInput,
  SETTINGS_PANEL_CLASS,
  SettingGroup,
  SettingRow,
  SettingsPageHeader
} from './settings-primitives'

const PROXY_PROTOCOL_RE = /^(?:https?|socks5h?|socks4a?):\/\/\S+$/i

export function validateProxyUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (!PROXY_PROTOCOL_RE.test(trimmed)) return null
  return trimmed
}

export function NetworkProxyPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const systemProxyUrl = useSettingsStore((s) => s.systemProxyUrl)
  const systemProxyBypassRules = useSettingsStore((s) => s.systemProxyBypassRules)
  const updateSettings = useSettingsStore((s) => s.updateSettings)

  const handleProxyTransform = useCallback(
    (draft: string): string | null => {
      const normalized = validateProxyUrl(draft)
      if (normalized === null) {
        toast.error(
          t('network.proxyInvalid', {
            defaultValue: 'Proxy URL must start with http://, https://, or socks5://'
          })
        )
        return null
      }
      return normalized
    },
    [t]
  )

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader
        title={t('network.title', { defaultValue: 'Network & Proxy' })}
        description={t('network.subtitle', {
          defaultValue:
            'Configure HTTP/SOCKS proxy and direct-connection bypass rules. Changes apply immediately.'
        })}
      />

      <SettingGroup title={t('network.proxyGroup', { defaultValue: 'Proxy Configuration' })}>
        <SettingRow
          title={t('network.proxyTitle', { defaultValue: t('general.systemProxy') })}
          description={t('network.proxyDesc', { defaultValue: t('general.systemProxyDesc') })}
          wide
        >
          <div className="flex w-full items-center gap-2">
            <DraftInput
              id="settings-system-proxy"
              value={systemProxyUrl}
              transform={handleProxyTransform}
              onCommit={(next) => {
                updateSettings({ systemProxyUrl: next })
                toast.success(
                  next
                    ? t('network.proxyApplied', { defaultValue: 'Proxy updated and applied' })
                    : t('network.proxyCleared', { defaultValue: 'Proxy cleared' })
                )
              }}
              placeholder="http://127.0.0.1:7890"
              ariaLabel={t('network.proxyTitle', { defaultValue: 'System Proxy' })}
              className="h-8 flex-1 font-mono text-xs"
            />
            {systemProxyUrl ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 shrink-0 px-2 text-xs"
                onClick={() => {
                  updateSettings({ systemProxyUrl: '' })
                  toast.success(t('network.proxyCleared', { defaultValue: 'Proxy cleared' }))
                }}
              >
                {t('general.appearance.reset')}
              </Button>
            ) : null}
          </div>
        </SettingRow>

        <SettingRow
          title={t('network.bypassTitle', { defaultValue: 'Proxy Bypass Rules' })}
          description={t('network.bypassDesc', {
            defaultValue:
              'Comma-separated hosts or patterns that bypass the proxy (e.g. localhost, local Ollama, intranet).'
          })}
          wide
          last
        >
          <div className="flex w-full items-center gap-2">
            <DraftInput
              id="settings-system-proxy-bypass"
              value={systemProxyBypassRules}
              transform={(draft) => draft.trim()}
              onCommit={(next) => {
                updateSettings({ systemProxyBypassRules: next })
                toast.success(
                  t('network.bypassApplied', { defaultValue: 'Proxy bypass rules updated' })
                )
              }}
              placeholder={DEFAULT_SYSTEM_PROXY_BYPASS_RULES}
              ariaLabel={t('network.bypassTitle', { defaultValue: 'Proxy Bypass Rules' })}
              className="h-8 flex-1 font-mono text-xs"
            />
            {systemProxyBypassRules !== DEFAULT_SYSTEM_PROXY_BYPASS_RULES ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 shrink-0 px-2 text-xs"
                onClick={() =>
                  updateSettings({ systemProxyBypassRules: DEFAULT_SYSTEM_PROXY_BYPASS_RULES })
                }
              >
                {t('general.appearance.reset')}
              </Button>
            ) : null}
          </div>
        </SettingRow>
      </SettingGroup>
    </div>
  )
}
