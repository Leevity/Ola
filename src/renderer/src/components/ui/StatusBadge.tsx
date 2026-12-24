import * as React from 'react'
import { cn } from '@renderer/lib/utils'
import {
  sanitizeBadgeText,
  STATUS_BADGE_STYLES,
  type StatusBadgeKind
} from '@renderer/lib/status-badge-model'

export interface StatusBadgeProps {
  kind: StatusBadgeKind
  label?: string
  title?: string
  pulse?: boolean
  onClick?: () => void
  className?: string
  'data-testid'?: string
}

export function StatusBadge({
  kind,
  label,
  title,
  pulse = false,
  onClick,
  className,
  'data-testid': testId
}: StatusBadgeProps): React.JSX.Element {
  const style = STATUS_BADGE_STYLES[kind]
  const safeLabel = sanitizeBadgeText(label ?? style.defaultLabel, style.defaultLabel)
  const safeTitle = title ? sanitizeBadgeText(title, safeLabel) : safeLabel

  const baseClass = cn(
    'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4 transition-colors',
    style.pillClass,
    onClick && 'cursor-pointer hover:brightness-95 dark:hover:brightness-110',
    className
  )

  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn('size-1.5 shrink-0 rounded-full', style.dotClass, pulse && 'animate-pulse')}
      />
      <span className="max-w-[140px] truncate">{safeLabel}</span>
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={safeTitle}
        data-testid={testId}
        data-status-kind={kind}
        className={baseClass}
      >
        {content}
      </button>
    )
  }

  return (
    <span title={safeTitle} data-testid={testId} data-status-kind={kind} className={baseClass}>
      {content}
    </span>
  )
}
