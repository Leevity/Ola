import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Ban,
  Check,
  Clock3,
  Copy,
  KeyRound,
  ServerCrash,
  Timer,
  WalletCards,
  WifiOff,
  Wrench
} from 'lucide-react'
import type { AgentErrorCode } from '@renderer/lib/api/types'
import { Button } from '@renderer/components/ui/button'
import { useUIStore } from '@renderer/stores/ui-store'
import { explainUserFacingError } from '@renderer/lib/user-facing-error'
import { cn } from '@renderer/lib/utils'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'

interface AgentErrorCardProps {
  code: AgentErrorCode
  message: string
  errorType?: string
  details?: string
  stackTrace?: string
  onRetry?: () => void
}

type Category =
  | 'tool'
  | 'runtime'
  | 'runtimeUnavailable'
  | 'auth'
  | 'rateLimit'
  | 'quota'
  | 'temporaryPause'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'server'
  | 'badRequest'
  | 'unknown'

interface CategoryView {
  icon: React.ComponentType<{ className?: string }>
  titleKey: string
  descKey: string
}

const CATEGORY_VIEW: Record<Category, CategoryView> = {
  tool: {
    icon: Wrench,
    titleKey: 'assistantMessage.agentError.titleTool',
    descKey: 'assistantMessage.agentError.descTool'
  },
  runtime: {
    icon: AlertTriangle,
    titleKey: 'assistantMessage.agentError.titleRuntime',
    descKey: 'assistantMessage.agentError.descRuntime'
  },
  runtimeUnavailable: {
    icon: ServerCrash,
    titleKey: 'assistantMessage.agentError.titleRuntimeUnavailable',
    descKey: 'assistantMessage.agentError.descRuntimeUnavailable'
  },
  auth: {
    icon: KeyRound,
    titleKey: 'assistantMessage.agentError.titleAuth',
    descKey: 'assistantMessage.agentError.descAuth'
  },
  rateLimit: {
    icon: Timer,
    titleKey: 'assistantMessage.agentError.titleRateLimit',
    descKey: 'assistantMessage.agentError.descRateLimit'
  },
  quota: {
    icon: WalletCards,
    titleKey: 'assistantMessage.agentError.titleQuota',
    descKey: 'assistantMessage.agentError.descQuota'
  },
  temporaryPause: {
    icon: Timer,
    titleKey: 'assistantMessage.agentError.titleTemporaryPause',
    descKey: 'assistantMessage.agentError.descTemporaryPause'
  },
  network: {
    icon: WifiOff,
    titleKey: 'assistantMessage.agentError.titleNetwork',
    descKey: 'assistantMessage.agentError.descNetwork'
  },
  timeout: {
    icon: Clock3,
    titleKey: 'assistantMessage.agentError.titleTimeout',
    descKey: 'assistantMessage.agentError.descTimeout'
  },
  aborted: {
    icon: Ban,
    titleKey: 'assistantMessage.agentError.titleAborted',
    descKey: 'assistantMessage.agentError.descAborted'
  },
  server: {
    icon: ServerCrash,
    titleKey: 'assistantMessage.agentError.titleServer',
    descKey: 'assistantMessage.agentError.descServer'
  },
  badRequest: {
    icon: AlertTriangle,
    titleKey: 'assistantMessage.agentError.titleBadRequest',
    descKey: 'assistantMessage.agentError.descBadRequest'
  },
  unknown: {
    icon: AlertTriangle,
    titleKey: 'assistantMessage.agentError.titleUnknown',
    descKey: 'assistantMessage.agentError.descUnknown'
  }
}

function classify(code: AgentErrorCode, message: string, errorType?: string): Category {
  const haystack = `${errorType ?? ''} ${message ?? ''}`.toLowerCase()
  const httpMatch = haystack.match(/\b([45]\d{2})\b/)
  const status = httpMatch ? Number(httpMatch[1]) : undefined

  if (/ts-runtime|typescript runtime|local agent runtime/.test(haystack)) {
    return 'runtimeUnavailable'
  }
  if (/abort|cancel/.test(haystack)) return 'aborted'
  if (/timeout|timed out|etimedout/.test(haystack)) return 'timeout'
  if (/rate ?limit|too many requests|429/.test(haystack)) return 'rateLimit'
  if (/quota|insufficient[_ ]?(balance|quota|credit)|billing|payment/.test(haystack)) return 'quota'
  if (
    /unauthorized|forbidden|invalid[_ ]?api[_ ]?key|authentication|permission denied|401|403/.test(
      haystack
    )
  )
    return 'auth'
  if (errorType === 'transport_circuit_open') return 'temporaryPause'
  if (/econnrefused|enotfound|network|fetch failed|socket|dns|tls|ssl/.test(haystack))
    return 'network'
  if (status && status >= 500) return 'server'
  if (status === 400 || /bad request|invalid request/.test(haystack)) return 'badRequest'

  if (code === 'tool_error') return 'tool'
  if (code === 'runtime_error') return 'runtime'
  return 'unknown'
}

/**
 * The default view is one compact row: icon, the real short reason the runtime persisted and
 * the single most useful action. The full raw response, stack trace and copy live behind the
 * diagnostics disclosure, so a failure never fills the transcript with a red panel.
 */
export function AgentErrorCard({
  code,
  message,
  errorType,
  details,
  stackTrace,
  onRetry
}: AgentErrorCardProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const openSettingsPage = useUIStore((state) => state.openSettingsPage)
  const [copied, setCopied] = useState(false)

  const category = useMemo(() => classify(code, message, errorType), [code, message, errorType])
  const view = CATEGORY_VIEW[category]
  const Icon = view.icon
  // A cancelled run is the user's own outcome. It keeps the neutral row even if a legacy
  // message still reaches this card.
  const cancelled = category === 'aborted'
  const explanation = useMemo(
    () => explainUserFacingError(errorType, message),
    [errorType, message]
  )
  const reason = useMemo(() => {
    if (errorType !== 'transport_circuit_open') return message?.trim() ? message : ''

    const seconds = message.match(/\b(\d+)s\b/i)?.[1]
    const lastError = message.match(/last error:\s*(.+)$/i)?.[1]?.trim()
    const base = seconds
      ? t('assistantMessage.agentError.circuitOpenWithSeconds', { seconds })
      : t('assistantMessage.agentError.circuitOpenWithoutSeconds')

    return lastError
      ? `${base} ${t('assistantMessage.agentError.lastErrorLabel')}: ${lastError}`
      : base
  }, [errorType, message, t])

  const resolvedAction =
    explanation.action ?? (category === 'auth' || category === 'quota' ? 'openProvider' : undefined)
  const canRetry =
    Boolean(onRetry) &&
    (category === 'network' ||
      category === 'timeout' ||
      category === 'rateLimit' ||
      category === 'server' ||
      category === 'temporaryPause')
  const hasDetails = Boolean(errorType || details || stackTrace || explanation.messageKey)

  const handleCopy = async (): Promise<void> => {
    const payload = [
      errorType ? `${t('assistantMessage.agentError.errorType')}: ${errorType}` : '',
      message,
      details ?? '',
      stackTrace ?? ''
    ]
      .filter(Boolean)
      .join('\n\n')
    const ok = await writeTextToClipboard(payload)
    if (ok) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    }
  }

  return (
    <div role="alert" className="group/row flex min-h-[26px] items-start gap-2 py-1 pl-[21px] pr-1">
      <Icon
        className={cn(
          'mt-[3px] size-[13px] shrink-0',
          cancelled ? 'text-muted-foreground' : 'text-destructive'
        )}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
          <p className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-5">
            <span className="text-muted-foreground">{t(view.titleKey)}</span>
            {reason ? (
              <span
                className={cn(
                  'ml-1.5 break-words',
                  cancelled ? 'text-muted-foreground' : 'text-foreground'
                )}
              >
                {reason}
              </span>
            ) : null}
          </p>
          {canRetry || resolvedAction ? (
            <div className="flex shrink-0 items-center gap-1">
              {canRetry && (
                <Button size="xs" variant="ghost" onClick={onRetry}>
                  {t('assistantMessage.agentError.action.retry', { defaultValue: 'Retry' })}
                </Button>
              )}
              {resolvedAction && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    if (resolvedAction === 'refreshStatus') {
                      window.location.reload()
                      return
                    }
                    openSettingsPage(
                      resolvedAction === 'openProvider'
                        ? 'provider'
                        : resolvedAction === 'openModel'
                          ? 'model'
                          : 'system'
                    )
                  }}
                >
                  {t(`assistantMessage.agentError.action.${resolvedAction}`)}
                </Button>
              )}
            </div>
          ) : null}
        </div>
        {hasDetails ? (
          <details className="group mt-0.5">
            <summary className="cursor-pointer select-none text-[11px] text-muted-foreground/80 hover:text-foreground">
              {t('assistantMessage.agentError.details')}
            </summary>
            <div className="mt-1 space-y-2 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5 text-[11px] text-muted-foreground">
              <p className="font-sans leading-relaxed">{t(view.descKey)}</p>
              {explanation.messageKey ? (
                <p className="font-sans leading-relaxed">{t(explanation.messageKey)}</p>
              ) : null}
              {errorType ? (
                <p className="break-words font-mono">
                  <span className="text-foreground/70">
                    {t('assistantMessage.agentError.errorType')}:
                  </span>{' '}
                  {errorType}
                </p>
              ) : null}
              {message ? (
                <p className="break-words font-mono leading-relaxed text-foreground/80">
                  {message}
                </p>
              ) : null}
              {details ? (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono">
                  {details}
                </pre>
              ) : null}
              {stackTrace ? (
                <div>
                  <p className="mb-1 font-sans text-foreground/70">
                    {t('assistantMessage.agentError.stackTrace')}
                  </p>
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono">
                    {stackTrace}
                  </pre>
                </div>
              ) : null}
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground/80 hover:bg-foreground/5 hover:text-foreground"
                aria-label={t('assistantMessage.agentError.copy')}
              >
                {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                {copied
                  ? t('assistantMessage.agentError.copied')
                  : t('assistantMessage.agentError.copy')}
              </button>
            </div>
          </details>
        ) : null}
      </div>
    </div>
  )
}
