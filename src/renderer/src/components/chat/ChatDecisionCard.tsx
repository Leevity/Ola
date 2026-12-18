import * as React from 'react'
import { Check } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

export type ChatDecisionTone = 'default' | 'warning' | 'danger' | 'success'

export function ChatDecisionCard({
  tone = 'default',
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & {
  tone?: ChatDecisionTone
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'overflow-hidden rounded-2xl border bg-[var(--desk-raised)] text-[var(--desk-ink)] shadow-[0_1px_2px_rgba(32,42,37,0.04)]',
        tone === 'default' && 'border-[var(--desk-line)]',
        tone === 'warning' &&
          'border-[color-mix(in_srgb,var(--desk-warning)_38%,var(--desk-line))]',
        tone === 'danger' && 'border-[color-mix(in_srgb,var(--desk-danger)_40%,var(--desk-line))]',
        tone === 'success' &&
          'border-[color-mix(in_srgb,var(--desk-success)_35%,var(--desk-line))]',
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export function ChatDecisionHeader({
  title,
  subtitle,
  leading,
  badge,
  right,
  className
}: {
  title: React.ReactNode
  subtitle?: React.ReactNode
  leading?: React.ReactNode
  badge?: React.ReactNode
  right?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2.5 border-b border-[var(--desk-line)] bg-[var(--desk-shell)] px-4 py-2.5',
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {leading ? <span className="shrink-0">{leading}</span> : null}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-semibold leading-snug text-[var(--desk-ink)]">
              {title}
            </span>
            {badge}
          </div>
          {subtitle ? (
            <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--desk-muted)]">{subtitle}</p>
          ) : null}
        </div>
      </div>
      {right ? <div className="flex shrink-0 items-center gap-1.5">{right}</div> : null}
    </div>
  )
}

export function ChatDecisionPill({
  tone = 'default',
  className,
  children
}: {
  tone?: 'default' | 'accent' | 'warning' | 'danger' | 'success'
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium leading-none',
        tone === 'default' &&
          'border-[var(--desk-line)] bg-[var(--desk-raised)] text-[var(--desk-muted)]',
        tone === 'accent' &&
          'border-[color-mix(in_srgb,var(--desk-action)_32%,var(--desk-line))] bg-[var(--desk-selected)] text-[var(--desk-on-selected)]',
        tone === 'warning' &&
          'border-[color-mix(in_srgb,var(--desk-warning)_35%,var(--desk-line))] bg-[color-mix(in_srgb,var(--desk-warning)_10%,var(--desk-raised))] text-[var(--desk-warning)]',
        tone === 'danger' &&
          'border-[color-mix(in_srgb,var(--desk-danger)_35%,var(--desk-line))] bg-[color-mix(in_srgb,var(--desk-danger)_10%,var(--desk-raised))] text-[var(--desk-danger)]',
        tone === 'success' &&
          'border-[color-mix(in_srgb,var(--desk-success)_35%,var(--desk-line))] bg-[color-mix(in_srgb,var(--desk-success)_10%,var(--desk-raised))] text-[var(--desk-success)]',
        className
      )}
    >
      {children}
    </span>
  )
}

export function ChatDecisionOptionRow({
  indexLabel,
  title,
  description,
  badges,
  selected,
  multiSelect = false,
  disabled = false,
  onClick,
  onDoubleClick,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  className
}: {
  indexLabel?: number | string
  title: React.ReactNode
  description?: React.ReactNode
  badges?: React.ReactNode
  selected: boolean
  multiSelect?: boolean
  disabled?: boolean
  onClick?: () => void
  onDoubleClick?: () => void
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onFocus?: () => void
  onBlur?: () => void
  className?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      role={multiSelect ? 'checkbox' : 'radio'}
      aria-checked={selected}
      disabled={disabled}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onFocus={onFocus}
      onBlur={onBlur}
      className={cn(
        'flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors',
        selected
          ? 'border-[color-mix(in_srgb,var(--desk-action)_45%,var(--desk-line))] bg-[var(--desk-selected)] text-[var(--desk-on-selected)]'
          : 'border-transparent bg-transparent text-[var(--desk-ink)] hover:border-[var(--desk-line)] hover:bg-[var(--desk-hover)]',
        disabled && 'cursor-not-allowed opacity-50',
        className
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex size-5 shrink-0 items-center justify-center border text-[11px] font-medium transition-colors',
          multiSelect ? 'rounded-md' : 'rounded-full',
          selected
            ? 'border-[var(--desk-action)] bg-[var(--desk-action)] text-[var(--desk-on-action)]'
            : 'border-[var(--desk-line)] bg-[var(--desk-raised)] text-[var(--desk-muted)]'
        )}
      >
        {multiSelect && selected ? (
          <Check className="size-3 stroke-[2.5]" />
        ) : indexLabel !== undefined ? (
          indexLabel
        ) : selected ? (
          <Check className="size-3 stroke-[2.5]" />
        ) : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              'text-[13.5px] font-medium leading-snug',
              selected ? 'text-[var(--desk-on-selected)]' : 'text-[var(--desk-ink)]'
            )}
          >
            {title}
          </span>
          {badges}
        </div>
        {description ? (
          <p
            className={cn(
              'mt-0.5 text-[12px] leading-snug',
              selected
                ? 'text-[color-mix(in_srgb,var(--desk-on-selected)_82%,transparent)]'
                : 'text-[var(--desk-muted)]'
            )}
          >
            {description}
          </p>
        ) : null}
      </div>
    </button>
  )
}

export function ChatDecisionFooter({
  hint,
  actions,
  className
}: {
  hint?: React.ReactNode
  actions: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-2 border-t border-[var(--desk-line)] bg-[var(--desk-shell)] px-4 py-2.5',
        className
      )}
    >
      <div className="text-[11.5px] text-[var(--desk-muted)]">{hint}</div>
      <div className="flex items-center gap-2">{actions}</div>
    </div>
  )
}

export function ChatDecisionButton({
  variant = 'secondary',
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost'
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-45',
        variant === 'primary' &&
          'bg-[var(--desk-action)] text-[var(--desk-on-action)] hover:opacity-90',
        variant === 'secondary' &&
          'border border-[var(--desk-line)] bg-[var(--desk-raised)] text-[var(--desk-ink)] hover:bg-[var(--desk-hover)]',
        variant === 'ghost' &&
          'text-[var(--desk-muted)] hover:bg-[var(--desk-hover)] hover:text-[var(--desk-ink)]',
        className
      )}
      {...props}
    >
      {children}
    </button>
  )
}
