import { useWorkspaceProviders } from '@renderer/hooks/use-workspace-models'
import {
  isProviderAvailableForModelSelection,
  useProviderStore
} from '@renderer/stores/provider-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import * as React from 'react'
import type { TFunction } from 'i18next'
import {
  Activity,
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock3,
  FlaskConical,
  FolderOpen,
  History,
  KanbanSquare,
  ListTodo,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  StopCircle,
  Trash2,
  XCircle
} from 'lucide-react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { Separator } from '@renderer/components/ui/separator'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { cn } from '@renderer/lib/utils'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { useChatStore } from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'
import {
  useCronStore,
  type CronJobEntry,
  type CronRunEntry,
  type CronSchedule
} from '@renderer/stores/cron-store'
import type { UnifiedMessage } from '@renderer/lib/api/types'
import type { ModelSource } from '../../../../shared/runtime/model-source'
import {
  buildCronFromSimpleRule,
  computeNextRunAt,
  formatDateTimeLabel,
  formatDurationMs,
  formatHumanScheduleSummary,
  formatTimeLabel,
  parseSimpleCronToRule,
  startOfLocalDay,
  type SimpleScheduleMode
} from './task-schedule'
import { RunTranscriptThread } from './RunTranscriptThread'
import { TaskBoardPage } from './TaskBoardPage'
import { ExecutionCenterPage } from './ExecutionCenterPage'
import { ExecutionResultsPage } from './ExecutionResultsPage'
import { useTaskBoardStore } from '@renderer/stores/task-board-store'

interface RunDetailResponse {
  run: CronRunEntry
  job: CronJobEntry | null
  messages: UnifiedMessage[]
  logs: Array<{
    id: string
    timestamp: number
    type: 'start' | 'text' | 'tool_call' | 'tool_result' | 'error' | 'end'
    content: string
  }>
}

interface JobEditorFormState {
  id?: string
  name: string
  sessionId: string
  prompt: string
  scheduleMode: SimpleScheduleMode
  at: string
  dailyTime: string
  weeklyDays: number[]
  everyMinutes: string
  expr: string
  tz: string
  model: string
  modelSource: ModelSource | null
  workingFolder: string
  deliveryMode: 'desktop' | 'session' | 'none'
  deliveryTarget: string
  deleteAfterRun: boolean
  maxIterations: string
}

interface TaskPageSessionSummary {
  id: string
  title: string
  projectId?: string
  workingFolder?: string
  sshConnectionId?: string
  providerId?: string
  modelId?: string
  modelSource?: ModelSource
}

const taskPageSessionSummaryCache = new Map<string, TaskPageSessionSummary>()
let lastTaskPageSessionSummaries: TaskPageSessionSummary[] = []

function selectTaskPageSessionSummaries(state: {
  sessions: Array<{
    id: string
    title: string
    projectId?: string
    workingFolder?: string
    sshConnectionId?: string
    providerId?: string
    modelId?: string
    modelSource?: ModelSource
  }>
}): TaskPageSessionSummary[] {
  const nextIds = new Set(state.sessions.map((session) => session.id))
  for (const id of taskPageSessionSummaryCache.keys()) {
    if (!nextIds.has(id)) {
      taskPageSessionSummaryCache.delete(id)
    }
  }

  let changed = state.sessions.length !== lastTaskPageSessionSummaries.length
  const next = state.sessions.map((session, index) => {
    const cached = taskPageSessionSummaryCache.get(session.id)
    if (
      cached &&
      cached.title === session.title &&
      cached.projectId === session.projectId &&
      cached.workingFolder === session.workingFolder &&
      cached.sshConnectionId === session.sshConnectionId &&
      cached.providerId === session.providerId &&
      cached.modelId === session.modelId &&
      JSON.stringify(cached.modelSource) === JSON.stringify(session.modelSource)
    ) {
      if (!changed && lastTaskPageSessionSummaries[index] !== cached) {
        changed = true
      }
      return cached
    }

    const summary: TaskPageSessionSummary = {
      id: session.id,
      title: session.title,
      projectId: session.projectId,
      workingFolder: session.workingFolder,
      sshConnectionId: session.sshConnectionId,
      providerId: session.providerId,
      modelId: session.modelId,
      modelSource: session.modelSource
    }
    taskPageSessionSummaryCache.set(session.id, summary)
    if (!changed && lastTaskPageSessionSummaries[index] !== summary) {
      changed = true
    }
    return summary
  })

  if (!changed) {
    return lastTaskPageSessionSummaries
  }

  lastTaskPageSessionSummaries = next
  return next
}

const SELECT_CLASS =
  'h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring'
const RUNS_FETCH_LIMIT = 300
const DEFAULT_LIST_WIDTH = 340
const MIN_LIST_WIDTH = 260
const MAX_LIST_WIDTH = 520

function toDateTimeLocalValue(timestamp: number | null | undefined): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const pad = (value: number): string => `${value}`.padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function fromDateTimeLocalValue(value: string): number | null {
  if (!value) return null
  const parsed = new Date(value).getTime()
  return Number.isNaN(parsed) ? null : parsed
}

function defaultOnceDateTime(): string {
  const future = new Date(Date.now() + 60 * 60_000)
  future.setSeconds(0, 0)
  return toDateTimeLocalValue(future.getTime())
}

function buildEditorState(job?: CronJobEntry | null): JobEditorFormState {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  if (!job) {
    return {
      name: '',
      sessionId: '',
      prompt: '',
      scheduleMode: 'daily',
      at: defaultOnceDateTime(),
      dailyTime: '09:00',
      weeklyDays: [1, 2, 3, 4, 5],
      everyMinutes: '60',
      expr: '0 9 * * *',
      tz: localTz,
      model: '',
      modelSource: null,
      workingFolder: '',
      deliveryMode: 'desktop',
      deliveryTarget: '',
      deleteAfterRun: false,
      maxIterations: '15'
    }
  }

  let scheduleMode: SimpleScheduleMode = 'cron'
  let dailyTime = '09:00'
  let weeklyDays = [1, 2, 3, 4, 5]

  if (job.schedule.kind === 'at') {
    scheduleMode = 'once'
  } else if (job.schedule.kind === 'every') {
    scheduleMode = 'every'
  } else if (job.schedule.kind === 'cron') {
    const parsed = parseSimpleCronToRule(job.schedule.expr)
    if (parsed) {
      scheduleMode = parsed.mode
      dailyTime = parsed.time
      weeklyDays = parsed.weekdays
    } else {
      scheduleMode = 'cron'
    }
  }

  return {
    id: job.id,
    name: job.name,
    sessionId: job.sessionId ?? '',
    prompt: job.prompt,
    scheduleMode,
    at: toDateTimeLocalValue(job.schedule.at) || defaultOnceDateTime(),
    dailyTime,
    weeklyDays,
    everyMinutes: job.schedule.every
      ? String(Math.max(1, Math.round(job.schedule.every / 60_000)))
      : '60',
    expr: job.schedule.expr ?? '0 9 * * *',
    tz: job.schedule.tz ?? localTz,
    model: job.model ?? '',
    modelSource: job.modelSource,
    workingFolder: job.workingFolder ?? '',
    deliveryMode: (job.deliveryMode as JobEditorFormState['deliveryMode']) ?? 'desktop',
    deliveryTarget: job.deliveryTarget ?? '',
    deleteAfterRun: job.deleteAfterRun,
    maxIterations: String(job.maxIterations ?? 15)
  }
}

function buildSchedulePayload(form: JobEditorFormState): CronSchedule {
  const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  if (form.scheduleMode === 'once') {
    return { kind: 'at', at: fromDateTimeLocalValue(form.at) }
  }
  if (form.scheduleMode === 'every') {
    return {
      kind: 'every',
      every: Math.max(1, Number.parseInt(form.everyMinutes || '60', 10)) * 60_000
    }
  }
  if (form.scheduleMode === 'daily') {
    return {
      kind: 'cron',
      expr: buildCronFromSimpleRule('daily', form.dailyTime, []),
      tz: form.tz.trim() || localTz
    }
  }
  if (form.scheduleMode === 'weekly') {
    return {
      kind: 'cron',
      expr: buildCronFromSimpleRule('weekly', form.dailyTime, form.weeklyDays),
      tz: form.tz.trim() || localTz
    }
  }
  return { kind: 'cron', expr: form.expr.trim(), tz: form.tz.trim() || localTz }
}

function getStatusLabel(status: string | null, t: TFunction, job?: CronJobEntry | null): string {
  if (status === 'running') return t('tasksPage.statusRunning')
  if (status === 'success') return t('tasksPage.statusSuccess')
  if (status === 'error') return t('tasksPage.statusFailed')
  if (status === 'aborted') return t('tasksPage.statusAborted')
  if (status === 'skipped') return t('tasksPage.statusSkipped', { defaultValue: '已跳过' })
  if (job) return job.enabled ? t('tasksPage.statusEnabled') : t('tasksPage.statusDisabled')
  return t('tasksPage.statusHistory')
}

function getStatusClass(status: string | null, job?: CronJobEntry | null): string {
  if (status === 'running') return 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
  if (status === 'success') return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
  if (status === 'error') return 'bg-destructive/10 text-destructive'
  if (status === 'aborted') return 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
  if (status === 'skipped') return 'bg-muted text-muted-foreground'
  if (job?.enabled) return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
  return 'bg-muted text-muted-foreground'
}

function getDeliveryLabel(mode: string | null | undefined, t: TFunction): string {
  if (mode === 'session') return t('tasksPage.deliveryModeSession', { defaultValue: '写入会话' })
  if (mode === 'none') return t('tasksPage.deliveryModeNone', { defaultValue: '不投递' })
  return t('tasksPage.deliveryModeDesktop', { defaultValue: '桌面通知' })
}

function getLogTypeLabel(type: RunDetailResponse['logs'][number]['type'], t: TFunction): string {
  switch (type) {
    case 'start':
      return t('tasksPage.logTypeStart')
    case 'text':
      return t('tasksPage.logTypeText')
    case 'tool_call':
      return t('tasksPage.logTypeToolCall')
    case 'tool_result':
      return t('tasksPage.logTypeToolResult')
    case 'error':
      return t('tasksPage.logTypeError')
    case 'end':
      return t('tasksPage.logTypeEnd')
  }
}

export function TasksPage(): React.JSX.Element {
  const { t, i18n } = useTranslation('layout')
  const allJobs = useCronStore((state) => state.jobs)
  const allRuns = useCronStore((state) => state.runs)
  const loadJobs = useCronStore((state) => state.loadJobs)
  const loadRuns = useCronStore((state) => state.loadRuns)
  const allSummaries = useChatStore(selectTaskPageSessionSummaries)
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const allSessions = useChatStore((state) => state.sessions)
  const projects = useChatStore((state) => state.projects)
  const workspaceProviders = useWorkspaceProviders()
  const language = i18n.resolvedLanguage ?? i18n.language

  const visibleSessionIds = React.useMemo(
    () =>
      new Set(
        allSessions
          .filter((session) => (session.workspaceId ?? 'local-personal') === workspaceId)
          .map((session) => session.id)
      ),
    [allSessions, workspaceId]
  )
  const sessionSummaries = React.useMemo(
    () => allSummaries.filter((session) => visibleSessionIds.has(session.id)),
    [allSummaries, visibleSessionIds]
  )
  const sessionSummaryById = React.useMemo(() => {
    const map = new Map<string, TaskPageSessionSummary>()
    for (const session of sessionSummaries) {
      map.set(session.id, session)
    }
    return map
  }, [sessionSummaries])

  const jobs = React.useMemo(
    () =>
      allJobs
        .filter((job) => (job.workspaceId ?? 'local-personal') === workspaceId && !job.deletedAt)
        .sort((a, b) => {
          if (a.enabled !== b.enabled) return Number(b.enabled) - Number(a.enabled)
          return a.name.localeCompare(b.name)
        }),
    [allJobs, workspaceId]
  )
  const jobsById = React.useMemo(() => {
    const map = new Map<string, CronJobEntry>()
    for (const job of jobs) {
      map.set(job.id, job)
    }
    return map
  }, [jobs])

  const runs = React.useMemo(
    () =>
      allRuns
        .filter((run) =>
          run.sourceSessionIdSnapshot
            ? visibleSessionIds.has(run.sourceSessionIdSnapshot)
            : allJobs.some(
                (job) =>
                  job.id === run.jobId && (job.workspaceId ?? 'local-personal') === workspaceId
              )
        )
        .sort((a, b) => b.startedAt - a.startedAt),
    [allRuns, visibleSessionIds, allJobs, workspaceId]
  )

  const chatModelOptions = React.useMemo(() => {
    const options: Array<{ providerName: string; modelId: string; modelName: string }> = []
    const seen = new Set<string>()
    for (const provider of workspaceProviders) {
      if (!isProviderAvailableForModelSelection(provider)) continue
      for (const model of provider.models) {
        if (!model.enabled || (model.category ?? 'chat') !== 'chat') continue
        if (seen.has(model.id)) continue
        seen.add(model.id)
        options.push({
          providerName: provider.name,
          modelId: model.id,
          modelName: model.name
        })
      }
    }
    return options
  }, [workspaceProviders])

  const surface = useUIStore((state) => state.tasksSurface)
  const setSurface = useUIStore((state) => state.setTasksSurface)
  const activeTab = useUIStore((state) => state.tasksActiveTab)
  const setActiveTab = useUIStore((state) => state.setTasksActiveTab)
  const [sessionFilter, setSessionFilter] = React.useState('all')
  const [searchQuery, setSearchQuery] = React.useState('')
  const [selectedJobId, setSelectedJobId] = React.useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [runDetail, setRunDetail] = React.useState<RunDetailResponse | null>(null)
  const [editorOpen, setEditorOpen] = React.useState(false)
  const [editorMode, setEditorMode] = React.useState<'create' | 'edit'>('create')
  const [editorForm, setEditorForm] = React.useState<JobEditorFormState>(() => buildEditorState())
  const [submitting, setSubmitting] = React.useState(false)
  const [refreshing, setRefreshing] = React.useState(false)
  const [listWidth, setListWidth] = React.useState(DEFAULT_LIST_WIDTH)
  const resizingRef = React.useRef(false)

  const refreshAll = React.useCallback(async (): Promise<void> => {
    setRefreshing(true)
    try {
      await Promise.all([loadJobs(), loadRuns({ limit: RUNS_FETCH_LIMIT })])
    } finally {
      setRefreshing(false)
    }
  }, [loadJobs, loadRuns])

  React.useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  React.useEffect(() => {
    const handleMouseMove = (event: MouseEvent): void => {
      if (!resizingRef.current) return
      setListWidth((prev) => {
        const next = prev + event.movementX
        return Math.max(MIN_LIST_WIDTH, Math.min(MAX_LIST_WIDTH, next))
      })
    }
    const handleMouseUp = (): void => {
      resizingRef.current = false
    }
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [])

  const filteredJobs = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return jobs.filter((job) => {
      if (sessionFilter !== 'all' && job.sessionId !== sessionFilter) return false
      if (!q) return true
      return (
        job.name.toLowerCase().includes(q) ||
        job.prompt.toLowerCase().includes(q) ||
        (job.workingFolder?.toLowerCase().includes(q) ?? false) ||
        (job.sourceSessionTitle?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [jobs, searchQuery, sessionFilter])

  const filteredRuns = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return runs.filter((run) => {
      if (sessionFilter !== 'all' && run.sourceSessionIdSnapshot !== sessionFilter) return false
      if (!q) return true
      const name = run.jobNameSnapshot ?? jobsById.get(run.jobId)?.name ?? ''
      return (
        name.toLowerCase().includes(q) ||
        (run.outputSummary?.toLowerCase().includes(q) ?? false) ||
        (run.error?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [runs, searchQuery, sessionFilter, jobsById])

  const todayStart = React.useMemo(() => startOfLocalDay(Date.now()).getTime(), [])
  const groupedRuns = React.useMemo(() => {
    const today: CronRunEntry[] = []
    const earlier: CronRunEntry[] = []
    for (const run of filteredRuns) {
      if (run.startedAt >= todayStart) {
        today.push(run)
      } else {
        earlier.push(run)
      }
    }
    return { today, earlier }
  }, [filteredRuns, todayStart])

  React.useEffect(() => {
    if (filteredJobs.length === 0) {
      setSelectedJobId(null)
      return
    }
    if (!selectedJobId || !filteredJobs.some((job) => job.id === selectedJobId)) {
      setSelectedJobId(filteredJobs[0].id)
    }
  }, [filteredJobs, selectedJobId])

  React.useEffect(() => {
    if (filteredRuns.length === 0) {
      setSelectedRunId(null)
      return
    }
    if (!selectedRunId || !filteredRuns.some((run) => run.id === selectedRunId)) {
      setSelectedRunId(filteredRuns[0].id)
    }
  }, [filteredRuns, selectedRunId])

  React.useEffect(() => {
    if (activeTab !== 'runs' || !selectedRunId) {
      setRunDetail(null)
      return
    }

    let disposed = false
    setDetailLoading(true)
    ipcClient
      .invoke(IPC.CRON_RUN_DETAIL, { runId: selectedRunId, workspaceId })
      .then((result) => {
        if (disposed) return
        if (!result || 'error' in (result as Record<string, unknown>)) {
          setRunDetail(null)
          return
        }
        setRunDetail(result as RunDetailResponse)
      })
      .catch((error) => {
        console.error('[TasksPage] Failed to load run detail:', error)
        if (!disposed) setRunDetail(null)
      })
      .finally(() => {
        if (!disposed) setDetailLoading(false)
      })

    return () => {
      disposed = true
    }
  }, [activeTab, selectedRunId, workspaceId])

  const selectedJob = React.useMemo(
    () => filteredJobs.find((job) => job.id === selectedJobId) ?? null,
    [filteredJobs, selectedJobId]
  )
  const selectedJobRuns = React.useMemo(
    () => (selectedJob ? runs.filter((run) => run.jobId === selectedJob.id).slice(0, 12) : []),
    [runs, selectedJob]
  )
  const selectedRun = React.useMemo(
    () => filteredRuns.find((run) => run.id === selectedRunId) ?? null,
    [filteredRuns, selectedRunId]
  )
  const anyRunning = React.useMemo(
    () => jobs.some((job) => job.executing) || runs.some((run) => run.status === 'running'),
    [jobs, runs]
  )

  const openCreateDialog = React.useCallback(() => {
    setEditorMode('create')
    setEditorForm(buildEditorState())
    setEditorOpen(true)
  }, [])

  const openEditDialog = React.useCallback((job: CronJobEntry) => {
    setEditorMode('edit')
    setEditorForm(buildEditorState(job))
    setEditorOpen(true)
  }, [])

  const handleSessionPreset = React.useCallback(
    (sessionId: string) => {
      const session = sessionSummaryById.get(sessionId)
      setEditorForm((state) => ({
        ...state,
        sessionId,
        model: session?.modelId ?? state.model,
        modelSource: session?.modelSource ?? state.modelSource,
        workingFolder: session?.workingFolder ?? state.workingFolder
      }))
    },
    [sessionSummaryById]
  )

  const handleToggleWeekday = React.useCallback((day: number) => {
    setEditorForm((state) => {
      const exists = state.weeklyDays.includes(day)
      const next = exists
        ? state.weeklyDays.filter((d) => d !== day)
        : [...state.weeklyDays, day].sort((a, b) => a - b)
      return {
        ...state,
        weeklyDays: next.length > 0 ? next : state.weeklyDays
      }
    })
  }, [])

  const handleSubmit = React.useCallback(async () => {
    if (!editorForm.name.trim() || !editorForm.prompt.trim()) {
      toast.error(
        t('tasksPage.validationRequiredNamePrompt', {
          defaultValue: '任务名称和提示词不能为空'
        })
      )
      return
    }

    const schedule = buildSchedulePayload(editorForm)
    if (schedule.kind === 'at' && (!schedule.at || schedule.at <= Date.now())) {
      toast.error(
        t('tasksPage.validationFutureTime', {
          defaultValue: '单次执行时间必须晚于当前时间'
        })
      )
      return
    }
    if (schedule.kind === 'cron' && !schedule.expr?.trim()) {
      toast.error(
        t('tasksPage.validationCronRequired', {
          defaultValue: '请填写有效的 Cron 表达式'
        })
      )
      return
    }

    const session = sessionSummaryById.get(editorForm.sessionId)
    const project = session?.projectId
      ? projects.find((entry) => entry.id === session.projectId)
      : null

    const workspaceModel = useWorkspaceStore.getState().modelSelections[workspaceId]
    const workspaceModelSource = useWorkspaceStore.getState().modelSources[workspaceId]
    const localModel = useProviderStore.getState()
    const payload = {
      workspaceId,
      name: editorForm.name.trim(),
      sessionId: editorForm.sessionId || undefined,
      schedule,
      prompt: editorForm.prompt.trim(),
      model:
        editorForm.model.trim() ||
        session?.modelId ||
        workspaceModel?.modelId ||
        localModel.activeModelId ||
        null,
      modelSource:
        editorForm.modelSource ??
        (editorForm.model.trim() ? null : (session?.modelSource ?? workspaceModelSource ?? null)),
      workingFolder: editorForm.workingFolder.trim() || null,
      sshConnectionId: session?.sshConnectionId ?? null,
      deliveryMode: editorForm.deliveryMode,
      deliveryTarget: editorForm.deliveryTarget.trim() || null,
      deleteAfterRun: editorForm.deleteAfterRun,
      maxIterations: Math.max(1, Number.parseInt(editorForm.maxIterations || '15', 10)),
      sourceSessionTitle: session?.title ?? null,
      sourceProjectId: project?.id ?? null,
      sourceProjectName: project?.name ?? null,
      sourceProviderId:
        session?.providerId ?? workspaceModel?.providerId ?? localModel.activeProviderId
    }

    setSubmitting(true)
    try {
      const result =
        editorMode === 'create'
          ? await ipcClient.invoke(IPC.CRON_ADD, payload)
          : await ipcClient.invoke(IPC.CRON_UPDATE, {
              jobId: editorForm.id,
              workspaceId,
              patch: payload
            })

      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) {
        toast.error(String((result as { error: string }).error))
        return
      }

      setEditorOpen(false)
      await refreshAll()
      if (
        editorMode === 'create' &&
        result &&
        typeof result === 'object' &&
        'id' in (result as Record<string, unknown>)
      ) {
        setActiveTab('tasks')
        setSelectedJobId(String((result as { id: string }).id))
      }
      toast.success(
        t(editorMode === 'create' ? 'tasksPage.toastTaskCreated' : 'tasksPage.toastTaskUpdated', {
          defaultValue: editorMode === 'create' ? '任务已创建' : '任务已更新'
        })
      )
    } catch (error) {
      console.error('[TasksPage] Failed to save cron job:', error)
      toast.error(t('tasksPage.toastSaveFailed', { defaultValue: '保存任务失败' }))
    } finally {
      setSubmitting(false)
    }
  }, [
    editorForm,
    editorMode,
    projects,
    refreshAll,
    sessionSummaryById,
    setActiveTab,
    t,
    workspaceId
  ])

  const handleRunNow = React.useCallback(
    async (jobId: string) => {
      const result = await ipcClient.invoke(IPC.CRON_RUN_NOW, { jobId, workspaceId })
      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) {
        toast.error(String((result as { error: string }).error))
        return
      }
      toast.success(t('tasksPage.toastRunNowTriggered', { defaultValue: '已触发立即执行' }))
      await refreshAll()
    },
    [refreshAll, t, workspaceId]
  )

  const handleTrialRun = React.useCallback(
    async (jobId: string) => {
      const result = await ipcClient.invoke(IPC.CRON_RUN_NOW, {
        jobId,
        workspaceId,
        trialRun: true
      })
      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) {
        toast.error(String((result as { error: string }).error))
        return
      }
      toast.success(
        t('tasksPage.toastTrialRunTriggered', {
          defaultValue: '已启动只读试运行，不会修改文件或发送通知。'
        })
      )
      await refreshAll()
    },
    [refreshAll, t, workspaceId]
  )

  const handleAbortRun = React.useCallback(
    async (jobId: string) => {
      const result = await ipcClient.invoke(IPC.CRON_ABORT_RUN, { jobId, workspaceId })
      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) {
        toast.error(String((result as { error: string }).error))
        return
      }
      toast.success(t('tasksPage.toastRunAborted', { defaultValue: '已中止执行' }))
      await refreshAll()
    },
    [refreshAll, t, workspaceId]
  )

  const handleToggle = React.useCallback(
    async (job: CronJobEntry) => {
      const result = await ipcClient.invoke(IPC.CRON_TOGGLE, {
        jobId: job.id,
        enabled: !job.enabled,
        workspaceId
      })
      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) {
        toast.error(String((result as { error: string }).error))
        return
      }
      await refreshAll()
    },
    [refreshAll, workspaceId]
  )

  const handleDelete = React.useCallback(
    async (job: CronJobEntry) => {
      const result = await ipcClient.invoke(IPC.CRON_REMOVE, { jobId: job.id, workspaceId })
      if (result && typeof result === 'object' && 'error' in (result as Record<string, unknown>)) {
        toast.error(String((result as { error: string }).error))
        return
      }
      toast.success(t('tasksPage.toastPlanDeleted', { defaultValue: '计划已删除，历史记录已保留' }))
      await refreshAll()
    },
    [refreshAll, t, workspaceId]
  )

  if (surface === 'board') {
    return <TaskBoardPage onBack={() => setSurface('schedule')} />
  }
  if (surface === 'runs' || surface === 'attention') {
    return (
      <ExecutionCenterPage
        view={surface === 'runs' ? 'all' : 'attention'}
        onViewChange={(view) => setSurface(view === 'all' ? 'runs' : 'attention')}
        onOpenTask={(taskId) => {
          useTaskBoardStore.getState().selectTask(taskId)
          setSurface('board')
        }}
        onBack={() => setSurface('schedule')}
      />
    )
  }
  if (surface === 'results') {
    return <ExecutionResultsPage onBack={() => setSurface('schedule')} />
  }

  const weekdayOptions = [
    { value: 1, label: t('tasksPage.weekdayMon') },
    { value: 2, label: t('tasksPage.weekdayTue') },
    { value: 3, label: t('tasksPage.weekdayWed') },
    { value: 4, label: t('tasksPage.weekdayThu') },
    { value: 5, label: t('tasksPage.weekdayFri') },
    { value: 6, label: t('tasksPage.weekdaySat') },
    { value: 0, label: t('tasksPage.weekdaySun') }
  ]

  const scheduleModeTabs: Array<{ id: SimpleScheduleMode; label: string }> = [
    { id: 'once', label: t('tasksPage.scheduleTypeOnce', { defaultValue: '单次' }) },
    { id: 'daily', label: t('tasksPage.scheduleTypeDaily', { defaultValue: '每天' }) },
    { id: 'weekly', label: t('tasksPage.scheduleTypeWeekly', { defaultValue: '每周' }) },
    { id: 'every', label: t('tasksPage.scheduleTypeInterval', { defaultValue: '间隔' }) },
    { id: 'cron', label: t('tasksPage.scheduleTypeCron', { defaultValue: 'Cron' }) }
  ]

  const renderRunListItem = (run: CronRunEntry): React.JSX.Element => {
    const isSelected = activeTab === 'runs' && selectedRunId === run.id
    const jobName = run.jobNameSnapshot ?? jobsById.get(run.jobId)?.name ?? run.jobId
    return (
      <button
        key={run.id}
        type="button"
        onClick={() => setSelectedRunId(run.id)}
        className={cn(
          'w-full rounded-xl border px-3 py-2.5 text-left transition-colors',
          isSelected
            ? 'border-primary/40 bg-primary/5 shadow-xs'
            : 'border-transparent hover:border-border/60 hover:bg-muted/50'
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs font-medium text-foreground">{jobName}</span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium',
              getStatusClass(run.status)
            )}
          >
            {run.status === 'running' && <Loader2 className="size-2.5 animate-spin" />}
            {getStatusLabel(run.status, t)}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">
            {formatDateTimeLabel(run.startedAt, language)}
            {run.runKind === 'trial'
              ? ` · ${t('tasksPage.trialRun', { defaultValue: '试运行' })}`
              : ''}
          </span>
          <span className="shrink-0 tabular-nums">
            {formatDurationMs(run.startedAt, run.finishedAt)}
          </span>
        </div>
        {(run.error || run.outputSummary) && (
          <p className="mt-1 truncate text-[11px] text-muted-foreground/80">
            {run.error ?? run.outputSummary}
          </p>
        )}
      </button>
    )
  }

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-background">
      {/* Left Master Pane */}
      <aside
        style={{ width: listWidth }}
        className="flex h-full min-h-0 shrink-0 flex-col border-r border-border/60 bg-muted/10"
      >
        <div className="flex flex-col gap-3 border-b border-border/60 px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <CalendarClock className="size-4 shrink-0 text-primary" />
              <h1 className="truncate text-sm font-semibold text-foreground">
                {t('tasksPage.scheduledTitle', { defaultValue: '定时任务' })}
              </h1>
            </div>
            <div className="flex items-center gap-1">
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => void refreshAll()}
                title={t('tasksPage.refresh', { defaultValue: '刷新' })}
              >
                <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => setSurface('board')}
                title={t('tasksPage.boardButton')}
              >
                <KanbanSquare className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => setSurface('runs')}
                title={t('executionCenter.allRuns')}
              >
                <Activity className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={() => setSurface('results')}
                title={t('executionResults.title')}
              >
                <CheckCircle2 className="size-3.5" />
              </Button>
            </div>
          </div>

          <Button size="sm" className="h-8 w-full gap-1.5 text-xs" onClick={openCreateDialog}>
            <Plus className="size-3.5" />
            {t('tasksPage.newScheduledTask', { defaultValue: '新建定时任务' })}
          </Button>

          {/* Segmented Tabs: Tasks | Runs */}
          <div className="grid grid-cols-2 rounded-lg border border-border/60 bg-muted/40 p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('tasks')}
              className={cn(
                'flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors',
                activeTab === 'tasks'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <ListTodo className="size-3.5" />
              {t('tasksPage.tabTasks', { defaultValue: '任务列表' })}
              <span className="rounded-full bg-muted px-1.5 py-0 text-[10px] tabular-nums">
                {filteredJobs.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('runs')}
              className={cn(
                'relative flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-colors',
                activeTab === 'runs'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <History className="size-3.5" />
              {t('tasksPage.tabRuns', { defaultValue: '执行记录' })}
              <span className="rounded-full bg-muted px-1.5 py-0 text-[10px] tabular-nums">
                {filteredRuns.length}
              </span>
              {anyRunning && <span className="size-1.5 rounded-full bg-blue-500 animate-pulse" />}
            </button>
          </div>

          {/* Search & Session Filter */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('tasksPage.searchPlaceholder', {
                  defaultValue: '搜索任务或记录...'
                })}
                className="h-8 pl-8 text-xs"
              />
            </div>
            {sessionSummaries.length > 0 && (
              <select
                aria-label={t('tasksPage.sessionFilterLabel')}
                className={cn(SELECT_CLASS, 'w-[110px] shrink-0')}
                value={sessionFilter}
                onChange={(event) => setSessionFilter(event.target.value)}
              >
                <option value="all">
                  {t('tasksPage.allSessions', { defaultValue: '全部会话' })}
                </option>
                {sessionSummaries.map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Left List Body */}
        <div className="flex-1 overflow-y-auto p-2.5">
          {activeTab === 'tasks' ? (
            filteredJobs.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
                <CalendarClock className="size-9 opacity-25" />
                <p className="text-xs font-medium text-foreground/80">
                  {t('tasksPage.emptyTasksTitle', { defaultValue: '暂无定时任务' })}
                </p>
                <p className="text-[11px] leading-relaxed">
                  {t('tasksPage.emptyTasksDesc', {
                    defaultValue: '点击上方按钮创建定时计划，自动按期运行 Agent 任务'
                  })}
                </p>
              </div>
            ) : (
              <div className="space-y-1.5">
                {filteredJobs.map((job) => {
                  const isSelected = selectedJobId === job.id
                  const nextRunAt = computeNextRunAt(job)
                  return (
                    <div
                      key={job.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedJobId(job.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          setSelectedJobId(job.id)
                        }
                      }}
                      className={cn(
                        'group flex cursor-pointer items-start justify-between gap-2.5 rounded-xl border px-3 py-2.5 transition-colors',
                        isSelected
                          ? 'border-primary/40 bg-primary/5 shadow-xs'
                          : 'border-transparent hover:border-border/60 hover:bg-muted/50',
                        !job.enabled && 'opacity-70'
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {job.executing && (
                            <Loader2 className="size-3 shrink-0 animate-spin text-blue-500" />
                          )}
                          <span className="truncate text-xs font-medium text-foreground">
                            {job.name}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <Clock3 className="size-3 shrink-0 opacity-70" />
                          <span className="truncate">
                            {formatHumanScheduleSummary(job, t, language)}
                          </span>
                        </div>
                        {job.enabled && nextRunAt && (
                          <div className="mt-1 truncate text-[10px] text-muted-foreground/80">
                            {t('tasksPage.nextRunPrefix', { defaultValue: '下次: ' })}
                            {formatDateTimeLabel(nextRunAt, language)}
                          </div>
                        )}
                      </div>
                      <div className="pt-0.5 shrink-0" onClick={(event) => event.stopPropagation()}>
                        <Switch
                          size="sm"
                          checked={job.enabled}
                          onCheckedChange={() => void handleToggle(job)}
                          aria-label={job.enabled ? t('tasksPage.disable') : t('tasksPage.enable')}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          ) : filteredRuns.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
              <History className="size-9 opacity-25" />
              <p className="text-xs font-medium text-foreground/80">
                {t('tasksPage.emptyRunsTitle', { defaultValue: '暂无执行记录' })}
              </p>
              <p className="text-[11px] leading-relaxed">
                {t('tasksPage.emptyRunsDesc', {
                  defaultValue: '任务触发或手动运行后，执行过程与结果会显示在这里'
                })}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {groupedRuns.today.length > 0 && (
                <div>
                  <div className="mb-1.5 px-1.5 text-[11px] font-medium text-muted-foreground">
                    {t('tasksPage.dayToday', { defaultValue: '今天' })} ({groupedRuns.today.length})
                  </div>
                  <div className="space-y-1">{groupedRuns.today.map(renderRunListItem)}</div>
                </div>
              )}
              {groupedRuns.earlier.length > 0 && (
                <div>
                  <div className="mb-1.5 px-1.5 text-[11px] font-medium text-muted-foreground">
                    {t('tasksPage.groupEarlier', { defaultValue: '更早' })} (
                    {groupedRuns.earlier.length})
                  </div>
                  <div className="space-y-1">{groupedRuns.earlier.map(renderRunListItem)}</div>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Resizable Divider */}
      <div
        role="separator"
        aria-orientation="vertical"
        onMouseDown={() => {
          resizingRef.current = true
        }}
        className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-primary/20"
      />

      {/* Right Detail Pane */}
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {activeTab === 'tasks' ? (
          selectedJob ? (
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <div className="mx-auto max-w-3xl space-y-5">
                {/* Task Header */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 pb-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-lg font-semibold text-foreground">
                        {selectedJob.name}
                      </h2>
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5 text-[11px] font-medium',
                          getStatusClass(selectedJob.executing ? 'running' : null, selectedJob)
                        )}
                      >
                        {getStatusLabel(selectedJob.executing ? 'running' : null, t, selectedJob)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {selectedJob.sourceSessionTitle ? `${selectedJob.sourceSessionTitle} · ` : ''}
                      {selectedJob.model ??
                        t('tasksPage.placeholderModelDefault', { defaultValue: '默认继承模型' })}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5 text-xs"
                      disabled={selectedJob.executing}
                      title={t('tasksPage.trialRunDescription')}
                      onClick={() => void handleTrialRun(selectedJob.id)}
                    >
                      <FlaskConical className="size-3.5" />
                      {t('tasksPage.trialRun', { defaultValue: '试运行' })}
                    </Button>
                    <Button
                      size="sm"
                      variant="default"
                      className="h-8 gap-1.5 text-xs"
                      disabled={selectedJob.executing}
                      onClick={() => void handleRunNow(selectedJob.id)}
                    >
                      <Play className="size-3.5" />
                      {t('tasksPage.runNow', { defaultValue: '立即运行' })}
                    </Button>
                    {selectedJob.executing && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5 text-xs text-amber-600"
                        onClick={() => void handleAbortRun(selectedJob.id)}
                      >
                        <StopCircle className="size-3.5" />
                        {t('tasksPage.abortRun', { defaultValue: '中止' })}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1.5 text-xs"
                      onClick={() => openEditDialog(selectedJob)}
                    >
                      <Pencil className="size-3.5" />
                      {t('tasksPage.editButton', { defaultValue: '编辑' })}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 gap-1.5 text-xs text-destructive hover:text-destructive"
                      onClick={() => void handleDelete(selectedJob)}
                    >
                      <Trash2 className="size-3.5" />
                      {t('tasksPage.deletePlan', { defaultValue: '删除' })}
                    </Button>
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5">
                    <div className="text-[11px] text-muted-foreground">
                      {t('tasksPage.metaNextRun', { defaultValue: '下次运行' })}
                    </div>
                    <div className="mt-1 text-xs font-medium text-foreground">
                      {selectedJob.enabled
                        ? formatDateTimeLabel(computeNextRunAt(selectedJob), language)
                        : t('tasksPage.statusDisabled', { defaultValue: '已停用' })}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5">
                    <div className="text-[11px] text-muted-foreground">
                      {t('tasksPage.metaFrequency', { defaultValue: '执行频率' })}
                    </div>
                    <div className="mt-1 text-xs font-medium text-foreground">
                      {formatHumanScheduleSummary(selectedJob, t, language)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5">
                    <div className="text-[11px] text-muted-foreground">
                      {t('tasksPage.labelWorkingDirectory', { defaultValue: '工作目录' })}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
                      <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{selectedJob.workingFolder || '—'}</span>
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5">
                    <div className="text-[11px] text-muted-foreground">
                      {t('tasksPage.metaLastRunAndCount', { defaultValue: '上次运行 / 累计次数' })}
                    </div>
                    <div className="mt-1 text-xs font-medium text-foreground">
                      {formatDateTimeLabel(selectedJob.lastFiredAt, language)} ·{' '}
                      {t('tasksPage.fireCountLabel', {
                        count: selectedJob.fireCount,
                        defaultValue: '{{count}} 次'
                      })}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5">
                    <div className="text-[11px] text-muted-foreground">
                      {t('tasksPage.fieldDeliveryMode', { defaultValue: '投递方式' })}
                    </div>
                    <div className="mt-1 text-xs font-medium text-foreground">
                      {getDeliveryLabel(selectedJob.deliveryMode, t)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-border/60 bg-muted/15 px-3.5 py-2.5">
                    <div className="text-[11px] text-muted-foreground">
                      {t('tasksPage.fieldMaxIterations', { defaultValue: '最大迭代' })}
                    </div>
                    <div className="mt-1 text-xs font-medium text-foreground">
                      {selectedJob.maxIterations}
                      {selectedJob.deleteAfterRun
                        ? ` · ${t('tasksPage.deleteAfterShort', { defaultValue: '执行后删除' })}`
                        : ''}
                    </div>
                  </div>
                </div>

                {/* Prompt Preview */}
                <div className="rounded-xl border border-border/60 bg-card/50 p-4">
                  <div className="mb-2 text-xs font-medium text-muted-foreground">
                    {t('tasksPage.fieldPrompt', { defaultValue: '执行提示词' })}
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {selectedJob.prompt}
                  </p>
                </div>

                {/* Recent Runs for this Task */}
                <div className="rounded-xl border border-border/60 bg-card/50 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">
                      {t('tasksPage.recentRunsTitle', { defaultValue: '最近执行记录' })}
                    </span>
                    <Badge variant="secondary" className="text-[10px]">
                      {selectedJobRuns.length}
                    </Badge>
                  </div>
                  {selectedJobRuns.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      {t('tasksPage.emptyTaskRuns', { defaultValue: '该任务尚未执行过' })}
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedJobRuns.map((run) => (
                        <button
                          key={run.id}
                          type="button"
                          onClick={() => {
                            setActiveTab('runs')
                            setSelectedRunId(run.id)
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-lg border border-border/50 px-3 py-2 text-left transition-colors hover:bg-muted/40"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 text-[10px] font-medium',
                                getStatusClass(run.status)
                              )}
                            >
                              {getStatusLabel(run.status, t)}
                            </span>
                            <span className="text-xs text-foreground">
                              {formatDateTimeLabel(run.startedAt, language)}
                            </span>
                            {run.runKind === 'trial' && (
                              <Badge variant="outline" className="text-[10px]">
                                {t('tasksPage.trialRun', { defaultValue: '试运行' })}
                              </Badge>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-3 text-[11px] text-muted-foreground">
                            <span>
                              {t('tasksPage.toolCalls', {
                                count: run.toolCallCount,
                                defaultValue: '工具 {{count}}'
                              })}
                            </span>
                            <span className="tabular-nums">
                              {formatDurationMs(run.startedAt, run.finishedAt)}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-full items-center justify-center p-6">
              <div className="flex max-w-sm flex-col items-center gap-3 text-center text-muted-foreground">
                <CalendarClock className="size-10 opacity-25" />
                <div className="text-sm font-medium text-foreground/80">
                  {t('tasksPage.selectTaskPrompt', { defaultValue: '选择左侧定时任务查看详情' })}
                </div>
                <Button size="sm" variant="outline" className="gap-1.5" onClick={openCreateDialog}>
                  <Plus className="size-3.5" />
                  {t('tasksPage.newScheduledTask', { defaultValue: '新建定时任务' })}
                </Button>
              </div>
            </div>
          )
        ) : selectedRun ? (
          <div className="flex h-full min-h-0 flex-col">
            {/* Run Detail Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-6 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-base font-semibold text-foreground">
                    {selectedRun.jobNameSnapshot ??
                      jobsById.get(selectedRun.jobId)?.name ??
                      selectedRun.jobId}
                  </h2>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
                      getStatusClass(selectedRun.status)
                    )}
                  >
                    {selectedRun.status === 'running' && (
                      <Loader2 className="size-3 animate-spin" />
                    )}
                    {getStatusLabel(selectedRun.status, t)}
                  </span>
                  {selectedRun.runKind === 'trial' && (
                    <Badge variant="outline" className="text-[10px]">
                      {t('tasksPage.trialRun', { defaultValue: '试运行' })}
                    </Badge>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{formatDateTimeLabel(selectedRun.startedAt, language)}</span>
                  <span>·</span>
                  <span>{formatDurationMs(selectedRun.startedAt, selectedRun.finishedAt)}</span>
                  <span>·</span>
                  <span>
                    {t('tasksPage.toolCalls', {
                      count: selectedRun.toolCallCount,
                      defaultValue: '工具调用: {{count}}'
                    })}
                  </span>
                  {selectedRun.modelSnapshot && (
                    <>
                      <span>·</span>
                      <span>{selectedRun.modelSnapshot}</span>
                    </>
                  )}
                </div>
              </div>
              {jobsById.get(selectedRun.jobId) && (
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    disabled={jobsById.get(selectedRun.jobId)?.executing}
                    onClick={() => void handleRunNow(selectedRun.jobId)}
                  >
                    <Play className="size-3.5" />
                    {t('tasksPage.runNow', { defaultValue: '立即运行' })}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 gap-1.5 text-xs"
                    onClick={() => {
                      const parentJob = jobsById.get(selectedRun.jobId)
                      if (parentJob) openEditDialog(parentJob)
                    }}
                  >
                    <Pencil className="size-3.5" />
                    {t('tasksPage.editButton', { defaultValue: '编辑' })}
                  </Button>
                </div>
              )}
            </div>

            {/* Run Transcript / Logs */}
            <div className="flex-1 overflow-y-auto px-6 py-4">
              {detailLoading ? (
                <div className="flex h-full items-center justify-center text-muted-foreground">
                  <Loader2 className="size-5 animate-spin" />
                </div>
              ) : runDetail ? (
                <div className="mx-auto max-w-3xl space-y-4">
                  {runDetail.run.error && (
                    <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-3.5">
                      <div className="mb-1.5 flex items-center gap-2 text-xs font-medium text-destructive">
                        <XCircle className="size-4" />
                        {t('tasksPage.errorMessage', { defaultValue: '错误信息' })}
                      </div>
                      <div className="whitespace-pre-wrap text-xs text-destructive/85">
                        {runDetail.run.error}
                      </div>
                    </div>
                  )}

                  {runDetail.messages.length > 0 ? (
                    <RunTranscriptThread messages={runDetail.messages} />
                  ) : (
                    <div className="space-y-3">
                      <div className="rounded-xl border border-dashed border-border/60 bg-muted/10 p-3.5 text-xs text-muted-foreground">
                        {t('tasksPage.legacyRecordNotice')}
                      </div>
                      {runDetail.run.outputSummary && (
                        <div className="rounded-xl border border-border/60 p-3.5">
                          <div className="mb-1.5 text-xs font-medium text-foreground">
                            {t('tasksPage.outputSummary', { defaultValue: '输出摘要' })}
                          </div>
                          <div className="whitespace-pre-wrap text-xs text-muted-foreground">
                            {runDetail.run.outputSummary}
                          </div>
                        </div>
                      )}
                      {runDetail.logs.length > 0 && (
                        <div className="rounded-xl border border-border/60 p-3.5">
                          <div className="mb-2 text-xs font-medium text-foreground">
                            {t('tasksPage.agentExecutionLogs', { defaultValue: '执行日志' })}
                          </div>
                          <div className="space-y-1.5">
                            {runDetail.logs.map((log) => (
                              <div
                                key={log.id}
                                className="flex items-start gap-2 text-[12px] text-muted-foreground"
                              >
                                <span className="w-14 shrink-0 tabular-nums">
                                  {formatTimeLabel(log.timestamp, language)}
                                </span>
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase">
                                  {getLogTypeLabel(log.type, t)}
                                </span>
                                <span className="min-w-0 flex-1 break-words">{log.content}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  {t('tasksPage.noDetailsAvailable', { defaultValue: '暂无详情' })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6">
            <div className="flex max-w-sm flex-col items-center gap-2 text-center text-muted-foreground">
              <History className="size-10 opacity-25" />
              <div className="text-sm font-medium text-foreground/80">
                {t('tasksPage.selectRunToViewDetails', {
                  defaultValue: '选择一条执行记录查看回放'
                })}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Create / Edit Modal */}
      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {t(
                editorMode === 'create'
                  ? 'tasksPage.dialogCreateTitle'
                  : 'tasksPage.dialogEditTitle',
                {
                  defaultValue: editorMode === 'create' ? '新建定时任务' : '编辑定时任务'
                }
              )}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t('tasksPage.dialogSubtitle', {
                defaultValue: '配置执行频率与提示词，系统将在应用运行时按计划自动触发'
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldTaskName', { defaultValue: '任务名称' })}
                </label>
                <Input
                  className="h-8 text-xs"
                  placeholder={t('tasksPage.placeholderTaskName', {
                    defaultValue: '例如：每日代码变更汇总'
                  })}
                  value={editorForm.name}
                  onChange={(event) =>
                    setEditorForm((state) => ({ ...state, name: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldSourceSession', { defaultValue: '关联会话' })}
                </label>
                <select
                  className={SELECT_CLASS}
                  value={editorForm.sessionId}
                  onChange={(event) => handleSessionPreset(event.target.value)}
                >
                  <option value="">
                    {t('tasksPage.unboundSession', { defaultValue: '不绑定会话' })}
                  </option>
                  {sessionSummaries.map((session) => (
                    <option key={session.id} value={session.id}>
                      {session.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-foreground">
                {t('tasksPage.fieldPrompt', { defaultValue: '执行提示词' })}
              </label>
              <Textarea
                className="min-h-28 text-xs leading-relaxed"
                placeholder={t('tasksPage.placeholderPrompt', {
                  defaultValue: '描述定时任务需要 Agent 自动完成的目标和输出要求...'
                })}
                value={editorForm.prompt}
                onChange={(event) =>
                  setEditorForm((state) => ({ ...state, prompt: event.target.value }))
                }
              />
            </div>

            {/* Friendly 5-Mode Schedule Segmented Control */}
            <div className="space-y-2.5 rounded-xl border border-border/60 bg-muted/15 p-3.5">
              <div className="text-xs font-medium text-foreground">
                {t('tasksPage.fieldScheduleType', { defaultValue: '执行频率' })}
              </div>
              <div className="grid grid-cols-5 gap-1 rounded-lg border border-border/60 bg-background p-1">
                {scheduleModeTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setEditorForm((state) => ({ ...state, scheduleMode: tab.id }))}
                    className={cn(
                      'rounded-md py-1.5 text-xs font-medium transition-colors',
                      editorForm.scheduleMode === tab.id
                        ? 'bg-primary text-primary-foreground shadow-xs'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {editorForm.scheduleMode === 'once' && (
                <div className="space-y-1">
                  <div className="text-xs text-muted-foreground">
                    {t('tasksPage.fieldExecutionTime', { defaultValue: '执行时间' })}
                  </div>
                  <Input
                    className="h-8 text-xs"
                    type="datetime-local"
                    value={editorForm.at}
                    onChange={(event) =>
                      setEditorForm((state) => ({ ...state, at: event.target.value }))
                    }
                  />
                </div>
              )}

              {editorForm.scheduleMode === 'daily' && (
                <div className="flex items-center gap-3">
                  <span className="text-xs text-muted-foreground">
                    {t('tasksPage.fieldDailyTime', { defaultValue: '每天触发时间' })}
                  </span>
                  <Input
                    type="time"
                    className="h-8 w-36 text-xs"
                    value={editorForm.dailyTime}
                    onChange={(event) =>
                      setEditorForm((state) => ({ ...state, dailyTime: event.target.value }))
                    }
                  />
                </div>
              )}

              {editorForm.scheduleMode === 'weekly' && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {weekdayOptions.map((day) => {
                      const active = editorForm.weeklyDays.includes(day.value)
                      return (
                        <button
                          key={day.value}
                          type="button"
                          onClick={() => handleToggleWeekday(day.value)}
                          className={cn(
                            'h-7 min-w-[36px] rounded-md border px-2 text-xs font-medium transition-colors',
                            active
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border bg-background text-muted-foreground hover:bg-muted'
                          )}
                        >
                          {day.label}
                        </button>
                      )
                    })}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground">
                      {t('tasksPage.fieldTriggerTime', { defaultValue: '触发时间' })}
                    </span>
                    <Input
                      type="time"
                      className="h-8 w-36 text-xs"
                      value={editorForm.dailyTime}
                      onChange={(event) =>
                        setEditorForm((state) => ({ ...state, dailyTime: event.target.value }))
                      }
                    />
                  </div>
                </div>
              )}

              {editorForm.scheduleMode === 'every' && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Input
                      className="h-8 w-28 text-xs"
                      type="number"
                      min={1}
                      value={editorForm.everyMinutes}
                      onChange={(event) =>
                        setEditorForm((state) => ({ ...state, everyMinutes: event.target.value }))
                      }
                    />
                    <span className="text-xs text-muted-foreground">
                      {t('tasksPage.unitMinutes', { defaultValue: '分钟' })}
                    </span>
                    <div className="ml-auto flex items-center gap-1">
                      {['15', '30', '60', '360'].map((preset) => (
                        <Button
                          key={preset}
                          type="button"
                          size="sm"
                          variant={editorForm.everyMinutes === preset ? 'secondary' : 'outline'}
                          className="h-6 px-2 text-[11px]"
                          onClick={() =>
                            setEditorForm((state) => ({ ...state, everyMinutes: preset }))
                          }
                        >
                          {preset === '360' ? '6h' : `${preset}m`}
                        </Button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {editorForm.scheduleMode === 'cron' && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <div className="text-xs text-muted-foreground">
                      {t('tasksPage.fieldCronExpression', { defaultValue: 'Cron 表达式' })}
                    </div>
                    <Input
                      className="h-8 font-mono text-xs"
                      value={editorForm.expr}
                      onChange={(event) =>
                        setEditorForm((state) => ({ ...state, expr: event.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="text-xs text-muted-foreground">
                      {t('tasksPage.fieldTimezone', { defaultValue: '时区' })}
                    </div>
                    <Input
                      className="h-8 text-xs"
                      value={editorForm.tz}
                      onChange={(event) =>
                        setEditorForm((state) => ({ ...state, tz: event.target.value }))
                      }
                    />
                  </div>
                </div>
              )}
            </div>

            <Separator />

            {/* Model, Working Folder, Delivery */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldModel', { defaultValue: '执行模型' })}
                </label>
                <select
                  className={SELECT_CLASS}
                  value={editorForm.model}
                  onChange={(event) =>
                    setEditorForm((state) => ({
                      ...state,
                      model: event.target.value,
                      modelSource: null
                    }))
                  }
                >
                  <option value="">
                    {t('tasksPage.placeholderModelDefault', {
                      defaultValue: '默认继承 (会话/全局)'
                    })}
                  </option>
                  {editorForm.model &&
                    !chatModelOptions.some((opt) => opt.modelId === editorForm.model) && (
                      <option value={editorForm.model}>{editorForm.model}</option>
                    )}
                  {chatModelOptions.map((opt) => (
                    <option key={opt.modelId} value={opt.modelId}>
                      {opt.modelName} ({opt.providerName})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldWorkingDirectory', { defaultValue: '工作目录' })}
                </label>
                <Input
                  className="h-8 text-xs"
                  placeholder="/path/to/workspace"
                  value={editorForm.workingFolder}
                  onChange={(event) =>
                    setEditorForm((state) => ({ ...state, workingFolder: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldDeliveryMode', { defaultValue: '投递方式' })}
                </label>
                <select
                  className={SELECT_CLASS}
                  value={editorForm.deliveryMode}
                  onChange={(event) =>
                    setEditorForm((state) => ({
                      ...state,
                      deliveryMode: event.target.value as JobEditorFormState['deliveryMode']
                    }))
                  }
                >
                  <option value="desktop">
                    {t('tasksPage.deliveryModeDesktop', { defaultValue: '桌面通知' })}
                  </option>
                  <option value="session">
                    {t('tasksPage.deliveryModeSession', { defaultValue: '写入会话' })}
                  </option>
                  <option value="none">
                    {t('tasksPage.deliveryModeNone', { defaultValue: '不投递' })}
                  </option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldMaxIterations', { defaultValue: '最大迭代次数' })}
                </label>
                <Input
                  className="h-8 text-xs"
                  type="number"
                  min={1}
                  value={editorForm.maxIterations}
                  onChange={(event) =>
                    setEditorForm((state) => ({ ...state, maxIterations: event.target.value }))
                  }
                />
              </div>
            </div>

            {editorForm.deliveryMode === 'session' && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground">
                  {t('tasksPage.fieldTargetSession', {
                    defaultValue: '目标会话 ID（留空则写入关联会话）'
                  })}
                </label>
                <Input
                  className="h-8 text-xs"
                  value={editorForm.deliveryTarget}
                  onChange={(event) =>
                    setEditorForm((state) => ({ ...state, deliveryTarget: event.target.value }))
                  }
                />
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={editorForm.deleteAfterRun}
                onChange={(event) =>
                  setEditorForm((state) => ({ ...state, deleteAfterRun: event.target.checked }))
                }
              />
              {t('tasksPage.deleteAfterExecution', {
                defaultValue: '执行完成后自动删除计划（历史记录仍保留）'
              })}
            </label>

            <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {t('tasksPage.scheduleNoticeBanner', {
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '本地时区',
                  defaultValue:
                    '使用 {{timezone}}。若应用关闭或休眠期间错过触发时间，不会补跑，系统将在下一个匹配时间执行。'
                })}
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>
              {t('tasksPage.cancel', { defaultValue: '取消' })}
            </Button>
            <Button onClick={() => void handleSubmit()} disabled={submitting}>
              {submitting ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : null}
              {t('tasksPage.save', { defaultValue: '保存' })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
