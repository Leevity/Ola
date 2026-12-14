import { useEffect, useState } from 'react'
import { AlertCircle, FolderOpen, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@renderer/lib/utils'
import {
  SURFACE_LOADING_DELAY_MS,
  createDelayedVisibilityController,
  resolveSurfaceView,
  type SurfaceState
} from './surface-state-model'

export type { SurfaceState } from './surface-state-model'

interface SurfaceStateViewProps {
  state: SurfaceState
  className?: string
  loadingDelayMs?: number
}

function SkeletonBar({ className }: { className?: string }): React.JSX.Element {
  return <div aria-hidden="true" className={cn('rounded-[6px] bg-(--desk-hover)', className)} />
}

export function SurfaceStateView({
  state,
  className,
  loadingDelayMs = SURFACE_LOADING_DELAY_MS
}: SurfaceStateViewProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [loadingVisible, setLoadingVisible] = useState(loadingDelayMs <= 0)

  useEffect(() => {
    if (state.kind !== 'loading') {
      setLoadingVisible(false)
      return
    }

    const controller = createDelayedVisibilityController(loadingDelayMs, setLoadingVisible)
    controller.start()
    return () => {
      controller.dispose()
    }
  }, [state.kind, loadingDelayMs])

  const view = resolveSurfaceView(state, loadingVisible)

  if (view.kind === 'hidden') {
    return (
      <div
        data-desk-surface="loading"
        aria-busy="true"
        role="status"
        aria-live="polite"
        aria-label={view.label}
        className={cn('flex h-full w-full flex-1', className)}
      />
    )
  }

  if (view.kind === 'skeleton') {
    return (
      <div
        data-desk-surface="loading"
        aria-busy="true"
        role="status"
        aria-live="polite"
        aria-label={view.label}
        className={cn(
          'flex h-full w-full flex-1 flex-col bg-(--desk-paper) px-6 py-6 text-(--desk-ink)',
          className
        )}
      >
        <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col gap-6">
          <div className="flex items-center justify-between gap-4 border-b border-(--desk-line) pb-4">
            <div className="space-y-2">
              <div className="text-[16px] leading-[24px] font-semibold text-(--desk-ink)">
                {view.label}
              </div>
              <div className="text-[12px] leading-[18px] text-(--desk-muted)">
                {t('surfaceState.loading', { defaultValue: 'Loading view…' })}
              </div>
            </div>
            <SkeletonBar className="h-7 w-24" />
          </div>

          <div className="grid gap-3">
            <SkeletonBar className="h-4 w-48" />
            <SkeletonBar className="h-10 w-full" />
            <SkeletonBar className="h-10 w-[86%]" />
          </div>

          <div className="grid gap-3 pt-2">
            <SkeletonBar className="h-4 w-36" />
            <SkeletonBar className="h-20 w-full" />
            <SkeletonBar className="h-20 w-[92%]" />
          </div>
        </div>
      </div>
    )
  }

  if (view.kind === 'empty') {
    const emptyState = state as Extract<SurfaceState, { kind: 'empty' }>
    return (
      <div
        data-desk-surface="empty"
        className={cn(
          'flex h-full w-full flex-1 items-center justify-center bg-(--desk-paper) p-8 text-center text-(--desk-ink)',
          className
        )}
      >
        <div className="flex max-w-md flex-col items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-[10px] border border-(--desk-line) bg-(--desk-raised) text-(--desk-muted)">
            <FolderOpen className="size-4" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h3 className="text-[16px] leading-[24px] font-semibold text-(--desk-ink)">
              {view.title}
            </h3>
            <p className="text-[14px] leading-[20px] text-(--desk-muted)">{view.detail}</p>
          </div>
          {view.hasAction && emptyState.action ? (
            <button
              type="button"
              onClick={emptyState.action}
              className="mt-1 inline-flex h-8 items-center justify-center rounded-[6px] bg-(--desk-action) px-3.5 text-[14px] leading-[20px] font-medium text-(--desk-on-action) transition-opacity duration-120 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--desk-action)"
            >
              {emptyState.actionLabel ?? t('surfaceState.continue', { defaultValue: 'Continue' })}
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  const errorState = state as Extract<SurfaceState, { kind: 'error' }>
  return (
    <div
      data-desk-surface="error"
      role="alert"
      className={cn(
        'flex h-full w-full flex-1 items-center justify-center bg-(--desk-paper) p-8 text-center text-(--desk-ink)',
        className
      )}
    >
      <div className="flex max-w-md flex-col items-center gap-3">
        <div className="flex size-10 items-center justify-center rounded-[10px] border border-(--desk-line) bg-(--desk-raised) text-(--desk-danger)">
          <AlertCircle className="size-4" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h3 className="text-[16px] leading-[24px] font-semibold text-(--desk-ink)">
            {view.title}
          </h3>
          <p className="text-[14px] leading-[20px] text-(--desk-muted)">{view.detail}</p>
        </div>
        {view.hasRetry && errorState.retry ? (
          <button
            type="button"
            onClick={errorState.retry}
            className="mt-1 inline-flex h-8 items-center justify-center gap-1.5 rounded-[6px] bg-(--desk-action) px-3.5 text-[14px] leading-[20px] font-medium text-(--desk-on-action) transition-opacity duration-120 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--desk-action)"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            <span>
              {errorState.retryLabel ?? t('surfaceState.retry', { defaultValue: 'Try again' })}
            </span>
          </button>
        ) : null}
      </div>
    </div>
  )
}
