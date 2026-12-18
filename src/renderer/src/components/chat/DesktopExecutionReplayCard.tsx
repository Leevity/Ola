import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CheckCircle2,
  ChevronDown,
  Eye,
  ExternalLink,
  Monitor,
  MousePointerClick,
  OctagonX,
  PauseCircle,
  Sparkles,
  XCircle
} from 'lucide-react'
import type { DesktopExecutionTrace, DesktopReplayStep } from './desktop-replay-trace'
import { ImagePreview } from './ImagePreview'
import { SaveDesktopWorkflowSkillDialog } from './SaveDesktopWorkflowSkillDialog'

interface DesktopExecutionReplayCardProps {
  trace: DesktopExecutionTrace
  userPrompt?: string
  assistantSummary?: string
}

function formatDuration(ms?: number): string | null {
  if (ms === undefined || !Number.isFinite(ms)) return null
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function ToolIcon({ tool }: { tool: DesktopReplayStep['tool'] }): React.JSX.Element {
  if (tool === 'desktop_observe') return <Eye className="size-3.5 text-muted-foreground" />
  if (tool === 'desktop_open') return <ExternalLink className="size-3.5 text-muted-foreground" />
  if (tool === 'desktop_guide') return <Sparkles className="size-3.5 text-muted-foreground" />
  if (tool === 'desktop_stop') return <OctagonX className="size-3.5 text-muted-foreground" />
  return <MousePointerClick className="size-3.5 text-muted-foreground" />
}

function StepStatusBadge({ status }: { status: DesktopReplayStep['status'] }): React.JSX.Element {
  if (status === 'completed') return <CheckCircle2 className="size-3.5 text-emerald-500" />
  if (status === 'error') return <XCircle className="size-3.5 text-rose-500" />
  if (status === 'paused') return <PauseCircle className="size-3.5 text-amber-500" />
  return <span className="size-2.5 animate-pulse rounded-full bg-sky-500" />
}

export function DesktopExecutionReplayCard({
  trace,
  userPrompt,
  assistantSummary
}: DesktopExecutionReplayCardProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const [expanded, setExpanded] = useState(false)
  const [openDetails, setOpenDetails] = useState<Record<string, boolean>>({})
  const [saveOpen, setSaveOpen] = useState(false)

  const statusDotClass =
    trace.status === 'completed'
      ? 'bg-emerald-500'
      : trace.status === 'partial_error'
        ? 'bg-amber-500'
        : trace.status === 'error'
          ? 'bg-rose-500'
          : 'bg-zinc-400'

  const durationText = formatDuration(trace.totalDurationMs)
  const appsSummary = trace.targetApps.slice(0, 2).join(', ')
  const metaParts = [
    appsSummary || null,
    t('desktopReplay.stepCount', { count: trace.totalSteps, defaultValue: '{{count}} steps' }),
    durationText
  ].filter(Boolean)

  const toggleDetail = (id: string): void => {
    setOpenDetails((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  return (
    <>
      <div className="mt-2.5 overflow-hidden rounded-xl border border-border/70 bg-muted/20 text-xs">
        {/* Compact summary header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Monitor className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="font-medium text-foreground">
              {t('desktopReplay.title', { defaultValue: 'Desktop Control Replay' })}
            </span>
            <span className={`size-2 shrink-0 rounded-full ${statusDotClass}`} />
            <span className="truncate text-[11px] text-muted-foreground">
              {metaParts.join(' · ')}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {trace.completedSteps > 0 && (
              <button
                type="button"
                onClick={() => setSaveOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted"
              >
                <Sparkles className="size-3 text-primary" />
                <span>{t('desktopReplay.saveAsSkill', { defaultValue: 'Save as Skill' })}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span>
                {expanded
                  ? t('desktopReplay.collapse', { defaultValue: 'Collapse' })
                  : t('desktopReplay.viewSteps', { defaultValue: 'View Steps' })}
              </span>
              <ChevronDown
                className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Expanded timeline */}
        {expanded && (
          <div className="border-t border-border/60 bg-background/60 px-3.5 py-2.5">
            <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
              {trace.steps.map((step) => {
                const detailOpen = Boolean(openDetails[step.id])
                const stepDuration = formatDuration(step.durationMs)
                return (
                  <div
                    key={step.id}
                    className="rounded-lg border border-border/50 bg-background px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10px] text-muted-foreground">
                          #{step.index}
                        </span>
                        <ToolIcon tool={step.tool} />
                        <span className="truncate font-medium text-foreground">{step.label}</span>
                        {step.targetApp && (
                          <span className="hidden rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline">
                            {step.targetApp}
                          </span>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {stepDuration && (
                          <span className="font-mono text-[10px] text-muted-foreground">
                            {stepDuration}
                          </span>
                        )}
                        <StepStatusBadge status={step.status} />
                        <button
                          type="button"
                          onClick={() => toggleDetail(step.id)}
                          className="text-[10px] text-muted-foreground hover:text-foreground"
                        >
                          {detailOpen
                            ? t('desktopReplay.hideDetails', { defaultValue: 'Hide' })
                            : t('desktopReplay.details', { defaultValue: 'Details' })}
                        </button>
                      </div>
                    </div>

                    {step.subSteps.length > 0 && (
                      <ul className="mt-1.5 space-y-0.5 pl-7 text-[11px] text-muted-foreground">
                        {step.subSteps.map((sub, idx) => (
                          <li key={`${step.id}-sub-${idx}`}>• {sub}</li>
                        ))}
                      </ul>
                    )}

                    {step.error && (
                      <div className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-600 dark:text-rose-400">
                        {step.error}
                      </div>
                    )}

                    {detailOpen && (
                      <div className="mt-2 space-y-2 border-t border-border/50 pt-2">
                        {step.images.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {step.images.map((img, idx) => {
                              const src =
                                img.source.type === 'base64' && img.source.data
                                  ? `data:${img.source.mediaType || 'image/jpeg'};base64,${img.source.data}`
                                  : (img.source.url ?? '')
                              if (!src && !img.source.filePath) return null
                              return (
                                <ImagePreview
                                  key={`${step.id}-img-${idx}`}
                                  src={src}
                                  filePath={img.source.filePath}
                                  alt={`Desktop screenshot ${idx + 1}`}
                                />
                              )
                            })}
                          </div>
                        )}
                        <pre className="max-h-36 overflow-auto rounded bg-muted/40 p-2 font-mono text-[10px] text-muted-foreground">
                          {JSON.stringify(
                            {
                              input: step.sanitizedInput,
                              ...(step.parsedOutput ? { output: step.parsedOutput } : {})
                            },
                            null,
                            2
                          )}
                        </pre>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {trace.completedSteps > 0 && (
              <div className="mt-2.5 flex justify-end border-t border-border/50 pt-2">
                <button
                  type="button"
                  onClick={() => setSaveOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/15"
                >
                  <Sparkles className="size-3" />
                  <span>
                    {t('desktopReplay.saveReusableSkill', {
                      defaultValue: 'Save as Reusable Workflow Skill'
                    })}
                  </span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <SaveDesktopWorkflowSkillDialog
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        trace={trace}
        userPrompt={userPrompt}
        assistantSummary={assistantSummary}
      />
    </>
  )
}
