import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  ListChecks,
  Loader2,
  SquareTerminal,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { TodoStatusList } from '@renderer/components/chat/TodoCard'
import { selectSessionScopedAgentState } from '@renderer/lib/agent/session-scoped-agent-state'
import { cn } from '@renderer/lib/utils'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useTaskStore, type TaskItem } from '@renderer/stores/task-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { useTerminalStore } from '@renderer/stores/terminal-store'
import { useUIStore } from '@renderer/stores/ui-store'
import type { TeamTask } from '@renderer/lib/agent/teams/types'

type ActivityTab = 'tasks' | 'agents' | 'terminals'

const EMPTY_TASKS: TaskItem[] = []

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

export function ActivityCapsule({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<ActivityTab>('tasks')
  const rootRef = useRef<HTMLDivElement | null>(null)

  const sessionTasks = useTaskStore(
    useShallow((state) => {
      if (state.currentSessionId === sessionId) return state.tasks
      return state.tasksBySession[sessionId] ?? EMPTY_TASKS
    })
  )
  const activeTeam = useTeamStore((state) => state.activeTeam)
  const tasks = useMemo(() => {
    if (sessionTasks.length > 0) return sessionTasks
    if (activeTeam && activeTeam.tasks.length > 0) {
      return activeTeam.tasks.map(teamTaskToItem)
    }
    return EMPTY_TASKS
  }, [activeTeam, sessionTasks])

  const agentScoped = useAgentStore(
    useShallow((state) => selectSessionScopedAgentState(state, sessionId, { mode: 'coarse' }))
  )
  const subAgents = useMemo(() => {
    const active = Object.values(agentScoped.activeSubAgents)
    const completed = Object.values(agentScoped.completedSubAgents)
    return [...active, ...completed].sort((a, b) => b.startedAt - a.startedAt)
  }, [agentScoped.activeSubAgents, agentScoped.completedSubAgents])

  const runningTerminals = useTerminalStore(
    useShallow((state) =>
      Object.values(state.sessions)
        .filter((terminal) => terminal.status === 'running')
        .sort((a, b) => b.createdAt - a.createdAt)
    )
  )
  const closeTerminalSession = useTerminalStore((state) => state.closeSession)
  const openSubAgentExecutionDetail = useUIStore((state) => state.openSubAgentExecutionDetail)

  const totalTasks = tasks.length
  const doneTasks = tasks.filter((item) => item.status === 'completed').length
  const runningAgentsCount = subAgents.filter((item) => item.isRunning).length
  const terminalsCount = runningTerminals.length

  const tabs = useMemo(() => {
    const items: Array<{ id: ActivityTab; label: string; count: number }> = []
    if (totalTasks > 0) {
      items.push({
        id: 'tasks',
        label: t('activityCapsule.tasks', { defaultValue: 'Tasks' }),
        count: totalTasks
      })
    }
    if (subAgents.length > 0) {
      items.push({
        id: 'agents',
        label: t('activityCapsule.agents', { defaultValue: 'Subagents' }),
        count: runningAgentsCount > 0 ? runningAgentsCount : subAgents.length
      })
    }
    if (terminalsCount > 0) {
      items.push({
        id: 'terminals',
        label: t('activityCapsule.terminals', { defaultValue: 'Shells' }),
        count: terminalsCount
      })
    }
    return items
  }, [runningAgentsCount, subAgents.length, t, terminalsCount, totalTasks])

  const resolvedTab = tabs.some((item) => item.id === activeTab)
    ? activeTab
    : (tabs[0]?.id ?? 'tasks')

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (tabs.length === 0) return null

  return (
    <div
      ref={rootRef}
      className="pointer-events-none absolute right-4 top-3 z-20 flex flex-col items-end"
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label={t('activityCapsule.label', { defaultValue: 'Session activity' })}
        className={cn(
          'pointer-events-auto inline-flex items-center gap-2 rounded-full border border-border/60 bg-background/85 px-2.5 py-1 text-[11.5px] font-medium text-foreground/90 shadow-sm backdrop-blur-md transition-colors hover:bg-background',
          open && 'border-primary/40 bg-background'
        )}
      >
        {totalTasks > 0 ? (
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <ProgressRing done={doneTasks} total={totalTasks} />
            <span>
              {doneTasks}/{totalTasks}
            </span>
          </span>
        ) : null}

        {runningAgentsCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-primary tabular-nums">
            <Bot className="size-3.5" />
            <span>{runningAgentsCount}</span>
          </span>
        ) : subAgents.length > 0 && totalTasks === 0 ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground tabular-nums">
            <Bot className="size-3.5" />
            <span>{subAgents.length}</span>
          </span>
        ) : null}

        {terminalsCount > 0 ? (
          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 tabular-nums">
            <SquareTerminal className="size-3.5" />
            <span>{terminalsCount}</span>
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="region"
          aria-label={t('activityCapsule.panelTitle', { defaultValue: 'Active work' })}
          className="pointer-events-auto mt-2 flex max-h-[380px] w-[min(340px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border/70 bg-popover/95 shadow-xl backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/50 px-3 py-2">
            {tabs.length > 1 ? (
              <div className="flex items-center gap-1 rounded-lg bg-muted/50 p-0.5">
                {tabs.map((item) => {
                  const selected = resolvedTab === item.id
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                        selected
                          ? 'bg-background text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      <span>{item.label}</span>
                      <span className="text-[10px] opacity-70 tabular-nums">{item.count}</span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <ListChecks className="size-3.5 text-primary" />
                <span>{tabs[0]?.label}</span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t('runtimeStatus.close', { defaultValue: 'Close' })}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {resolvedTab === 'tasks' ? (
              <TodoStatusList tasks={tasks} embedded />
            ) : resolvedTab === 'agents' ? (
              <div className="space-y-1.5">
                {subAgents.map((agent) => (
                  <button
                    key={agent.toolUseId}
                    type="button"
                    onClick={() => {
                      openSubAgentExecutionDetail(agent.toolUseId, agent.report)
                      setOpen(false)
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg border border-border/40 bg-background/60 px-2.5 py-2 text-left transition-colors hover:bg-muted/60"
                  >
                    {agent.isRunning ? (
                      <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />
                    ) : (
                      <CheckCircle2
                        className={cn(
                          'size-3.5 shrink-0',
                          agent.success === false ? 'text-destructive' : 'text-emerald-500'
                        )}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">
                        {agent.displayName || agent.name}
                      </p>
                      {agent.description ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          {agent.description}
                        </p>
                      ) : null}
                    </div>
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="space-y-1.5">
                {runningTerminals.map((terminal) => (
                  <div
                    key={terminal.id}
                    className="flex items-center gap-2 rounded-lg border border-border/40 bg-background/60 px-2.5 py-2"
                  >
                    <SquareTerminal className="size-3.5 shrink-0 text-emerald-500" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-[11.5px] text-foreground">
                        {terminal.title || terminal.command || terminal.id}
                      </p>
                      {terminal.cwd ? (
                        <p className="truncate text-[10.5px] text-muted-foreground">
                          {terminal.cwd}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => void closeTerminalSession(terminal.id)}
                      aria-label={t('runtimeStatus.closeTerminal', {
                        defaultValue: 'Stop terminal'
                      })}
                      className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
