import * as React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@renderer/lib/utils'

/**
 * Shared borderless grammar for every execution-stream row: thinking, tool calls, sub-agents,
 * groups and run summaries. A row is transparent, has no shadow and no nested border, so a
 * whole execution chain reads as one surface instead of a stack of cards.
 */
export function ExecutionSurface({
  className,
  ...props
}: React.ComponentProps<'div'>): React.JSX.Element {
  return <div className={cn('min-w-0 text-[13px] leading-5', className)} {...props} />
}

/**
 * One execution row. `pl-[21px]` is the shared left indent: a 13px icon plus 8px of spacing,
 * so every row in a run starts its text on the same column.
 */
export function ExecutionRow({
  className,
  ...props
}: React.ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      className={cn(
        'group/row flex min-h-[26px] w-full items-center gap-2 bg-transparent py-0.5 pl-[21px] pr-1 text-left',
        className
      )}
      {...props}
    />
  )
}

export function RowIcon({
  className,
  children,
  ...props
}: React.ComponentProps<'span'>): React.JSX.Element {
  return (
    <span
      className={cn('flex size-[13px] shrink-0 items-center justify-center', className)}
      {...props}
    >
      {children}
    </span>
  )
}

export type RowTextTone = 'action' | 'target' | 'meta'

const ROW_TEXT_TONE: Record<RowTextTone, string> = {
  action: 'text-muted-foreground',
  target: 'text-foreground',
  meta: 'text-muted-foreground/60'
}

/**
 * Three brightness tiers: the action verb, the target the verb acted on, and the trailing
 * directory or extra detail. A failed call tints only the action verb, never the file name.
 */
export function RowText({
  tone = 'target',
  failed = false,
  className,
  ...props
}: React.ComponentProps<'span'> & { tone?: RowTextTone; failed?: boolean }): React.JSX.Element {
  return (
    <span
      className={cn(
        'min-w-0',
        ROW_TEXT_TONE[tone],
        failed && tone === 'action' && 'text-destructive',
        className
      )}
      {...props}
    />
  )
}

/** Hidden until the row is hovered or expanded, so a long chain stays visually quiet. */
export function RowChevron({
  expanded,
  className,
  ...props
}: React.ComponentProps<'span'> & { expanded: boolean }): React.JSX.Element {
  return (
    <span
      className={cn(
        'flex size-3.5 shrink-0 items-center justify-center opacity-0 transition-opacity group-hover/row:opacity-60',
        expanded && 'rotate-90 opacity-60',
        className
      )}
      {...props}
    >
      <ChevronRight className="size-3" aria-hidden="true" />
    </span>
  )
}

/**
 * Diff statistics for a row: the Unicode minus (U+2212) is the same width as `+` in a
 * monospace column, and a side with no changes is not drawn at all, so a pure addition never
 * reads as `+3 −0`. Both sides empty renders nothing.
 */
export function DiffStat({
  added,
  removed,
  className,
  addedClassName,
  removedClassName
}: {
  added: number
  removed: number
  className?: string
  addedClassName?: string
  removedClassName?: string
}): React.JSX.Element | null {
  if (added <= 0 && removed <= 0) return null
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1', className)}>
      {added > 0 ? <span className={addedClassName}>+{added}</span> : null}
      {removed > 0 ? <span className={removedClassName}>−{removed}</span> : null}
    </span>
  )
}
