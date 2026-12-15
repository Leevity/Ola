import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Loader2,
  SquareTerminal,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { TodoStatusList } from '@renderer/components/chat/TodoCard'
import { selectSessionScopedAgentState } from '@renderer/lib/agent/session-scoped-agent-state'
import { cn } from '@renderer/lib/utils'
import { formatDurationMs } from '@renderer/lib/format-duration'
import { useAgentStore, type BackgroundProcessState } from '@renderer/stores/agent-store'
import { useTaskStore, type TaskItem } from '@renderer/stores/task-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { useUIStore } from '@renderer/stores/ui-store'
import type { SubAgentState } from '@renderer/stores/agent-types'
import type { TeamTask } from '@renderer/lib/agent/teams/types'

type ActivityTab = 'tasks' | 'agents' | 'bash'

const EMPTY_TASKS: TaskItem[] = []
const EMPTY_TEAM_TASKS: TeamTask[] = []
const EMPTY_PROCESSES: BackgroundProcessState[] = []
/** Tail of a background command's buffered output; the store keeps at most 12k chars. */
const OUTPUT_TAIL_LINES = 40

function teamTaskToItem(task: TeamTask): TaskItem {
  return {
    id: task.id,
    sessionId: '',
    subject: task.subject,
    description: task.description,
    activeForm: task.activeForm,
    status: task.status,
    owner: task.owner,
    blocks: [],
    blockedBy: task.dependsOn ?? [],
    metadata: undefined,
    createdAt: 0,
    updatedAt: 0
  }
}

function ProgressRing({ done, total }: { done: number; total: number }): React.JSX.Element {
  const radius = 5.5
  const circumference = 2 * Math.PI * radius
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0
  const dashOffset = circumference * (1 - ratio)

  return (
    <svg className="size-4 -rotate-90" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        className="text-muted-foreground/25"
      />
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        className="text-primary transition-all duration-300"
      />
    </svg>
  )
}

/**
 * A one-second clock that only exists while something in the open panel is running.
 * A closed panel, or a panel whose rows are all finished, must not re-render every second.
 */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])
  return now
}

/** Running first, newest first inside the same rank: the user cares about "now". */
function byRecency<T extends { startedAt?: number; createdAt?: number }>(
  isRunning: (item: T) => boolean
): (left: T, right: T) => number {
  return (left, right) => {
    const live = Number(isRunning(right)) - Number(isRunning(left))
    if (live !== 0) return live
    return (right.startedAt ?? right.createdAt ?? 0) - (left.startedAt ?? left.createdAt ?? 0)
  }
}

export function ActivityCapsule({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<ActivityTab>('tasks')
  const rootRef = useRef<HTMLDivElement | null>(null)
  const panelId = useId()

  const sessionTasks = useTaskStore(
    useShallow((state) => {
      if (state.currentSessionId === sessionId) return state.tasks
      return state.tasksBySession[sessionId] ?? EMPTY_TASKS
    })
  )
  // A team's tasks only describe this session when the team itself belongs to it; a team
  // started by another session must never leak its checklist into this capsule.
  const teamTasks = useTeamStore((state) =>
    state.activeTeam?.sessionId === sessionId ? state.activeTeam.tasks : EMPTY_TEAM_TASKS
  )
  const tasks = useMemo(() => {
    if (sessionTasks.length > 0) return sessionTasks
    if (teamTasks.length > 0) return teamTasks.map(teamTaskToItem)
    return EMPTY_TASKS
  }, [sessionTasks, teamTasks])

  const agentScoped = useAgentStore(
    useShallow((state) => selectSessionScopedAgentState(state, sessionId, { mode: 'coarse' }))
  )
  const subAgents = useMemo(() => {
    const active = Object.values(agentScoped.activeSubAgents)
    const completed = Object.values(agentScoped.completedSubAgents)
    return [...active, ...completed].sort(byRecency<SubAgentState>((item) => item.isRunning))
  }, [agentScoped.activeSubAgents, agentScoped.completedSubAgents])

  /**
   * Background commands spawned by this session's Bash calls. The per-session summaries carry
   * no output, so listing them is cheap; the tail is only read for the one row the user opens.
   * Project-level terminals are deliberately absent: they are not this session's work.
   */
  const shells = useAgentStore(
    useShallow((state) => state.sessionBackgroundProcessSummaries[sessionId] ?? EMPTY_PROCESSES)
  )
  const openSubAgentExecutionDetail = useUIStore((state) => state.openSubAgentExecutionDetail)

  const totalTasks = tasks.length
  const doneTasks = tasks.filter((item) => item.status === 'completed').length
  const runningAgentsCount = subAgents.filter((item) => item.isRunning).length
  const runningShellsCount = shells.filter((item) => item.status === 'running').length
  const tasksRunning = agentScoped.isSessionRunning && doneTasks < totalTasks

  /**
   * Opening lands on the tab that is actually moving — the user clicked because a number was
   * changing. With everything idle it falls back to the first tab that has content.
   */
  const pickTab = useCallback((): ActivityTab => {
    if (tasksRunning) return 'tasks'
    if (runningAgentsCount > 0) return 'agents'
    if (runningShellsCount > 0) return 'bash'
    if (totalTasks > 0) return 'tasks'
    if (subAgents.length > 0) return 'agents'
    if (shells.length > 0) return 'bash'
    return tab
  }, [
    runningAgentsCount,
    runningShellsCount,
    shells.length,
    subAgents.length,
    tab,
    tasksRunning,
    totalTasks
  ])

  const toggle = (): void => {
    if (!open) setTab(pickTab())
    setOpen(!open)
  }

  // Close on an outside press and on Escape. `pointerdown` rather than `click`: a click only
  // fires on release, so dragging a text selection across the panel would close it.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current?.contains(event.target as Node) !== true) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOpen(false)
      rootRef.current?.querySelector<HTMLElement>('[data-activity-capsule]')?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (totalTasks === 0 && subAgents.length === 0 && shells.length === 0) return null

  const summaryParts = [
    totalTasks > 0
      ? t('activityCapsule.summaryTasks', {
          done: doneTasks,
          total: totalTasks,
          defaultValue: '{{done}}/{{total}} tasks'
        })
      : null,
    runningAgentsCount > 0
      ? t('activityCapsule.summaryAgents', {
          count: runningAgentsCount,
          defaultValue: '{{count}} subagents running'
        })
      : null,
    runningShellsCount > 0
      ? t('activityCapsule.summaryBash', {
          count: runningShellsCount,
          defaultValue: '{{count}} background commands running'
        })
      : null
  ].filter((part): part is string => Boolean(part))
  const summary =
    summaryParts.length > 0
      ? summaryParts.join(' · ')
      : t('activityCapsule.panelTitle', { defaultValue: 'Active work' })
  const progressPercent = totalTasks === 0 ? 0 : Math.round((doneTasks / totalTasks) * 100)

  const tabItems: Array<{ id: ActivityTab; label: string; count?: string; live: boolean }> = [
    {
      id: 'tasks',
      label: t('activityCapsule.tasks', { defaultValue: 'Tasks' }),
      count: totalTasks > 0 ? `${doneTasks}/${totalTasks}` : undefined,
      live: tasksRunning
    },
    {
      id: 'agents',
      label: t('activityCapsule.agents', { defaultValue: 'Subagents' }),
      count: runningAgentsCount > 0 ? String(runningAgentsCount) : undefined,
      live: runningAgentsCount > 0
    },
    {
      id: 'bash',
      label: t('activityCapsule.bash', { defaultValue: 'Bash' }),
      count: runningShellsCount > 0 ? String(runningShellsCount) : undefined,
      live: runningShellsCount > 0
    }
  ]

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute right-4 top-3 z-20 flex flex-col items-end"
      data-testid="activity-capsule"
    >
      <button
        type="button"
        data-activity-capsule
        onClick={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={summary}
        title={summary}
        className={cn(
          'pointer-events-auto inline-flex h-7 items-center gap-2 rounded-full border border-border/60 bg-background/85 px-2 pr-2.5 text-[11.5px] font-medium text-foreground/90 shadow-sm backdrop-blur-md transition-colors hover:bg-background',
          open && 'border-primary/40 bg-background'
        )}
      >
        {totalTasks > 0 ? (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <ProgressRing done={doneTasks} total={totalTasks} />
            <span className="text-muted-foreground">
              {doneTasks}/{totalTasks}
            </span>
          </span>
        ) : (
          <span aria-hidden="true" className="ml-1 size-1.5 rounded-full bg-muted-foreground/40" />
        )}

        {runningAgentsCount > 0 ? (
          <span className="inline-flex items-center gap-1 tabular-nums text-muted-foreground">
            <Bot className="size-[13px] text-primary" aria-hidden="true" />
            <span>{runningAgentsCount}</span>
          </span>
        ) : null}

        {runningShellsCount > 0 ? (
          <span className="inline-flex items-center gap-1 tabular-nums text-muted-foreground">
            <SquareTerminal className="size-[13px] text-primary" aria-hidden="true" />
            <span>{runningShellsCount}</span>
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label={t('activityCapsule.panelTitle', { defaultValue: 'Active work' })}
          className="pointer-events-auto mt-2 flex max-h-[min(440px,65vh)] w-[min(400px,calc(100vw-48px))] flex-col overflow-hidden rounded-xl border border-border/70 bg-popover/95 shadow-xl backdrop-blur-xl"
        >
          <div className="flex items-center gap-2 border-b border-border/50 p-2">
            <div
              role="tablist"
              aria-label={t('activityCapsule.panelTitle', { defaultValue: 'Active work' })}
              className="flex min-w-0 flex-1 items-center gap-1 rounded-lg bg-muted/50 p-0.5"
            >
              {tabItems.map((item) => {
                const selected = tab === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`${panelId}-${item.id}`}
                    id={`${panelId}-tab-${item.id}`}
                    onClick={() => setTab(item.id)}
                    className={cn(
                      'inline-flex min-w-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                      selected
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <span className="truncate">{item.label}</span>
                    {item.count ? (
                      <span
                        className={cn(
                          'text-[10px] tabular-nums',
                          item.live ? 'text-primary' : 'text-muted-foreground/70'
                        )}
                      >
                        {item.count}
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('runtimeStatus.close', { defaultValue: 'Close' })}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <div
            role="tabpanel"
            id={`${panelId}-${tab}`}
            aria-labelledby={`${panelId}-tab-${tab}`}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {tab === 'tasks' ? (
              <div data-testid="activity-tasks">
                {totalTasks === 0 ? (
                  <EmptyPane>
                    {t('activityCapsule.emptyTasks', {
                      defaultValue: 'No tasks in this session'
                    })}
                  </EmptyPane>
                ) : (
                  <>
                    <div className="flex items-center gap-2 px-3 pb-1 pt-2.5">
                      <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-foreground">
                        {t('activityCapsule.taskProgress', {
                          done: doneTasks,
                          total: totalTasks,
                          defaultValue: '{{done}} of {{total}} tasks done'
                        })}
                      </span>
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground/70"
                      >
                        {progressPercent}%
                      </span>
                    </div>
                    <div className="px-3 pb-3">
                      <TodoStatusList tasks={tasks} embedded />
                    </div>
                  </>
                )}
              </div>
            ) : tab === 'agents' ? (
              <AgentsPane
                subAgents={subAgents}
                onOpen={(agent) => {
                  setOpen(false)
                  openSubAgentExecutionDetail(
                    agent.toolUseId,
                    agent.report || undefined,
                    agent.displayName || agent.name,
                    sessionId
                  )
                }}
              />
            ) : (
              <BashPane shells={shells} />
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function EmptyPane({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="px-4 py-8 text-center text-[12px] text-muted-foreground/70">{children}</p>
}

function AgentsPane({
  subAgents,
  onOpen
}: {
  subAgents: SubAgentState[]
  onOpen: (agent: SubAgentState) => void
}): React.JSX.Element {
  const { t } = useTranslation('layout')
  const now = useNow(subAgents.some((agent) => agent.isRunning))

  if (subAgents.length === 0) {
    return (
      <EmptyPane>
        {t('activityCapsule.emptyAgents', { defaultValue: 'No subagents in this session' })}
      </EmptyPane>
    )
  }

  return (
    <ul className="p-1" data-testid="activity-agents">
      {subAgents.map((agent) => {
        const running = agent.isRunning
        const elapsed = (agent.completedAt ?? now) - agent.startedAt
        const title = agent.description || agent.displayName || agent.name
        const statusText = running
          ? t('activityCapsule.running', { defaultValue: 'Running' })
          : agent.cancelled
            ? t('subAgentsPanel.cancelled', { ns: 'layout', defaultValue: 'Cancelled' })
            : agent.success === false
              ? t('activityCapsule.failed', { defaultValue: 'Failed' })
              : agent.success === null
                ? t('subAgentsPanel.noResult', { ns: 'layout', defaultValue: 'No result' })
                : t('activityCapsule.done', { defaultValue: 'Done' })
        return (
          <li
            key={agent.toolUseId}
            className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50"
          >
            <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
              {running ? (
                <Loader2 className="size-3.5 animate-spin text-primary" />
              ) : agent.cancelled ? (
                <CircleAlert className="size-3.5 text-amber-500" />
              ) : agent.success === false ? (
                <CircleAlert className="size-3.5 text-destructive" />
              ) : (
                <CheckCircle2 className="size-3.5 text-muted-foreground" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block truncate text-[12.5px]',
                  running ? 'text-foreground' : 'text-muted-foreground'
                )}
              >
                {title}
              </span>
              <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground/70">
                <span
                  className={cn(
                    agent.cancelled && !running
                      ? 'text-amber-600 dark:text-amber-400'
                      : agent.success === false && !running && 'text-destructive'
                  )}
                >
                  {statusText}
                </span>
                <span className="tabular-nums">· {formatDurationMs(elapsed)}</span>
                {agent.displayName ? (
                  <span className="min-w-0 truncate">· {agent.displayName}</span>
                ) : null}
              </span>
            </span>
            <button
              type="button"
              onClick={() => onOpen(agent)}
              className="flex h-6 shrink-0 items-center gap-0.5 rounded-md px-2 text-[11.5px] text-primary transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {t('activityCapsule.fullRecord', { defaultValue: 'Full record' })}
              <ChevronRight className="size-3" aria-hidden="true" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function BashPane({ shells }: { shells: BackgroundProcessState[] }): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const stopBackgroundProcess = useAgentStore((state) => state.stopBackgroundProcess)
  const now = useNow(shells.some((shell) => shell.status === 'running'))

  if (shells.length === 0) {
    return (
      <EmptyPane>
        {t('activityCapsule.emptyBash', { defaultValue: 'No background commands in this session' })}
      </EmptyPane>
    )
  }

  return (
    <ul className="p-1" data-testid="activity-bash">
      {shells.map((shell) => {
        const running = shell.status === 'running'
        const isOpen = expandedId === shell.id
        const statusText = running
          ? t('activityCapsule.running', { defaultValue: 'Running' })
          : shell.status === 'stopped'
            ? t('activityCapsule.stopped', { defaultValue: 'Stopped' })
            : shell.status === 'error'
              ? t('activityCapsule.failed', { defaultValue: 'Failed' })
              : t('activityCapsule.exited', { defaultValue: 'Exited' })
        const failed = shell.status === 'error' || (shell.exitCode != null && shell.exitCode !== 0)
        return (
          <li key={shell.id} className="rounded-lg hover:bg-muted/40">
            <div className="flex items-center gap-2 px-2 py-1.5">
              <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
                {running ? (
                  <Loader2 className="size-3.5 animate-spin text-primary" />
                ) : (
                  <SquareTerminal className="size-[13px] text-muted-foreground" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block truncate font-mono text-[12px]',
                    running ? 'text-foreground' : 'text-muted-foreground'
                  )}
                  title={shell.command}
                >
                  {shell.command || shell.id}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground/70">
                  <span className={cn(failed && !running && 'text-destructive')}>{statusText}</span>
                  <span className="tabular-nums">
                    · {formatDurationMs(Math.max(0, now - shell.createdAt))}
                  </span>
                  {shell.description ? (
                    <span className="min-w-0 truncate">· {shell.description}</span>
                  ) : null}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-pressed={isOpen}
                  onClick={() => setExpandedId(isOpen ? null : shell.id)}
                  className={cn(
                    'flex h-6 items-center rounded-md px-2 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                    isOpen && 'bg-muted/60 text-foreground'
                  )}
                >
                  {isOpen
                    ? t('activityCapsule.hideOutput', { defaultValue: 'Hide output' })
                    : t('activityCapsule.output', { defaultValue: 'Output' })}
                </button>
                {running ? (
                  <button
                    type="button"
                    onClick={() => void stopBackgroundProcess(shell.id)}
                    className="flex h-6 items-center rounded-md px-2 text-[11.5px] text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {t('activityCapsule.stop', { defaultValue: 'Stop' })}
                  </button>
                ) : null}
              </span>
            </div>
            {isOpen ? <ShellOutputTail id={shell.id} /> : null}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Tail of one background command's buffered output. Mounted only for the expanded row, so
 * reading the live buffer costs nothing while the panel is closed or another row is open.
 */
function ShellOutputTail({ id }: { id: string }): React.JSX.Element {
  const { t } = useTranslation('layout')
  const output = useAgentStore((state) => state.backgroundProcesses[id]?.output ?? '')
  const preRef = useRef<HTMLPreElement | null>(null)
  const stickRef = useRef(true)

  useEffect(() => {
    const node = preRef.current
    if (!node || !output) return
    if (stickRef.current) node.scrollTop = node.scrollHeight
  }, [output])

  const tail = useMemo(() => {
    if (!output) return ''
    const lines = output.split('\n')
    return lines.slice(-OUTPUT_TAIL_LINES).join('\n')
  }, [output])

  return (
    <pre
      ref={preRef}
      onScroll={(event) => {
        const node = event.currentTarget
        stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 8
      }}
      className="mx-2 mb-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border/50 bg-muted/30 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground"
    >
      {tail || t('activityCapsule.noOutput', { defaultValue: 'No output yet' })}
    </pre>
  )
}
