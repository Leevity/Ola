import {
  ChevronLeft,
  ChevronRight,
  Film,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Sparkles,
  Square,
  Trash2,
  Video,
  X
} from 'lucide-react'
import type { ChangeEvent, ClipboardEvent, DragEvent, RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@renderer/components/ui/tooltip'
import { ModelIcon, ProviderIcon } from '@renderer/components/settings/provider-icons'
import type {
  AIModelConfig,
  AIProvider,
  ResponsesImageGenerationQuality
} from '@renderer/lib/api/types'
import { ACCEPTED_IMAGE_TYPES, type ImageAttachment } from '@renderer/lib/image-attachments'
import type { DrawGifInputMode } from '@renderer/lib/draw-history'
import { cn } from '@renderer/lib/utils'
import { CapabilityGateBanner } from './CapabilityGateBanner'
import {
  DRAW_IMAGE_QUALITY_OPTIONS,
  DRAW_IMAGE_SIZE_OPTIONS,
  DRAW_STREAM_PARTIAL_IMAGES,
  type DrawImageSizeOption
} from './draw-page-helpers'

export type StudioComposerMode = 'image' | 'video' | 'gif'

export interface DrawComposerPanelProps {
  collapsed: boolean
  onToggleCollapse: () => void
  composerMode: StudioComposerMode
  onComposerModeChange: (mode: StudioComposerMode) => void
  hasImageModels: boolean
  selectedProvider: AIProvider | null
  selectedModel: AIModelConfig | null
  onOpenModelDialog: () => void
  onOpenProviderSettings: () => void
  prompt: string
  onPromptChange: (value: string) => void
  drawImageQuality: ResponsesImageGenerationQuality
  onDrawImageQualityChange: (value: ResponsesImageGenerationQuality) => void
  drawImageSize: DrawImageSizeOption
  onDrawImageSizeChange: (value: DrawImageSizeOption) => void
  streamPreviewActive: boolean
  streamPreviewSupported: boolean
  onStreamPreviewChange: (enabled: boolean) => void
  imageQualitySupported: boolean
  gifInputMode: DrawGifInputMode
  onGifInputModeChange: (mode: DrawGifInputMode) => void
  gifCharacterPrompt: string
  onGifCharacterPromptChange: (value: string) => void
  gifStylePrompt: string
  onGifStylePromptChange: (value: string) => void
  gifActionPrompt: string
  onGifActionPromptChange: (value: string) => void
  attachedImages: ImageAttachment[]
  onRemoveAttachedImage: (id: string) => void
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  onDrop: (event: DragEvent<HTMLTextAreaElement>) => void
  fileInputRef: RefObject<HTMLInputElement | null>
  onFileInputChange: (event: ChangeEvent<HTMLInputElement>) => void
  isGenerating: boolean
  canGenerate: boolean
  canOptimizePrompt: boolean
  onOpenOptimizationDialog: () => void
  onGenerate: () => void
  onStop: () => void
  onClear: () => void
  videoComposerSlot?: React.ReactNode
}

export function DrawComposerPanel({
  collapsed,
  onToggleCollapse,
  composerMode,
  onComposerModeChange,
  hasImageModels,
  selectedProvider,
  selectedModel,
  onOpenModelDialog,
  onOpenProviderSettings,
  prompt,
  onPromptChange,
  drawImageQuality,
  onDrawImageQualityChange,
  drawImageSize,
  onDrawImageSizeChange,
  streamPreviewActive,
  streamPreviewSupported,
  onStreamPreviewChange,
  imageQualitySupported,
  gifInputMode,
  onGifInputModeChange,
  gifCharacterPrompt,
  onGifCharacterPromptChange,
  gifStylePrompt,
  onGifStylePromptChange,
  gifActionPrompt,
  onGifActionPromptChange,
  attachedImages,
  onRemoveAttachedImage,
  onPaste,
  onDrop,
  fileInputRef,
  onFileInputChange,
  isGenerating,
  canGenerate,
  canOptimizePrompt,
  onOpenOptimizationDialog,
  onGenerate,
  onStop,
  onClear,
  videoComposerSlot
}: DrawComposerPanelProps): React.JSX.Element {
  const { t } = useTranslation('layout')

  if (collapsed) {
    return (
      <div className="hidden md:flex md:w-12 md:shrink-0 md:flex-col md:items-center md:gap-2 md:rounded-2xl md:border md:bg-card/50 md:py-3">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onToggleCollapse}
              aria-label={t('drawPage.studio.expandComposer')}
            >
              <ChevronRight className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right">{t('drawPage.studio.expandComposer')}</TooltipContent>
        </Tooltip>
      </div>
    )
  }

  const charCount =
    composerMode === 'gif'
      ? gifCharacterPrompt.trim().length +
        gifStylePrompt.trim().length +
        gifActionPrompt.trim().length
      : prompt.trim().length

  return (
    <div className="flex min-h-0 min-w-0 flex-col md:w-[390px] md:shrink-0 md:overflow-hidden lg:w-[410px]">
      <div className="flex min-h-0 flex-col rounded-2xl border bg-card/50 p-3.5 shadow-sm md:flex-1 md:overflow-hidden">
        {/* Mode switcher + collapse */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="grid flex-1 grid-cols-3 rounded-lg border bg-muted/30 p-0.5">
            <Button
              variant={composerMode === 'image' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => onComposerModeChange('image')}
              disabled={isGenerating}
            >
              <ImageIcon className="size-3.5" />
              {t('drawPage.studio.modeImageShort')}
            </Button>
            <Button
              variant={composerMode === 'video' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => onComposerModeChange('video')}
              disabled={isGenerating}
            >
              <Video className="size-3.5" />
              {t('drawPage.studio.modeVideoShort')}
            </Button>
            <Button
              variant={composerMode === 'gif' ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => onComposerModeChange('gif')}
              disabled={isGenerating}
            >
              <Film className="size-3.5" />
              {t('drawPage.studio.modeGifShort')}
            </Button>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="hidden md:inline-flex"
                onClick={onToggleCollapse}
                aria-label={t('drawPage.studio.collapseComposer')}
              >
                <ChevronLeft className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{t('drawPage.studio.collapseComposer')}</TooltipContent>
          </Tooltip>
        </div>

        {composerMode === 'video' ? (
          <div className="mt-3 flex min-h-0 flex-1 flex-col overflow-y-auto pr-0.5">
            {videoComposerSlot}
          </div>
        ) : !hasImageModels ? (
          <div className="mt-4 flex flex-1 items-center justify-center">
            <CapabilityGateBanner kind="imageModel" />
          </div>
        ) : (
          <>
            {/* Prominent prompt / GIF form area */}
            {composerMode === 'image' ? (
              <div className="mt-3 flex min-h-0 flex-1 flex-col">
                <div className="mb-1.5 flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      {t('drawPage.promptSection')}
                    </span>
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                      {charCount}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => fileInputRef.current?.click()}
                          aria-label={t('drawPage.addImage')}
                        >
                          <ImagePlus className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t('drawPage.addImage')}</TooltipContent>
                    </Tooltip>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 gap-1 px-2 text-[11px]"
                      onClick={onOpenOptimizationDialog}
                      disabled={!canOptimizePrompt}
                    >
                      <Sparkles className="size-3" />
                      {t('drawPage.optimizePrompt')}
                    </Button>
                  </div>
                </div>

                <Textarea
                  value={prompt}
                  onChange={(event) => onPromptChange(event.target.value)}
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canGenerate) {
                      event.preventDefault()
                      onGenerate()
                    }
                  }}
                  onPaste={onPaste}
                  onDrop={onDrop}
                  onDragOver={(event) => {
                    if (event.dataTransfer.types.includes('Files')) {
                      event.preventDefault()
                    }
                  }}
                  placeholder={t('drawPage.promptPlaceholder')}
                  className="min-h-[180px] flex-1 resize-none overflow-y-auto text-sm leading-relaxed [field-sizing:fixed]"
                />

                {attachedImages.length > 0 && (
                  <div className="mt-2.5 flex shrink-0 flex-wrap gap-2">
                    {attachedImages.map((image) => (
                      <div
                        key={image.id}
                        className="group relative size-14 overflow-hidden rounded-lg border bg-background/60"
                      >
                        <img src={image.dataUrl} alt="" className="size-full object-cover" />
                        <Button
                          variant="secondary"
                          size="icon-xs"
                          className="absolute top-0.5 right-0.5 size-5 opacity-100 shadow-sm md:opacity-0 md:transition-opacity md:group-hover:opacity-100"
                          onClick={() => onRemoveAttachedImage(image.id)}
                          aria-label={t('drawPage.removeImage')}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                <p className="mt-1.5 shrink-0 text-[11px] text-muted-foreground">
                  {t('drawPage.pasteImageHint')}
                </p>
              </div>
            ) : (
              <div className="mt-3 flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant={gifInputMode === 'text' ? 'default' : 'outline'}
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => onGifInputModeChange('text')}
                      disabled={isGenerating}
                    >
                      {t('drawPage.gifTextMode')}
                    </Button>
                    <Button
                      variant={gifInputMode === 'reference' ? 'default' : 'outline'}
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      onClick={() => onGifInputModeChange('reference')}
                      disabled={isGenerating}
                    >
                      {t('drawPage.gifReferenceMode')}
                    </Button>
                  </div>
                  {gifInputMode === 'reference' && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <ImagePlus className="size-3.5" />
                      {t('drawPage.addImage')}
                    </Button>
                  )}
                </div>

                {attachedImages.length > 0 && (
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {attachedImages.map((image) => (
                      <div
                        key={image.id}
                        className="group relative size-14 overflow-hidden rounded-lg border bg-background/60"
                      >
                        <img src={image.dataUrl} alt="" className="size-full object-cover" />
                        <Button
                          variant="secondary"
                          size="icon-xs"
                          className="absolute top-0.5 right-0.5 size-5"
                          onClick={() => onRemoveAttachedImage(image.id)}
                          aria-label={t('drawPage.removeImage')}
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {gifInputMode === 'text' ? (
                  <div>
                    <p className="mb-1 text-xs font-medium text-foreground">
                      {t('drawPage.gifCharacterLabel')}
                    </p>
                    <Input
                      value={gifCharacterPrompt}
                      onChange={(event) => onGifCharacterPromptChange(event.target.value)}
                      placeholder={t('drawPage.gifCharacterPlaceholder')}
                      className="h-8 text-xs"
                    />
                  </div>
                ) : (
                  <div>
                    <p className="mb-1 text-xs font-medium text-foreground">
                      {t('drawPage.gifCharacterOptionalLabel')}
                    </p>
                    <Input
                      value={gifCharacterPrompt}
                      onChange={(event) => onGifCharacterPromptChange(event.target.value)}
                      placeholder={t('drawPage.gifCharacterOptionalPlaceholder')}
                      className="h-8 text-xs"
                    />
                  </div>
                )}

                <div>
                  <p className="mb-1 text-xs font-medium text-foreground">
                    {t('drawPage.gifStyleLabel')}
                  </p>
                  <Input
                    value={gifStylePrompt}
                    onChange={(event) => onGifStylePromptChange(event.target.value)}
                    placeholder={t('drawPage.gifStylePlaceholder')}
                    className="h-8 text-xs"
                  />
                </div>

                <div className="min-h-0 flex-1">
                  <p className="mb-1 text-xs font-medium text-foreground">
                    {t('drawPage.gifActionLabel')}
                  </p>
                  <Textarea
                    value={gifActionPrompt}
                    onChange={(event) => onGifActionPromptChange(event.target.value)}
                    placeholder={t('drawPage.gifActionPlaceholder')}
                    className="min-h-[110px] resize-none overflow-y-auto text-xs [field-sizing:fixed]"
                  />
                </div>
              </div>
            )}

            {/* Compact parameter capsule grid */}
            <div className="mt-3 shrink-0 space-y-2 border-t pt-3">
              {/* Single Model selector pill */}
              <button
                type="button"
                onClick={onOpenModelDialog}
                className="flex w-full items-center justify-between gap-2 rounded-xl border bg-muted/25 px-3 py-2 text-left transition-colors hover:border-primary/40 hover:bg-muted/40"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {selectedProvider && (
                    <ProviderIcon builtinId={selectedProvider.builtinId} size={14} />
                  )}
                  <span className="truncate text-[11px] text-muted-foreground">
                    {selectedProvider?.name}
                  </span>
                  <span className="text-muted-foreground/40">/</span>
                  {selectedModel && <ModelIcon icon={selectedModel.icon} size={14} />}
                  <span className="truncate text-xs font-medium text-foreground">
                    {selectedModel?.name}
                  </span>
                </div>
                <Badge variant="outline" className="shrink-0 text-[10px] font-normal">
                  {t('drawPage.studio.switchModel')}
                </Badge>
              </button>

              {selectedProvider &&
                selectedModel &&
                (!selectedProvider.enabled || !selectedModel.enabled) && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                    <span className="min-w-0 flex-1 truncate">
                      {!selectedProvider.enabled
                        ? t('drawPage.providerDisabled')
                        : t('drawPage.modelDisabled')}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 shrink-0 px-2 text-[10px]"
                      onClick={onOpenProviderSettings}
                    >
                      {t('drawPage.openProviderSettings')}
                    </Button>
                  </div>
                )}

              <div className="grid grid-cols-2 gap-2">
                {composerMode === 'image' && (
                  <div className="rounded-xl border bg-muted/20 px-2.5 py-1.5">
                    <p className="mb-1 text-[10px] font-medium text-muted-foreground">
                      {t('drawPage.imageSize')}
                    </p>
                    <Select
                      value={drawImageSize}
                      onValueChange={(value) => onDrawImageSizeChange(value as DrawImageSizeOption)}
                      disabled={isGenerating}
                    >
                      <SelectTrigger className="h-7 border-0 bg-transparent px-0 text-xs shadow-none">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DRAW_IMAGE_SIZE_OPTIONS.map((size) => (
                          <SelectItem key={size} value={size}>
                            {t(`drawPage.imageSizeOption.${size}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                {imageQualitySupported ? (
                  <div className="rounded-xl border bg-muted/20 px-2.5 py-1.5">
                    <p className="mb-1 text-[10px] font-medium text-muted-foreground">
                      {t('drawPage.imageQuality')}
                    </p>
                    <Select
                      value={drawImageQuality}
                      onValueChange={(value) =>
                        onDrawImageQualityChange(value as ResponsesImageGenerationQuality)
                      }
                      disabled={isGenerating}
                    >
                      <SelectTrigger className="h-7 border-0 bg-transparent px-0 text-xs shadow-none">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DRAW_IMAGE_QUALITY_OPTIONS.map((quality) => (
                          <SelectItem key={quality} value={quality}>
                            {t(`drawPage.imageQualityOption.${quality}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div className="flex flex-col justify-center rounded-xl border border-dashed bg-muted/10 px-2.5 py-1.5 opacity-60">
                        <p className="text-[10px] font-medium text-muted-foreground">
                          {t('drawPage.imageQuality')}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {t('drawPage.studio.unsupportedShort')}
                        </p>
                      </div>
                    </TooltipTrigger>
                    <TooltipContent>{t('drawPage.imageQualityUnsupported')}</TooltipContent>
                  </Tooltip>
                )}
              </div>

              {streamPreviewSupported && (
                <div className="flex items-center justify-between gap-2 rounded-xl border bg-muted/20 px-2.5 py-1.5">
                  <div className="flex items-center gap-2">
                    <Switch
                      size="sm"
                      checked={streamPreviewActive}
                      disabled={isGenerating}
                      onCheckedChange={onStreamPreviewChange}
                      aria-label={t('drawPage.streamMode')}
                    />
                    <span className="text-xs font-medium text-foreground">
                      {t('drawPage.streamMode')}
                    </span>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {t('drawPage.streamModeHint', { count: DRAW_STREAM_PARTIAL_IMAGES })}
                  </span>
                </div>
              )}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              multiple={composerMode === 'image'}
              accept={ACCEPTED_IMAGE_TYPES.join(',')}
              className="hidden"
              onChange={onFileInputChange}
            />

            <div className="mt-3 flex shrink-0 items-center gap-2">
              <Button onClick={onGenerate} disabled={!canGenerate} className="flex-1 gap-2">
                {isGenerating ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Sparkles className="size-4" />
                )}
                {isGenerating
                  ? composerMode === 'gif'
                    ? t('drawPage.generatingGif')
                    : t('drawPage.generating')
                  : composerMode === 'gif'
                    ? t('drawPage.generateGif')
                    : t('drawPage.generate')}
              </Button>
              <Button
                variant="outline"
                size="icon"
                onClick={isGenerating ? onStop : onClear}
                aria-label={isGenerating ? t('drawPage.stop') : t('drawPage.clearPrompt')}
                title={isGenerating ? t('drawPage.stop') : t('drawPage.clearPrompt')}
                className={cn(isGenerating && 'border-destructive/40 text-destructive')}
              >
                {isGenerating ? <Square className="size-4" /> : <Trash2 className="size-4" />}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
