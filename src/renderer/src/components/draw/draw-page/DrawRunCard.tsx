import {
  ChevronDown,
  CopyPlus,
  Download,
  ImagePlus,
  Loader2,
  RefreshCcw,
  Sparkles,
  Square,
  Trash2,
  Video,
  Workflow
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from '@renderer/components/ui/collapsible'
import { ImageGenerationErrorCard } from '@renderer/components/chat/ImageGenerationErrorCard'
import { ImagePreview } from '@renderer/components/chat/ImagePreview'
import type { DrawRun, DrawRunImage } from '@renderer/lib/draw-history'
import { cn } from '@renderer/lib/utils'
import {
  buildNoImageOutputDetails,
  formatTime,
  getGifAssets,
  getRunStatusLabel,
  isNoImageOutputErrorMessage
} from './draw-page-helpers'

export interface DrawRunCardProps {
  run: DrawRun
  onDeleteRun: (runId: string) => void
  onRetryGifRun: (run: DrawRun) => void
  onDownloadAsset: (image: DrawRunImage | null, fallbackName: string) => void
  onUseAsReference?: (image: DrawRunImage) => void
  onSendToVideo?: (image: DrawRunImage, prompt?: string) => void
  onSendToCanvas?: (image: DrawRunImage, title?: string) => void
  onReusePrompt?: (run: DrawRun) => void
}

export function DrawRunCard({
  run,
  onDeleteRun,
  onRetryGifRun,
  onDownloadAsset,
  onUseAsReference,
  onSendToVideo,
  onSendToCanvas,
  onReusePrompt
}: DrawRunCardProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const gifAssets = run.mode === 'gif' ? getGifAssets(run) : { grid: null, gif: null, frames: [] }
  const gifFallbackImages =
    run.mode === 'gif'
      ? run.images.filter((image) => !image.kind || image.kind === 'generated')
      : []
  const errorDetails =
    run.error?.details ??
    (run.error && isNoImageOutputErrorMessage(run.error.message)
      ? buildNoImageOutputDetails(run, t)
      : undefined)

  const renderImageActions = (image: DrawRunImage, index: number): React.JSX.Element => (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {onUseAsReference && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-[11px]"
          onClick={() => onUseAsReference(image)}
        >
          <ImagePlus className="size-3" />
          {t('drawPage.studio.useAsReference')}
        </Button>
      )}
      {onSendToVideo && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-[11px]"
          onClick={() => onSendToVideo(image, run.prompt)}
        >
          <Video className="size-3" />
          {t('drawPage.studio.imageToVideo')}
        </Button>
      )}
      {onSendToCanvas && (
        <Button
          variant="outline"
          size="sm"
          className="h-7 gap-1 px-2 text-[11px]"
          onClick={() => onSendToCanvas(image, run.prompt.slice(0, 32))}
        >
          <Workflow className="size-3" />
          {t('drawPage.studio.sendToCanvas')}
        </Button>
      )}
      {image.filePath && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-[11px]"
          onClick={() => onDownloadAsset(image, `draw-${run.id}-${index + 1}.png`)}
        >
          <Download className="size-3" />
          {t('drawPage.studio.download')}
        </Button>
      )}
    </div>
  )

  return (
    <div
      className={cn(
        'rounded-2xl border bg-background/70 p-4 shadow-sm',
        run.isGenerating && 'border-primary/40 ring-1 ring-primary/15'
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-relaxed">{run.prompt}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            <Badge variant="secondary" className="text-[10px] font-normal">
              {run.providerName}
            </Badge>
            <Badge variant="outline" className="text-[10px] font-normal">
              {run.modelName}
            </Badge>
            <Badge variant="outline" className="text-[10px] font-normal">
              {run.mode === 'gif' ? t('drawPage.modeGif') : t('drawPage.modeImage')}
            </Badge>
            <span>{formatTime(run.createdAt)}</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <div
            className={cn(
              'flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium',
              run.isGenerating
                ? 'bg-primary/10 text-primary'
                : run.error
                  ? 'bg-destructive/10 text-destructive'
                  : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
            )}
          >
            {run.isGenerating ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : run.error ? (
              <Square className="size-3.5" />
            ) : (
              <Sparkles className="size-3.5" />
            )}
            {getRunStatusLabel(run, t)}
          </div>
          {onReusePrompt && run.mode === 'image' && (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => onReusePrompt(run)}
              aria-label={t('drawPage.studio.reuseParams')}
              title={t('drawPage.studio.reuseParams')}
            >
              <CopyPlus className="size-3.5" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => onDeleteRun(run.id)}
            disabled={run.isGenerating}
            aria-label={t('drawPage.deleteRecord')}
            title={t('drawPage.deleteRecord')}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {run.mode === 'gif' && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => onRetryGifRun(run)}
            disabled={run.isGenerating || !run.meta?.gif}
          >
            <RefreshCcw className="size-3.5" />
            {t('drawPage.retryGif')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => onDownloadAsset(gifAssets.gif, 'animation.gif')}
            disabled={!gifAssets.gif}
          >
            <Download className="size-3.5" />
            {t('drawPage.downloadGif')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => onDownloadAsset(gifAssets.grid, 'grid.png')}
            disabled={!gifAssets.grid}
          >
            <Download className="size-3.5" />
            {t('drawPage.downloadGrid')}
          </Button>
        </div>
      )}

      {run.isGenerating && run.previewImage && (
        <div className="mt-4">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t('drawPage.realtimePreview')}
            </span>
            {typeof run.previewImageIndex === 'number' && (
              <Badge variant="outline" className="text-[10px] font-normal">
                {t('drawPage.previewIndex', { index: run.previewImageIndex + 1 })}
              </Badge>
            )}
          </div>
          <ImagePreview
            src={run.previewImage.src}
            alt={run.prompt}
            filePath={run.previewImage.filePath}
          />
        </div>
      )}

      {run.error && (
        <div className="mt-4">
          <ImageGenerationErrorCard
            code={run.error.code}
            message={run.error.message}
            details={errorDetails}
          />
        </div>
      )}

      {run.mode === 'gif' ? (
        <>
          {(gifAssets.gif || gifAssets.grid) && (
            <div className="mt-4 grid gap-3 lg:grid-cols-2">
              {gifAssets.gif && (
                <div>
                  <p className="mb-2 text-xs font-medium text-muted-foreground">
                    {t('drawPage.gifOutputLabel')}
                  </p>
                  <ImagePreview
                    src={gifAssets.gif.src}
                    alt={run.prompt}
                    filePath={gifAssets.gif.filePath}
                  />
                </div>
              )}
              {gifAssets.grid && (
                <div>
                  <p className="mb-2 text-xs font-medium text-muted-foreground">
                    {t('drawPage.gifGridLabel')}
                  </p>
                  <ImagePreview
                    src={gifAssets.grid.src}
                    alt={run.prompt}
                    filePath={gifAssets.grid.filePath}
                  />
                </div>
              )}
            </div>
          )}

          {gifAssets.frames.length > 0 && (
            <Collapsible className="mt-4 rounded-xl border bg-muted/10 px-3 py-2">
              <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-foreground">
                <span>{t('drawPage.framesSectionTitle', { count: gifAssets.frames.length })}</span>
                <ChevronDown className="size-4 text-muted-foreground" />
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-3">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {gifAssets.frames.map((image, index) => (
                    <div key={image.id}>
                      <p className="mb-2 text-xs font-medium text-muted-foreground">
                        {t('drawPage.gifFrameLabel', { index: index + 1 })}
                      </p>
                      <ImagePreview src={image.src} alt={run.prompt} filePath={image.filePath} />
                    </div>
                  ))}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )}

          {gifFallbackImages.length > 0 &&
            !gifAssets.gif &&
            !gifAssets.grid &&
            gifAssets.frames.length === 0 && (
              <div className="mt-4 grid gap-3 lg:grid-cols-2">
                {gifFallbackImages.map((image, index) => (
                  <div key={image.id}>
                    <ImagePreview src={image.src} alt={run.prompt} filePath={image.filePath} />
                    {renderImageActions(image, index)}
                  </div>
                ))}
              </div>
            )}
        </>
      ) : (
        run.images.length > 0 && (
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {run.images.map((image, index) => (
              <div key={image.id}>
                <ImagePreview src={image.src} alt={run.prompt} filePath={image.filePath} />
                {renderImageActions(image, index)}
              </div>
            ))}
          </div>
        )
      )}
    </div>
  )
}
