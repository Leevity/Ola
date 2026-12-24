import * as React from 'react'
import { Clock3, Download, Loader2, Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { LocalizedErrorPanel } from '@renderer/components/ui/LocalizedErrorPanel'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import {
  LONG_WAIT_HINT_TEXT,
  formatElapsedChinese,
  resolveLongTaskStage,
  shouldShowLongWaitHint
} from '@renderer/lib/long-task-feedback'
import { decodeStructuredToolResult } from '@renderer/lib/tools/tool-result-format'
import type { ToolResultContent } from '@renderer/lib/api/types'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type { VideoTask } from '../../../../shared/media-runtime'

function parseTaskId(output: ToolResultContent): string | null {
  const outputText =
    typeof output === 'string'
      ? output
      : output
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
  const decoded = decodeStructuredToolResult(outputText)
  if (!decoded || Array.isArray(decoded) || decoded.type !== 'video_generation_task') return null
  return typeof decoded.taskId === 'string' ? decoded.taskId : null
}

export function VideoGenerationTaskCard({
  output
}: {
  output: ToolResultContent
}): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const taskId = React.useMemo(() => parseTaskId(output), [output])
  const [task, setTask] = React.useState<VideoTask | null>(null)
  const [cancelPending, setCancelPending] = React.useState(false)
  const [downloadPending, setDownloadPending] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [now, setNow] = React.useState(() => Date.now())
  const mountedAtRef = React.useRef(Date.now())

  React.useEffect(() => {
    setTask(null)
    setLoadError(null)
    if (!taskId) return
    let disposed = false
    let timer: number | undefined
    const refresh = async (): Promise<void> => {
      try {
        const tasks = (await ipcClient.invoke('media:tasks-list')) as VideoTask[]
        if (disposed) return
        const next = tasks.find((item) => item.id === taskId) ?? null
        setTask(next)
        setLoadError(null)
        if (!next || ['queued', 'running'].includes(next.state)) {
          timer = window.setTimeout(() => void refresh(), 2500)
        }
      } catch (error) {
        if (disposed) return
        setTask(null)
        setLoadError(error instanceof Error ? error.message : String(error))
        timer = window.setTimeout(() => void refresh(), 2500)
      }
    }
    void refresh()
    return () => {
      disposed = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [taskId, workspaceId])

  const state = task?.state ?? 'queued'
  const stageView = resolveLongTaskStage(state, task?.progress)
  const active = stageView.isActive

  React.useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])

  if (!taskId) return null

  const progressPct = stageView.credibleProgress ?? 0
  const startedAt = task?.createdAt ?? mountedAtRef.current
  const elapsedMs = Math.max(0, (active ? now : task?.updatedAt || now) - startedAt)
  const showLongWaitHint = active && shouldShowLongWaitHint(elapsedMs)

  const cancel = async (): Promise<void> => {
    setCancelPending(true)
    try {
      const result = (await ipcClient.invoke('media:task-cancel', { id: taskId })) as {
        success: boolean
      }
      if (!result.success)
        throw new Error(
          t('executionResults.mediaCancelUnavailable', {
            defaultValue: '当前状态或工作区下无法取消该任务。'
          })
        )
      const tasks = (await ipcClient.invoke('media:tasks-list')) as VideoTask[]
      setTask(tasks.find((item) => item.id === taskId) ?? null)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      setCancelPending(false)
    }
  }

  // Save through Main native dialog IPC (G1: never use <a download> on ola-media:// URLs).
  const handleDownload = async (): Promise<void> => {
    if (!task) return
    setDownloadPending(true)
    try {
      const result = (await ipcClient.invoke('media:task-download', { id: task.id })) as {
        success?: boolean
        canceled?: boolean
        error?: string
      }
      if (result?.canceled) return
      if (result?.error || !result?.success) {
        throw new Error(result?.error || 'Video download failed')
      }
      toast.success(t('drawPage.downloadSuccess'))
    } catch (error) {
      toast.error(t('drawPage.downloadFailed'), {
        description: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setDownloadPending(false)
    }
  }

  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">
          {t('toolCall.videoGeneration.title', { defaultValue: '视频生成' })}
        </span>
        <span className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
          {active ? <Loader2 className="size-3 animate-spin" /> : null}
          {stageView.label}
        </span>
        {active ? (
          <span className="ml-auto inline-flex items-center gap-2 tabular-nums text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Clock3 className="size-3" />
              已用时 {formatElapsedChinese(elapsedMs)}
            </span>
            <span>{progressPct > 0 ? `${progressPct}%` : '...'}</span>
          </span>
        ) : null}
      </div>
      {active ? (
        <div className="space-y-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-300"
              style={{ width: `${Math.max(3, progressPct)}%` }}
            />
          </div>
          {showLongWaitHint ? (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">{LONG_WAIT_HINT_TEXT}</p>
          ) : null}
        </div>
      ) : null}
      {task?.previewUrl && task.workspaceId === workspaceId && state === 'completed' ? (
        <div className="space-y-2">
          <video
            className="max-h-80 w-full rounded-lg border bg-black object-contain"
            controls
            preload="metadata"
            src={task.previewUrl}
          />
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={downloadPending}
              onClick={() => void handleDownload()}
            >
              {downloadPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {t('drawPage.studio.download', { defaultValue: '下载' })}
            </Button>
          </div>
        </div>
      ) : null}
      {loadError ? <LocalizedErrorPanel rawError={loadError} context="video" /> : null}
      {task?.error ? <LocalizedErrorPanel rawError={task.error} context="video" /> : null}
      {active ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 gap-1 px-2 text-xs"
          disabled={cancelPending}
          onClick={() => void cancel()}
        >
          {cancelPending ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Square className="size-3" />
          )}
          {cancelPending
            ? '取消中...'
            : t('drawPage.graph.cancel', {
                defaultValue: t('toolCall.videoGeneration.cancel', { defaultValue: '取消生成' })
              })}
        </Button>
      ) : null}
    </div>
  )
}
