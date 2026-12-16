import { useTranslation } from 'react-i18next'
import { Loader2, MonitorSmartphone, RefreshCw } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import type { CodexQuota, CodexQuotaWindow, CopilotQuota } from '@renderer/stores/quota-store'
import {
  formatCredits,
  formatDurationMinutes,
  formatPercent,
  formatResetAt
} from './provider-config-helpers'

export function QuotaProgressBar({
  label,
  window
}: {
  label: string
  window?: CodexQuotaWindow
}): React.JSX.Element | null {
  const { t } = useTranslation('settings')
  if (!window) return null
  const percent = window.usedPercent ?? 0
  const resetAt = formatResetAt(window.resetAt)
  const windowMinutes = formatDurationMinutes(window.windowMinutes)

  let remainingText = ''
  if (window.resetAfterSeconds !== undefined && Number.isFinite(window.resetAfterSeconds)) {
    const minutes = Math.max(1, Math.ceil(window.resetAfterSeconds / 60))
    if (minutes < 60) {
      remainingText = t('provider.codexQuotaResetIn', { time: `${minutes}m` })
    } else if (minutes < 1440) {
      remainingText = t('provider.codexQuotaResetIn', { time: `${Math.floor(minutes / 60)}h` })
    } else {
      remainingText = t('provider.codexQuotaResetIn', { time: `${Math.floor(minutes / 1440)}d` })
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-foreground/90">{label}</span>
        <div className="flex items-center gap-2">
          <span className="font-bold">{Math.round(percent)}%</span>
          {(resetAt || remainingText) && (
            <span className="text-muted-foreground/60">{resetAt || remainingText}</span>
          )}
        </div>
      </div>
      <div className="h-2 w-full bg-muted/50 rounded-full overflow-hidden">
        <div
          className={`h-full transition-all duration-500 rounded-full ${
            percent >= 100 ? 'bg-destructive' : percent >= 80 ? 'bg-amber-500' : 'bg-emerald-500'
          }`}
          style={{ width: `${Math.min(100, percent)}%` }}
        />
      </div>
      {windowMinutes && (
        <div className="text-xs text-muted-foreground/50 text-right">
          {t('provider.codexQuotaWindow', { time: windowMinutes })}
        </div>
      )}
    </div>
  )
}

export function CodexQuotaSection({
  codexQuota,
  authReadyForUi,
  fetchingQuota,
  onFetchQuota
}: {
  codexQuota: CodexQuota | null
  authReadyForUi: boolean
  fetchingQuota: boolean
  onFetchQuota: () => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')

  return (
    <section className="space-y-4 pt-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium">{t('provider.codexQuotaTitle')}</label>
          {codexQuota && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button className="text-muted-foreground hover:text-foreground transition-colors">
                  <MonitorSmartphone className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" className="p-3 max-w-xs space-y-2">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.codexQuotaPlan')}
                  </span>
                  <span className="text-xs font-semibold">{codexQuota.planType || '-'}</span>
                </div>
                <div className="flex items-center justify-between gap-4 border-t pt-2">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.codexQuotaCredits')}
                  </span>
                  <span className="text-xs font-mono">{formatCredits(codexQuota, t)}</span>
                </div>
                {codexQuota.primaryOverSecondaryLimitPercent !== undefined && (
                  <div className="text-xs text-muted-foreground border-t pt-2">
                    {t('provider.codexQuotaLimitOver', {
                      percent: formatPercent(codexQuota.primaryOverSecondaryLimitPercent) ?? '-'
                    })}
                  </div>
                )}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={!authReadyForUi || fetchingQuota}
          onClick={onFetchQuota}
        >
          {fetchingQuota ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {fetchingQuota ? t('provider.fetchingQuota') : t('provider.fetchQuota')}
        </Button>
      </div>
      {codexQuota ? (
        <div className="space-y-4">
          <QuotaProgressBar label={t('provider.codexQuotaPrimary')} window={codexQuota.primary} />
          <QuotaProgressBar
            label={t('provider.codexQuotaSecondary')}
            window={codexQuota.secondary}
          />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t('provider.codexQuotaUnavailable')}</p>
      )}
    </section>
  )
}

export function CopilotQuotaSection({
  copilotQuota,
  authReadyForUi,
  fetchingQuota,
  onFetchQuota
}: {
  copilotQuota: CopilotQuota | null
  authReadyForUi: boolean
  fetchingQuota: boolean
  onFetchQuota: () => void
}): React.JSX.Element {
  const { t } = useTranslation('settings')

  return (
    <section className="space-y-4 pt-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium">{t('provider.copilotStatusTitle')}</label>
          {copilotQuota && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button className="text-muted-foreground hover:text-foreground transition-colors">
                  <MonitorSmartphone className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" className="p-3 max-w-xs space-y-2">
                <div className="flex items-center justify-between gap-4">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.copilotQuotaSku')}
                  </span>
                  <span className="text-xs font-semibold">{copilotQuota.sku || '-'}</span>
                </div>
                <div className="flex items-center justify-between gap-4 border-t pt-2">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.copilotQuotaChat')}
                  </span>
                  <span className="text-xs font-semibold">
                    {copilotQuota.chatEnabled
                      ? t('provider.copilotChatEnabled')
                      : t('provider.copilotChatDisabled')}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4 border-t pt-2">
                  <span className="text-xs text-muted-foreground">
                    {t('provider.copilotQuotaTelemetry')}
                  </span>
                  <span className="text-xs font-semibold">{copilotQuota.telemetry || '-'}</span>
                </div>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 text-xs"
          disabled={!authReadyForUi || fetchingQuota}
          onClick={onFetchQuota}
        >
          {fetchingQuota ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <RefreshCw className="size-3" />
          )}
          {fetchingQuota ? t('provider.fetchingQuota') : t('provider.fetchQuota')}
        </Button>
      </div>
      {copilotQuota ? (
        <div className="rounded-md border bg-muted/20 px-3 py-3 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t('provider.copilotQuotaSku')}</span>
            <span className="font-semibold">{copilotQuota.sku || '-'}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t('provider.copilotQuotaChat')}</span>
            <span className="font-semibold">
              {copilotQuota.chatEnabled
                ? t('provider.copilotChatEnabled')
                : t('provider.copilotChatDisabled')}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t('provider.copilotQuotaTelemetry')}</span>
            <span className="font-semibold">{copilotQuota.telemetry || '-'}</span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t('provider.copilotQuotaTokenExpires')}</span>
            <span className="font-semibold">
              {copilotQuota.tokenExpiresAt
                ? new Date(copilotQuota.tokenExpiresAt).toLocaleString()
                : '-'}
            </span>
          </div>
          <div className="space-y-1 pt-1 border-t">
            <div className="text-muted-foreground">{t('provider.copilotQuotaApiBase')}</div>
            <div className="font-mono break-all text-xs">{copilotQuota.apiBaseUrl || '-'}</div>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t('provider.codexQuotaUnavailable')}</p>
      )}
    </section>
  )
}
