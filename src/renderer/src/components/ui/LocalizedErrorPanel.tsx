import { useMemo, useState } from 'react'
import { AlertTriangle, Ban, Check, ChevronDown, Copy, RotateCcw, Settings } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  classifyAndLocalizeError,
  type UiErrorContext
} from '@renderer/lib/ui-error-dictionary'
import { writeTextToClipboard } from '@renderer/lib/utils/clipboard'
import { cn } from '@renderer/lib/utils'

export interface LocalizedErrorPanelProps {
  rawError: string
  context?: UiErrorContext
  onRetry?: () => void
  className?: string
}

/**
 * Three-part recoverable error display (Plan §0.4.2):
 * 1. One-sentence Chinese user-facing reason
 * 2. Actionable next steps (Retry / Open Provider Settings)
 * 3. Collapsible technical details (collapsed by default, copyable)
 */
export function LocalizedErrorPanel({
  rawError,
  context = 'generic',
  onRetry,
  className
}: LocalizedErrorPanelProps): React.JSX.Element {
  const openSettingsPage = useUIStore((state) => state.openSettingsPage)
  const [copied, setCopied] = useState(false)
  const localized = useMemo(
    () => classifyAndLocalizeError(rawError, context),
    [rawError, context]
  )

  const handleCopy = async (): Promise<void> => {
    if (!localized.rawDetails) return
    const ok = await writeTextToClipboard(localized.rawDetails)
    if (ok) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    }
  }

  return (
    <div
      role="alert"
      data-error-category={localized.category}
      className={cn(
        'rounded-lg border px-3 py-2.5 text-xs',
        localized.isCancelled
          ? 'border-border/70 bg-muted/30 text-muted-foreground'
          : 'border-destructive/30 bg-destructive/5 text-destructive',
        className
      )}
    >
      <div className="flex items-start gap-2">
        {localized.isCancelled ? (
          <Ban className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        )}
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="leading-relaxed font-medium">{localized.summary}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {onRetry && localized.suggestedActions.includes('retry') ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 gap-1 px-2 text-[11px] text-foreground"
                onClick={onRetry}
              >
                <RotateCcw className="size-3" />
                {localized.isCancelled ? '重新生成' : '重试'}
              </Button>
            ) : null}
            {localized.suggestedActions.includes('openProvider') ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 gap-1 px-2 text-[11px] text-foreground"
                onClick={() => openSettingsPage('provider')}
              >
                <Settings className="size-3" />
                前往服务商设置
              </Button>
            ) : null}
          </div>

          {localized.rawDetails ? (
            <details className="group pt-0.5 text-muted-foreground">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[11px] hover:text-foreground">
                <ChevronDown className="size-3 transition-transform group-open:rotate-180" />
                <span>展开技术详情</span>
              </summary>
              <div className="mt-1.5 space-y-1.5 rounded-md border border-border/60 bg-background/80 p-2">
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-muted-foreground">
                  {localized.rawDetails}
                </pre>
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                  {copied ? '已复制详情' : '复制技术详情'}
                </button>
              </div>
            </details>
          ) : null}
        </div>
      </div>
    </div>
  )
}
