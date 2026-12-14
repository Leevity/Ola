import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle, ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import { cn } from '@renderer/lib/utils'
import { useAgentStore } from '@renderer/stores/agent-store'
import {
  useRuntimeProjectionStore,
  type RuntimeProjectionStatus
} from '@renderer/stores/runtime-projection-store'
import { deriveCue, getCueStageKey, type Cue } from './run-cue'

interface RunCueProps {
  sessionId: string
  fullWidth?: boolean
  showStopButton?: boolean
  onStop?: () => void
  onOpenExecution?: () => void
  onFocusInteraction?: () => void
}

function resolveStageLabel(
  cue: Cue,
  status: RuntimeProjectionStatus,
  t: (key: string, options?: Record<string, unknown>) => string
): string {
  if (cue === 'needsInput') {
    return t('runCue.needsInput', {
      defaultValue: 'Action required — approval needed below'
    })
  }
  if (cue === 'failed') {
    return t('runCue.failed', {
      defaultValue: 'Run failed — inspect the execution record for details'
    })
  }
  if (cue === 'partial') {
    return t('runCue.partial', {
      defaultValue: 'Partially completed — review the output before continuing'
    })
  }
  if (cue === 'running') {
    if (status === 'preparing') {
      return t('runCue.preparing', { defaultValue: 'Preparing run…' })
    }
    if (status === 'executing') {
      return t('runCue.executing', { defaultValue: 'Running tools…' })
    }
    if (status === 'summarizing') {
      return t('runCue.summarizing', { defaultValue: 'Summarizing results…' })
    }
    return t('runCue.thinking', { defaultValue: 'Thinking…' })
  }
  return ''
}

export function RunCue({
  sessionId,
  fullWidth = false,
  onOpenExecution,
  onFocusInteraction
}: RunCueProps): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const status = useRuntimeProjectionStore(
    (state) => state.projections[sessionId]?.status ?? 'idle'
  )
  const pending = useAgentStore(
    (state) => selectSessionPendingApproval(state, sessionId).pendingApprovalCount > 0
  )
  const cue = deriveCue(status, pending)
  const stageKey = getCueStageKey(cue, status)
  const [interactionVisible, setInteractionVisible] = useState(true)
  const [announcement, setAnnouncement] = useState('')
  const lastAnnouncedStageRef = useRef<string>('none')

  useEffect(() => {
    if (cue !== 'needsInput') {
      setInteractionVisible(true)
      return
    }
    const target = document.querySelector<HTMLElement>(
      `[data-interaction-panel-session="${CSS.escape(sessionId)}"]`
    )
    if (!target || typeof IntersectionObserver === 'undefined') {
      setInteractionVisible(Boolean(target))
      return
    }
    const rect = target.getBoundingClientRect()
    const inView = rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
    setInteractionVisible(inView)

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        setInteractionVisible(Boolean(entry?.isIntersecting))
      },
      { threshold: 0.1 }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [cue, sessionId])

  const label = useMemo(() => resolveStageLabel(cue, status, t), [cue, status, t])

  useEffect(() => {
    if (stageKey === lastAnnouncedStageRef.current) return
    lastAnnouncedStageRef.current = stageKey
    setAnnouncement(cue === 'none' ? '' : label)
  }, [cue, label, stageKey])

  if (cue === 'none') {
    return null
  }

  // Keep running status accessible to screen readers without rendering a floating banner above the composer.
  if (cue === 'running') {
    return (
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    )
  }

  // While InteractionPanel is already visible in viewport, let it own the needsInput surface.
  if (cue === 'needsInput' && interactionVisible) {
    return (
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    )
  }

  const toneClass =
    cue === 'failed'
      ? 'border-(--desk-danger)/35 text-(--desk-danger)'
      : cue === 'partial' || cue === 'needsInput'
        ? 'border-(--desk-warning)/35 text-(--desk-warning)'
        : 'border-(--desk-line) text-(--desk-ink)'

  return (
    <div
      data-run-cue={cue}
      className={cn(
        'mx-auto w-full shrink-0 px-4 pb-2',
        fullWidth ? 'max-w-none' : 'max-w-[820px]'
      )}
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={cn(
          'flex items-center justify-between gap-3 rounded-[10px] border bg-(--desk-raised) px-3 py-2 text-[13px] leading-[20px]',
          toneClass
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {cue === 'needsInput' ? (
            <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
          ) : cue === 'failed' ? (
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate font-medium">{announcement || label}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {cue === 'needsInput' && onFocusInteraction ? (
            <button
              type="button"
              onClick={onFocusInteraction}
              className="rounded-[6px] bg-(--desk-action) px-2.5 py-1 text-[12px] leading-[18px] font-medium text-(--desk-on-action) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--desk-action)"
            >
              {t('runCue.focusApproval', { defaultValue: 'Review approval' })}
            </button>
          ) : null}

          {(cue === 'failed' || cue === 'partial') && onOpenExecution ? (
            <button
              type="button"
              onClick={onOpenExecution}
              className="rounded-[6px] border border-(--desk-line) bg-(--desk-shell) px-2.5 py-1 text-[12px] leading-[18px] font-medium text-(--desk-ink) hover:bg-(--desk-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--desk-action)"
            >
              {t('runCue.executionRecord', { defaultValue: 'Execution record' })}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
