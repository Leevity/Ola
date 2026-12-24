import { useEffect, useState } from 'react'
import { Clock3, Download, Film, Loader2, RotateCcw, Square, Trash2, Workflow } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { Button } from '@renderer/components/ui/button'
import { Badge } from '@renderer/components/ui/badge'
import { LocalizedErrorPanel } from '@renderer/components/ui/LocalizedErrorPanel'
import {
  LONG_WAIT_HINT_TEXT,
  formatElapsedChinese,
  resolveLongTaskStage,
  shouldShowLongWaitHint
} from '@renderer/lib/long-task-feedback'
import { cn } from '@renderer/lib/utils'
import type { VideoTask } from '../../../../../shared/media-runtime'
import { formatTime } from './draw-page-helpers'

export interface VideoTaskCardProps {
  task: VideoTask
  onCancel: (id: string) => void
  onDelete: (id: string) => void
  onSendToCanvas?: (task: VideoTask) => void
  onReusePrompt?: (task: VideoTask) => void
}

export function VideoTaskCard({
  task,
  onCancel,
  onDelete,
  onSendToCanvas,
  onReusePrompt
}: VideoTaskCardProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const stageView = resolveLongTaskStage(task.state, task.progress)
  const isActive = stageView.isActive
  const progressPct = stageView.credibleProgress ?? 0
  const [now, setNow] = useState(() => Date.now())
  const [cancelling, setCancelling] = useState(false)

  useEffect(() => {
    if (!isActive) {
      setCancelling(false)
      return
    }
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isActive])

  const elapsedMs = Math.max(0, (isActive ? now : task.updatedAt || now) - task.createdAt)
  const showLongWaitHint = isActive && shouldShowLongWaitHint(elapsedMs)

  const statusVariant =
    task.state === 'failed' ? 'destructive' : task.state === 'completed' ? 'secondary' : 'outline'

  // Save through Main (native dialog + file copy). Clicking an <a download> on the
  // cross-origin ola-media:// preview URL navigates the window instead of downloading.
  const handleDownload = async (): Promise<void> => {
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
    }
  }

  const handleCancelClick = (): void => {
    setCancelling(true)
    onCancel(task.id)
  }

  return (
    <div className="group rounded-xl border bg-card/80 p-4 shadow-xs transition-colors hover:border-border">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge variant="outline" className="gap-1 font-normal">
            <Film className="size-3" />
            {t('drawPage.studio.modeVideoShort')}
          </Badge>
          <Badge variant={statusVariant} className="gap-1 font-normal">
            {isActive ? <Loader2 className="size-3 animate-spin" /> : null}
            {stageView.label}
          </Badge>
          <span className="text-muted-foreground">{task.model}</span>
          {task.request?.aspectRatio ? (
            <span className="text-muted-foreground">· {task.request.aspectRatio}</span>
          ) : null}
          {task.request?.durationSeconds ? (
            <span className="text-muted-foreground">· {task.request.durationSeconds}s</span>
          ) : null}
          {task.request?.resolution ? (
            <span className="text-muted-foreground">· {task.request.resolution}</span>
          ) : null}
          <span className="text-muted-foreground/70">· {formatTime(task.createdAt)}</span>
        </div>

        <div className="flex items-center gap-1">
          {onReusePrompt ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              title={t('drawPage.studio.reuseParams')}
              aria-label={t('drawPage.studio.reuseParams')}
              onClick={() => onReusePrompt(task)}
            >
              <RotateCcw className="size-3.5" />
            </Button>
          ) : null}
          {isActive ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              disabled={cancelling}
              onClick={handleCancelClick}
            >
              {cancelling ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Square className="size-3" />
              )}
              {cancelling ? '取消中...' : t('drawPage.graph.cancel')}
            </Button>
          ) : (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7 text-muted-foreground hover:text-destructive"
              title={t('drawPage.deleteRecord')}
              aria-label={t('drawPage.deleteRecord')}
              onClick={() => onDelete(task.id)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      <p className="mb-3 line-clamp-3 text-xs leading-relaxed text-foreground/90">{task.prompt}</p>

      {isActive ? (
        <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>{stageView.label}</span>
            <span className="inline-flex items-center gap-2 tabular-nums">
              <span className="inline-flex items-center gap-1">
                <Clock3 className="size-3" />
                已用时 {formatElapsedChinese(elapsedMs)}
              </span>
              <span>{progressPct > 0 ? `${progressPct}%` : '...'}</span>
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                'h-full rounded-full bg-primary transition-all duration-300',
                progressPct === 0 && 'w-1/3 animate-pulse'
              )}
              style={progressPct > 0 ? { width: `${progressPct}%` } : undefined}
            />
          </div>
          {showLongWaitHint ? (
            <p className="text-[11px] text-amber-600 dark:text-amber-400">{LONG_WAIT_HINT_TEXT}</p>
          ) : null}
        </div>
      ) : null}

      {task.state === 'completed' && task.previewUrl ? (
        <div className="space-y-2">
          <video
            controls
            preload="metadata"
            src={task.previewUrl}
            className="max-h-[420px] w-full rounded-lg border bg-black object-contain"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {onSendToCanvas ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={() => onSendToCanvas(task)}
              >
                <Workflow className="size-3.5" />
                {t('drawPage.studio.sendToCanvas')}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => void handleDownload()}
            >
              <Download className="size-3.5" />
              {t('drawPage.studio.download')}
            </Button>
          </div>
        </div>
      ) : null}

      {task.error ? (
        <LocalizedErrorPanel
          rawError={task.error}
          context="video"
          onRetry={onReusePrompt ? () => onReusePrompt(task) : undefined}
          className="mt-2"
        />
      ) : null}
    </div>
  )
}
