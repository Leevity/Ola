import { useMemo, useRef } from 'react'
import { Film, ImagePlus, Loader2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Textarea } from '@renderer/components/ui/textarea'
import type { VideoProviderCapability } from '../../../../../shared/media-runtime'
import { CapabilityGateBanner } from './CapabilityGateBanner'

export interface VideoComposerFieldsProps {
  videoGenerationEnabled: boolean
  capabilities: VideoProviderCapability[]
  prompt: string
  onPromptChange: (value: string) => void
  selectedModelKey: string
  onSelectedModelKeyChange: (value: string) => void
  aspectRatio: string
  onAspectRatioChange: (value: string) => void
  durationSeconds: number
  onDurationSecondsChange: (value: number) => void
  resolution: string
  onResolutionChange: (value: string) => void
  firstFrameUrl: string | null
  onFirstFrameChange: (url: string | null) => void
  lastFrameUrl: string | null
  onLastFrameChange: (url: string | null) => void
  submitting: boolean
  onGenerate: () => void
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read image file'))
    reader.readAsDataURL(file)
  })
}

export function VideoComposerFields({
  videoGenerationEnabled,
  capabilities,
  prompt,
  onPromptChange,
  selectedModelKey,
  onSelectedModelKeyChange,
  aspectRatio,
  onAspectRatioChange,
  durationSeconds,
  onDurationSecondsChange,
  resolution,
  onResolutionChange,
  firstFrameUrl,
  onFirstFrameChange,
  lastFrameUrl,
  onLastFrameChange,
  submitting,
  onGenerate
}: VideoComposerFieldsProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const firstFrameInputRef = useRef<HTMLInputElement>(null)
  const lastFrameInputRef = useRef<HTMLInputElement>(null)

  const modelOptions = useMemo(
    () =>
      capabilities.flatMap((cap) =>
        cap.models.map((model) => ({
          key: `${cap.providerId}::${model}`,
          label: `${cap.providerName} · ${model}`,
          capability: cap,
          model
        }))
      ),
    [capabilities]
  )

  const activeOption = useMemo(
    () => modelOptions.find((item) => item.key === selectedModelKey) ?? modelOptions[0] ?? null,
    [modelOptions, selectedModelKey]
  )

  if (!videoGenerationEnabled) {
    return (
      <div className="space-y-3">
        <CapabilityGateBanner kind="video" />
      </div>
    )
  }

  if (modelOptions.length === 0 || !activeOption) {
    return (
      <div className="space-y-3">
        <CapabilityGateBanner kind="videoModel" />
      </div>
    )
  }

  const aspectRatios = activeOption.capability.aspectRatios.length
    ? activeOption.capability.aspectRatios
    : ['16:9', '9:16', '1:1', 'adaptive']
  const durations = activeOption.capability.durationsSeconds.length
    ? activeOption.capability.durationsSeconds
    : [5, 10]
  const resolutions = activeOption.capability.resolutions.length
    ? activeOption.capability.resolutions
    : ['720p', '1080p']

  const handleFramePick = async (
    file: File | undefined,
    onChange: (url: string | null) => void
  ): Promise<void> => {
    if (!file) return
    try {
      const dataUrl = await readFileAsDataUrl(file)
      if (dataUrl) onChange(dataUrl)
    } catch {
      // Ignore unreadable file
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-muted-foreground">
          {t('drawPage.video.promptLabel')}
        </label>
        <Textarea
          value={prompt}
          onChange={(event) => onPromptChange(event.target.value)}
          placeholder={t('drawPage.video.promptPlaceholder')}
          className="min-h-[120px] resize-none text-sm leading-relaxed"
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && prompt.trim()) {
              event.preventDefault()
              onGenerate()
            }
          }}
        />
      </div>

      {/* First / Last frame pickers */}
      {activeOption.capability.supportsFirstFrame || activeOption.capability.supportsLastFrame ? (
        <div className="grid grid-cols-2 gap-2">
          {activeOption.capability.supportsFirstFrame ? (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('drawPage.video.firstFrame')}
              </div>
              {firstFrameUrl ? (
                <div className="group relative h-20 overflow-hidden rounded-lg border bg-muted/30">
                  <img
                    src={firstFrameUrl}
                    alt={t('drawPage.video.firstFrame')}
                    className="size-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => onFirstFrameChange(null)}
                    className="absolute right-1 top-1 rounded-full bg-background/90 p-1 text-foreground shadow-sm opacity-90 hover:opacity-100"
                    aria-label={t('drawPage.removeImage')}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => firstFrameInputRef.current?.click()}
                  className="flex h-20 w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-muted/20 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40"
                >
                  <ImagePlus className="size-4" />
                  <span>{t('drawPage.video.uploadFrame')}</span>
                </button>
              )}
              <input
                ref={firstFrameInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => {
                  void handleFramePick(event.target.files?.[0], onFirstFrameChange)
                  event.target.value = ''
                }}
              />
            </div>
          ) : null}

          {activeOption.capability.supportsLastFrame ? (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-muted-foreground">
                {t('drawPage.video.lastFrame')}
              </div>
              {lastFrameUrl ? (
                <div className="group relative h-20 overflow-hidden rounded-lg border bg-muted/30">
                  <img
                    src={lastFrameUrl}
                    alt={t('drawPage.video.lastFrame')}
                    className="size-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => onLastFrameChange(null)}
                    className="absolute right-1 top-1 rounded-full bg-background/90 p-1 text-foreground shadow-sm opacity-90 hover:opacity-100"
                    aria-label={t('drawPage.removeImage')}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => lastFrameInputRef.current?.click()}
                  className="flex h-20 w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/80 bg-muted/20 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40"
                >
                  <ImagePlus className="size-4" />
                  <span>{t('drawPage.video.uploadFrame')}</span>
                </button>
              )}
              <input
                ref={lastFrameInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(event) => {
                  void handleFramePick(event.target.files?.[0], onLastFrameChange)
                  event.target.value = ''
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Model selector */}
      <div className="space-y-1">
        <label className="text-[11px] font-medium text-muted-foreground">
          {t('drawPage.video.modelLabel')}
        </label>
        <select
          className="h-9 w-full rounded-lg border bg-background px-2.5 text-xs outline-none focus:ring-2 focus:ring-ring"
          value={activeOption.key}
          onChange={(event) => onSelectedModelKeyChange(event.target.value)}
        >
          {modelOptions.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      </div>

      {/* Compact 3-column parameters */}
      <div className="grid grid-cols-3 gap-2">
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-muted-foreground">
            {t('drawPage.video.aspectRatio')}
          </label>
          <select
            className="h-8 w-full rounded-md border bg-background px-2 text-xs outline-none"
            value={aspectRatios.includes(aspectRatio) ? aspectRatio : aspectRatios[0]}
            onChange={(event) => onAspectRatioChange(event.target.value)}
          >
            {aspectRatios.map((ratio) => (
              <option key={ratio} value={ratio}>
                {ratio}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[11px] font-medium text-muted-foreground">
            {t('drawPage.video.duration')}
          </label>
          <select
            className="h-8 w-full rounded-md border bg-background px-2 text-xs outline-none"
            value={durations.includes(durationSeconds) ? durationSeconds : durations[0]}
            onChange={(event) => onDurationSecondsChange(Number(event.target.value))}
          >
            {durations.map((sec) => (
              <option key={sec} value={sec}>
                {sec}s
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label className="text-[11px] font-medium text-muted-foreground">
            {t('drawPage.video.resolution')}
          </label>
          <select
            className="h-8 w-full rounded-md border bg-background px-2 text-xs outline-none"
            value={resolutions.includes(resolution) ? resolution : resolutions[0]}
            onChange={(event) => onResolutionChange(event.target.value)}
          >
            {resolutions.map((res) => (
              <option key={res} value={res}>
                {res}
              </option>
            ))}
          </select>
        </div>
      </div>

      <Button
        type="button"
        className="w-full gap-1.5"
        disabled={submitting || !prompt.trim()}
        onClick={onGenerate}
      >
        {submitting ? <Loader2 className="size-4 animate-spin" /> : <Film className="size-4" />}
        {submitting ? t('drawPage.video.submitting') : t('drawPage.video.generate')}
      </Button>
    </div>
  )
}
