import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, Info, RotateCcw } from 'lucide-react'
import { cn } from '@renderer/lib/utils'
import { Input } from '@renderer/components/ui/input'
import { Button } from '@renderer/components/ui/button'

export const SETTINGS_PANEL_CLASS = 'w-full space-y-6'
export const SETTINGS_CARD_CLASS = 'rounded-[14px] border border-border/60 bg-card/50 p-4'

export interface SettingsSegmentedTabItem {
  id: string
  label: string
}

export function SettingsSegmentedTabs({
  tabs,
  active,
  onChange,
  className
}: {
  tabs: readonly SettingsSegmentedTabItem[]
  active: string
  onChange: (id: string) => void
  className?: string
}): React.JSX.Element {
  return (
    <div
      data-settings-hub-tabs
      className={cn(
        'flex shrink-0 items-center border-b border-border/50 bg-background px-5 py-2.5',
        className
      )}
    >
      <div
        role="tablist"
        className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-full border border-border/70 bg-muted/30 p-0.5"
      >
        {tabs.map((tab) => {
          const isActive = active === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-pressed={isActive}
              onClick={() => onChange(tab.id)}
              className={cn(
                'rounded-full px-3 py-1 text-[12px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {tab.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface SettingsErrorBoundaryProps {
  label: string
  resetKey: string
  children: ReactNode
}

interface SettingsErrorBoundaryState {
  hasError: boolean
  errorMessage: string | null
}

export class SettingsErrorBoundary extends Component<
  SettingsErrorBoundaryProps,
  SettingsErrorBoundaryState
> {
  state: SettingsErrorBoundaryState = {
    hasError: false,
    errorMessage: null
  }

  static getDerivedStateFromError(error: unknown): SettingsErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error instanceof Error ? error.message : String(error)
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[settings:${this.props.label}] panel render error`, error, info)
  }

  componentDidUpdate(prevProps: SettingsErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: null })
    }
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: null })
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex h-full min-h-[240px] flex-col items-center justify-center p-6 text-center">
          <div className="max-w-md space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5">
            <div className="mx-auto flex size-9 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="size-4" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                Failed to render settings section
              </p>
              {this.state.errorMessage ? (
                <p className="break-words text-xs text-muted-foreground">
                  {this.state.errorMessage}
                </p>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 text-xs"
              onClick={this.handleRetry}
            >
              <RotateCcw className="size-3.5" />
              Retry
            </Button>
          </div>
        </div>
      )
    }

    return this.props.children
  }
}

export function DraftInput({
  value,
  onCommit,
  transform,
  placeholder,
  ariaLabel,
  ariaDescribedBy,
  id,
  type = 'text',
  disabled = false,
  className,
  min,
  max,
  step
}: {
  value: string
  onCommit: (next: string) => void
  transform?: (draft: string) => string | null
  placeholder?: string
  ariaLabel?: string
  ariaDescribedBy?: string
  id?: string
  type?: string
  disabled?: boolean
  className?: string
  min?: number
  max?: number
  step?: number
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  const [invalid, setInvalid] = useState(false)
  const focusedRef = useRef(false)

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(value)
      setInvalid(false)
    }
  }, [value])

  const commit = (raw: string): void => {
    const next = transform ? transform(raw) : raw
    if (next === null) {
      setDraft(value)
      setInvalid(true)
      window.setTimeout(() => setInvalid(false), 1200)
      return
    }
    setInvalid(false)
    setDraft(next)
    if (next !== value) {
      onCommit(next)
    }
  }

  return (
    <Input
      id={id}
      type={type}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      aria-invalid={invalid || undefined}
      min={min}
      max={max}
      step={step}
      className={cn(invalid && 'border-destructive focus-visible:ring-destructive', className)}
      onFocus={() => {
        focusedRef.current = true
      }}
      onChange={(e) => {
        setDraft(e.target.value)
        if (invalid) setInvalid(false)
      }}
      onBlur={() => {
        focusedRef.current = false
        commit(draft)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          commit(draft)
          ;(e.currentTarget as HTMLInputElement).blur()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          setDraft(value)
          setInvalid(false)
          ;(e.currentTarget as HTMLInputElement).blur()
        }
      }}
    />
  )
}

export function SettingGroup({
  title,
  children,
  className
}: {
  title?: string
  children: ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <section className={cn('pt-2', className)}>
      {title ? (
        <h3 className="px-1 pb-1 pt-3 text-[11.5px] font-medium text-muted-foreground/80">
          {title}
        </h3>
      ) : null}
      {children}
    </section>
  )
}

export function SettingRow({
  title,
  description,
  children,
  wide = false,
  last = false,
  className
}: {
  title: string
  description?: ReactNode
  children?: ReactNode
  wide?: boolean
  last?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex items-center gap-6 py-4',
        !last && 'border-b border-border/50',
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        {description !== undefined ? (
          <p className="mt-1 text-[12px] leading-[1.5] text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children !== undefined ? (
        <div className={cn('flex shrink-0 justify-end', wide && 'w-[280px] sm:w-[318px]')}>
          {children}
        </div>
      ) : null}
    </div>
  )
}

export function SettingField({
  title,
  description,
  children,
  last = false,
  className
}: {
  title: string
  description?: ReactNode
  children: ReactNode
  last?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('py-4', !last && 'border-b border-border/50', className)}>
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      {description !== undefined ? (
        <p className="mt-1 text-[12px] leading-[1.5] text-muted-foreground">{description}</p>
      ) : null}
      <div className="mt-3">{children}</div>
    </div>
  )
}

export function SettingSubRow({
  title,
  children,
  disabled = false,
  className
}: {
  title: string
  children: ReactNode
  disabled?: boolean
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('flex items-center gap-6 py-2.5 pl-4', disabled && 'opacity-45', className)}>
      <p className="min-w-0 flex-1 text-[12.5px] text-muted-foreground">{title}</p>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function SettingsPageHeader({
  title,
  titleId,
  description,
  icon: Icon,
  action,
  className
}: {
  title: string
  titleId?: string
  description?: string
  icon?: React.ComponentType<{ className?: string }>
  action?: ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <header className={cn('flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {Icon ? <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" /> : null}
        <div className="min-w-0">
          <h2 id={titleId} className="text-[15px] font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {description ? (
            <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{description}</p>
          ) : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  )
}

export function SettingsSectionCard({
  title,
  description,
  children,
  className,
  action,
  icon: Icon
}: {
  title: string
  description?: string
  children: ReactNode
  className?: string
  action?: ReactNode
  icon?: React.ComponentType<{ className?: string }>
}): React.JSX.Element {
  return (
    <section className={cn(SETTINGS_CARD_CLASS, className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2">
          {Icon ? (
            <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          ) : null}
          <div className="min-w-0">
            <h3 className="text-[13px] font-semibold text-foreground">{title}</h3>
            {description ? (
              <p className="mt-1 text-[12px] leading-[1.5] text-muted-foreground">{description}</p>
            ) : null}
          </div>
        </div>
        {action}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  )
}

export function SettingsField({
  label,
  description,
  children,
  className
}: {
  label: string
  description?: string
  children: ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-4', className)}>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">{label}</p>
        {description ? (
          <p className="mt-1 text-[12px] leading-[1.5] text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

export function SettingsEmptyState({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="rounded-lg border border-dashed border-border/70 px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  )
}

export function SettingsSafetyNotice({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-[0.8125rem] leading-5 text-muted-foreground">
      <AlertTriangle
        className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
        aria-hidden="true"
      />
      <p>{children}</p>
    </div>
  )
}

export function SettingsInfoNotice({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex gap-2 rounded-lg border border-border/60 bg-muted/10 p-3 text-[0.8125rem] leading-5 text-muted-foreground">
      <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
      <p>{children}</p>
    </div>
  )
}

export function SettingsPanelSection({
  title,
  description,
  children,
  className
}: {
  title: string
  description?: string
  children: ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <section className={cn('space-y-4', className)}>
      <div>
        <h3 className="text-[0.9375rem] font-semibold text-foreground/90">{title}</h3>
        {description ? (
          <p className="mt-1 text-[0.8125rem] leading-5 text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children}
    </section>
  )
}
