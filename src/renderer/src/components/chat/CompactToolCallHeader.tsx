import * as React from 'react'
import { Check, Loader2, X } from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import type { ToolCallStatus } from '@renderer/lib/agent/types'
import { RowChevron, RowIcon } from './ExecutionSurface'

export type CompactBadgeTone = 'default' | 'blue' | 'amber' | 'green' | 'red'

export interface CompactToolHeaderBadge {
  label: string
  tone?: CompactBadgeTone
}

export interface CompactToolHeaderModel {
  icon: React.ReactNode
  primary: string
  secondary?: string
  badges: CompactToolHeaderBadge[]
  statusBadge?: React.ReactNode
  title: string
  toolLabel?: string
  namespace?: string
}

interface CompactToolCallHeaderProps {
  model: CompactToolHeaderModel
  status: ToolCallStatus | 'completed'
  statusLabel: string | null
  hasError: boolean
  errorTitle?: string | null
  elapsed: string | null
  open: boolean
}

function CompactLifecycleGlyph({
  status
}: {
  status: ToolCallStatus | 'completed'
}): React.JSX.Element | null {
  if (status === 'running' || status === 'streaming' || status === 'pending_approval') {
    return <Loader2 className="size-[13px] animate-spin" />
  }
  if (status === 'error') return <X className="size-[13px]" />
  if (status === 'completed') return <Check className="size-[13px]" />
  return null
}

/**
 * The compact tool row, on the shared borderless grammar: 26px minimum height, the common
 * `pl-[21px]` indent, a 13px glyph, no coloured shell and no nested border. Tool categories
 * used to carry a rainbow of status colours; a failure now tints only the action verb, so a
 * long chain reads as one quiet surface.
 */
export function CompactToolCallHeader({
  model,
  status,
  statusLabel,
  hasError,
  errorTitle,
  elapsed,
  open
}: CompactToolCallHeaderProps): React.JSX.Element {
  const hasLifecycleGlyph =
    status === 'running' ||
    status === 'streaming' ||
    status === 'pending_approval' ||
    status === 'error' ||
    status === 'completed'
  const lifecycleGlyph = hasLifecycleGlyph ? <CompactLifecycleGlyph status={status} /> : null
  const toolLabel = model.toolLabel ?? model.primary
  const primaryDetail = model.toolLabel && model.primary !== model.toolLabel ? model.primary : ''
  const detailText = [primaryDetail, model.secondary].filter(Boolean).join(' · ')
  const shouldPulseToolName = status === 'running' || status === 'streaming'

  const firstErrorLine =
    hasError && errorTitle && !open
      ? (errorTitle
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) ?? '')
      : ''

  return (
    <div className="min-w-0">
      <div
        className={cn(
          'group/row flex min-h-[26px] min-w-0 items-center gap-2 bg-transparent py-0.5 pl-[21px] pr-1 text-left transition-colors',
          open && 'bg-foreground/[0.03]'
        )}
        title={model.title}
      >
        <RowIcon className="text-muted-foreground" aria-hidden="true">
          {lifecycleGlyph ?? (
            <span className="flex size-[13px] items-center justify-center [&_svg]:size-[13px]">
              {model.icon}
            </span>
          )}
        </RowIcon>
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          {model.namespace ? (
            <>
              <span className="shrink-0 text-[12px] text-muted-foreground/55">
                {model.namespace}
              </span>
              <span className="shrink-0 text-muted-foreground/40">&gt;</span>
            </>
          ) : null}
          {/* Action verb: muted by default, and the only thing a failure tints. */}
          <span
            className={cn(
              'shrink-0 font-mono text-[12px]',
              shouldPulseToolName
                ? [
                    'tool-name-live-pulse',
                    status === 'running'
                      ? 'tool-name-live-pulse--running'
                      : 'tool-name-live-pulse--streaming'
                  ]
                : hasError
                  ? 'text-destructive'
                  : 'text-muted-foreground'
            )}
          >
            {toolLabel}
          </span>
          {/* Target: the main text of the row, never tinted by a failure. */}
          {detailText ? (
            <span className="min-w-0 truncate text-[12px] text-foreground">{detailText}</span>
          ) : null}
        </span>
        {statusLabel ? (
          <span className="hidden shrink-0 text-[11px] text-muted-foreground/70 sm:inline-flex">
            {statusLabel}
          </span>
        ) : null}
        {model.statusBadge}
        {model.badges.slice(0, 2).map((badge) => (
          <span
            key={badge.label}
            className="hidden shrink-0 text-[11px] text-muted-foreground/60 md:inline-flex"
          >
            {badge.label}
          </span>
        ))}
        {elapsed ? (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/60">
            {elapsed}
          </span>
        ) : null}
        <RowChevron expanded={open} />
      </div>
      {firstErrorLine ? (
        <div
          className="truncate pb-0.5 pl-[21px] pr-2 font-mono text-[11px] leading-4 text-destructive/85"
          title={errorTitle ?? undefined}
        >
          {firstErrorLine}
        </div>
      ) : null}
    </div>
  )
}
