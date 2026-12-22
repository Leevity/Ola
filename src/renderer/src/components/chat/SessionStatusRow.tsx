import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Tooltip as RadixTooltip } from 'radix-ui'
import {
  ArrowRight,
  ArrowRightToLine,
  Database,
  DollarSign,
  Folder,
  Gauge,
  Laptop,
  Layers,
  Percent,
  Server,
  Unlink
} from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { cn } from '@renderer/lib/utils'
import { formatTokens } from '@renderer/lib/format-tokens'
import type { SessionUsageSummary } from '@renderer/lib/session-usage-summary'

/** Below this pane width the seven readings collapse into one focusable button. */
const FULL_USAGE_MIN_WIDTH = 680
const EMPTY_VALUE = '—'

export type SessionEnvironmentKind = 'local' | 'ssh' | 'default' | 'unbound'

export interface SessionStatusRowProps {
  environmentKind: SessionEnvironmentKind
  environmentLabel: string
  /** Full working directory; shown on hover only, never inline. */
  environmentTooltip?: string | null
  onEnvironmentClick?: () => void
  modeLabel: string
  modeControl?: React.ReactNode
  planActive?: boolean
  goalActive?: boolean
  goalControl?: React.ReactNode
  summary: SessionUsageSummary | null
  loading?: boolean
  className?: string
}

interface UsageItem {
  key: string
  label: string
  hint: string
  value: string
  exactValue: string
  Icon: typeof ArrowRight
}

function formatUsd(value: number): string {
  if (value === 0) return '$0'
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`
}

export function SessionStatusRow({
  environmentKind,
  environmentLabel,
  environmentTooltip,
  onEnvironmentClick,
  modeLabel,
  modeControl,
  planActive = false,
  goalActive = false,
  goalControl,
  summary,
  loading = false,
  className
}: SessionStatusRowProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const telemetryRef = useRef<HTMLDivElement | null>(null)
  const [compact, setCompact] = useState(false)
  const [usageOpen, setUsageOpen] = useState(false)
  const closeUsageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const openUsage = () => {
    clearTimeout(closeUsageTimer.current)
    setUsageOpen(true)
  }
  const closeUsageAfterHover = () => {
    clearTimeout(closeUsageTimer.current)
    closeUsageTimer.current = setTimeout(() => setUsageOpen(false), 150)
  }
  useEffect(() => () => clearTimeout(closeUsageTimer.current), [])

  const recorded = Boolean(summary && summary.requestCount > 0)
  const items = useMemo<UsageItem[]>(() => {
    const input = summary?.inputTokens ?? 0
    const cacheRead = summary?.cacheReadTokens ?? 0
    const cacheWrite = summary?.cacheWriteTokens ?? 0
    const output = summary?.outputTokens ?? 0
    const hitRate = summary?.cacheHitRate ?? null
    const tps = summary?.latestTps ?? null
    const knownCost = summary?.knownCostUsd ?? null
    const unpriced = summary?.unpricedRequests ?? 0
    const costValue = !recorded
      ? EMPTY_VALUE
      : unpriced > 0
        ? knownCost == null
          ? t('sessionStatus.unpriced')
          : t('sessionStatus.knownCostPartial', { amount: formatUsd(knownCost) })
        : knownCost == null
          ? EMPTY_VALUE
          : formatUsd(knownCost)

    return [
      {
        key: 'totalInput',
        label: t('sessionStatus.totalInput'),
        hint: t('sessionStatus.totalInputHint'),
        value: recorded ? formatTokens(input) : EMPTY_VALUE,
        exactValue: recorded ? input.toLocaleString() : EMPTY_VALUE,
        Icon: ArrowRight
      },
      {
        key: 'cacheRead',
        label: t('sessionStatus.cacheRead'),
        hint: t('sessionStatus.cacheReadHint'),
        value: recorded ? formatTokens(cacheRead) : EMPTY_VALUE,
        exactValue: recorded ? cacheRead.toLocaleString() : EMPTY_VALUE,
        Icon: Database
      },
      {
        key: 'cacheWrite',
        label: t('sessionStatus.cacheWrite'),
        hint: t('sessionStatus.cacheWriteHint'),
        value: recorded ? formatTokens(cacheWrite) : EMPTY_VALUE,
        exactValue: recorded ? cacheWrite.toLocaleString() : EMPTY_VALUE,
        Icon: Layers
      },
      {
        key: 'cacheHitRate',
        label: t('sessionStatus.cacheHitRate'),
        hint: t('sessionStatus.cacheHitRateHint'),
        value: recorded && hitRate != null ? `${Math.round(hitRate * 100)}%` : EMPTY_VALUE,
        exactValue: recorded && hitRate != null ? `${(hitRate * 100).toFixed(1)}%` : EMPTY_VALUE,
        Icon: Percent
      },
      {
        key: 'totalOutput',
        label: t('sessionStatus.totalOutput'),
        hint: t('sessionStatus.totalOutputHint'),
        value: recorded ? formatTokens(output) : EMPTY_VALUE,
        exactValue: recorded ? output.toLocaleString() : EMPTY_VALUE,
        Icon: ArrowRightToLine
      },
      {
        key: 'speed',
        label: t('sessionStatus.speed'),
        hint: t('sessionStatus.speedHint'),
        value:
          recorded && tps != null
            ? `${tps.toFixed(1)} ${t('sessionStatus.tokensPerSecond')}`
            : EMPTY_VALUE,
        exactValue:
          recorded && tps != null
            ? `${tps.toFixed(1)} ${t('sessionStatus.tokensPerSecond')}`
            : EMPTY_VALUE,
        Icon: Gauge
      },
      {
        key: 'cost',
        label: t('sessionStatus.cost'),
        hint: t('sessionStatus.costHint'),
        value: costValue,
        exactValue: costValue,
        Icon: DollarSign
      }
    ]
  }, [recorded, summary, t])

  const measure = useCallback((): void => {
    const root = rootRef.current
    if (!root) return
    setCompact(root.clientWidth < FULL_USAGE_MIN_WIDTH)
  }, [])

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [measure])

  useEffect(() => {
    // The rendered text decides whether the seven readings fit, so this re-runs whenever a
    // value changes and not only when the pane is resized.
    if (compact || items.length === 0) return
    const telemetry = telemetryRef.current
    if (!telemetry) return
    // A wide pane still has to fit the text: overflow falls back to the same button.
    if (telemetry.scrollWidth > telemetry.clientWidth + 1) setCompact(true)
  }, [compact, items])

  const EnvironmentIcon =
    environmentKind === 'ssh'
      ? Server
      : environmentKind === 'local'
        ? Laptop
        : environmentKind === 'default'
          ? Folder
          : Unlink

  return (
    <RadixTooltip.Provider delayDuration={150}>
      <div
        ref={rootRef}
        data-testid="session-status-row"
        data-usage-mode={compact ? 'compact' : 'full'}
        className={cn(
          'flex h-7 shrink-0 items-center gap-3 px-0.5 text-[11.5px] text-muted-foreground',
          className
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <RadixTooltip.Root>
            <RadixTooltip.Trigger asChild>
              {onEnvironmentClick ? (
                <button
                  type="button"
                  onClick={onEnvironmentClick}
                  className="inline-flex h-6 max-w-full cursor-pointer items-center gap-1.5 rounded-full bg-muted/65 px-2.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <EnvironmentIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{environmentLabel}</span>
                </button>
              ) : (
                <span className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-muted/65 px-2.5 text-[11.5px] text-muted-foreground">
                  <EnvironmentIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{environmentLabel}</span>
                </span>
              )}
            </RadixTooltip.Trigger>
            <RadixTooltip.Portal>
              <RadixTooltip.Content
                sideOffset={6}
                className="z-50 max-w-80 break-all rounded-xl border border-border/60 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg"
              >
                {environmentTooltip ?? environmentLabel}
              </RadixTooltip.Content>
            </RadixTooltip.Portal>
          </RadixTooltip.Root>

          {goalControl ??
            (goalActive ? (
              <span className="shrink-0 rounded-full bg-muted/50 px-2 py-0.5 text-[10.5px] text-muted-foreground/85">
                {t('sessionStatus.goal')}
              </span>
            ) : null)}

          {modeControl ?? <span className="shrink-0 text-muted-foreground/80">{modeLabel}</span>}

          {planActive ? (
            <span className="shrink-0 rounded-full bg-muted/50 px-2 py-0.5 text-[10.5px] text-muted-foreground/85">
              {t('sessionStatus.plan')}
            </span>
          ) : null}
        </div>

        <div
          className="ml-auto flex min-w-0 items-center"
          data-loading={loading ? 'true' : 'false'}
        >
          {!recorded ? null : compact ? (
            <Popover open={usageOpen} onOpenChange={setUsageOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="rounded-full px-2 py-0.5 text-[11px] text-muted-foreground/80 transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={t('sessionStatus.usage')}
                  onMouseEnter={openUsage}
                  onMouseLeave={closeUsageAfterHover}
                >
                  {t('sessionStatus.usage')}
                </button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                side="top"
                className="w-64 rounded-2xl border-border/60 p-3 shadow-lg"
                onMouseEnter={openUsage}
                onMouseLeave={closeUsageAfterHover}
                onOpenAutoFocus={(event) => event.preventDefault()}
              >
                <p className="mb-2 text-[11px] text-muted-foreground">
                  {t('sessionStatus.recorded')}
                </p>
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[11px]">
                  {items.map((item) => (
                    <div key={item.key} className="contents">
                      <dt className="flex items-center gap-1.5 text-muted-foreground">
                        <item.Icon className="size-3 shrink-0" aria-hidden="true" />
                        {item.label}
                      </dt>
                      <dd className="text-right font-mono tabular-nums text-foreground">
                        {item.exactValue}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-2 border-t border-border pt-2 text-xs text-muted-foreground">
                  {t('sessionStatus.speed')} · {t('sessionStatus.speedHint')}
                </p>
              </PopoverContent>
            </Popover>
          ) : (
            <div
              ref={telemetryRef}
              className="flex min-w-0 items-center gap-x-3.5 font-mono text-[11px] tabular-nums text-muted-foreground/75"
              aria-label={t('sessionStatus.recorded')}
            >
              {items.map((item) => (
                <RadixTooltip.Root key={item.key}>
                  <RadixTooltip.Trigger asChild>
                    <span
                      tabIndex={0}
                      className="flex shrink-0 cursor-default items-center gap-1 rounded px-0.5 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                    >
                      <item.Icon className="size-3 shrink-0" aria-hidden="true" />
                      {item.value}
                    </span>
                  </RadixTooltip.Trigger>
                  <RadixTooltip.Portal>
                    <RadixTooltip.Content
                      side="top"
                      sideOffset={8}
                      className="z-50 max-w-64 rounded-xl border border-border/60 bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg"
                    >
                      <div className="font-medium text-foreground">{item.label}</div>
                      <div className="mt-0.5 font-mono tabular-nums text-muted-foreground">
                        {item.exactValue}
                      </div>
                      {item.hint ? (
                        <div className="mt-1 text-[11px] leading-snug text-muted-foreground/80">
                          {item.hint}
                        </div>
                      ) : null}
                    </RadixTooltip.Content>
                  </RadixTooltip.Portal>
                </RadixTooltip.Root>
              ))}
            </div>
          )}
        </div>
      </div>
    </RadixTooltip.Provider>
  )
}
