import { Image as ImageIcon, Trash2 } from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import type { DrawRun, DrawRunImage } from '@renderer/lib/draw-history'
import type { VideoTask } from '../../../../../shared/media-runtime'
import { DrawRunCard } from './DrawRunCard'

export type GalleryFilter = 'all' | 'image' | 'video' | 'gif'

export interface DrawGalleryPanelProps {
  runs: DrawRun[]
  videoTasks?: VideoTask[]
  filter: GalleryFilter
  onFilterChange: (filter: GalleryFilter) => void
  isGenerating: boolean
  onClearHistory: () => void
  onDeleteRun: (runId: string) => void
  onRetryGifRun: (run: DrawRun) => void
  onDownloadAsset: (image: DrawRunImage | null, fallbackName: string) => void
  onUseAsReference: (image: DrawRunImage) => void
  onSendToVideo: (image: DrawRunImage, prompt?: string) => void
  onSendToCanvas: (image: DrawRunImage, title?: string) => void
  onReusePrompt: (run: DrawRun) => void
  renderVideoCard?: (task: VideoTask) => React.ReactNode
}

type GalleryEntry =
  | { kind: 'run'; id: string; createdAt: number; active: boolean; run: DrawRun }
  | { kind: 'video'; id: string; createdAt: number; active: boolean; task: VideoTask }

export function DrawGalleryPanel({
  runs,
  videoTasks = [],
  filter,
  onFilterChange,
  isGenerating,
  onClearHistory,
  onDeleteRun,
  onRetryGifRun,
  onDownloadAsset,
  onUseAsReference,
  onSendToVideo,
  onSendToCanvas,
  onReusePrompt,
  renderVideoCard
}: DrawGalleryPanelProps): React.JSX.Element {
  const { t } = useTranslation('layout')

  const entries = useMemo<GalleryEntry[]>(() => {
    const items: GalleryEntry[] = []
    if (filter === 'all' || filter === 'image' || filter === 'gif') {
      for (const run of runs) {
        if (filter === 'image' && run.mode !== 'image') continue
        if (filter === 'gif' && run.mode !== 'gif') continue
        items.push({
          kind: 'run',
          id: `run:${run.id}`,
          createdAt: run.createdAt,
          active: run.isGenerating,
          run
        })
      }
    }
    if (filter === 'all' || filter === 'video') {
      for (const task of videoTasks) {
        items.push({
          kind: 'video',
          id: `video:${task.id}`,
          createdAt: task.createdAt,
          active: task.state === 'queued' || task.state === 'running',
          task
        })
      }
    }
    return items.sort((a, b) => {
      if (a.active !== b.active) return Number(b.active) - Number(a.active)
      return b.createdAt - a.createdAt
    })
  }, [filter, runs, videoTasks])

  const counts = useMemo(
    () => ({
      all: runs.length + videoTasks.length,
      image: runs.filter((run) => run.mode === 'image').length,
      video: videoTasks.length,
      gif: runs.filter((run) => run.mode === 'gif').length
    }),
    [runs, videoTasks]
  )

  return (
    <div className="flex min-h-[420px] min-w-0 flex-1 flex-col md:min-h-0">
      <div className="flex min-h-0 flex-1 flex-col rounded-2xl border bg-card/50 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-1 rounded-lg border bg-muted/20 p-0.5">
            {(['all', 'image', 'video', 'gif'] as GalleryFilter[]).map((item) => (
              <Button
                key={item}
                variant={filter === item ? 'secondary' : 'ghost'}
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={() => onFilterChange(item)}
              >
                {t(`drawPage.studio.filter.${item}`)}
                <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">
                  {counts[item]}
                </Badge>
              </Button>
            ))}
          </div>

          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={onClearHistory}
            disabled={runs.length === 0 || isGenerating}
          >
            <Trash2 className="size-3.5" />
            {t('drawPage.clearHistory')}
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {entries.length === 0 ? (
            <div className="flex h-full min-h-[320px] items-center justify-center rounded-2xl border border-dashed border-border/70 bg-background/40 p-8 text-center">
              <div className="max-w-sm">
                <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <ImageIcon className="size-6" />
                </div>
                <h3 className="mt-4 text-base font-semibold">{t('drawPage.emptyTitle')}</h3>
                <p className="mt-2 text-sm text-muted-foreground">{t('drawPage.emptyDesc')}</p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {entries.map((entry) =>
                entry.kind === 'run' ? (
                  <DrawRunCard
                    key={entry.id}
                    run={entry.run}
                    onDeleteRun={onDeleteRun}
                    onRetryGifRun={onRetryGifRun}
                    onDownloadAsset={onDownloadAsset}
                    onUseAsReference={onUseAsReference}
                    onSendToVideo={onSendToVideo}
                    onSendToCanvas={onSendToCanvas}
                    onReusePrompt={onReusePrompt}
                  />
                ) : renderVideoCard ? (
                  <div key={entry.id}>{renderVideoCard(entry.task)}</div>
                ) : null
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
