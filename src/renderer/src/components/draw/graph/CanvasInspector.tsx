import {
  Camera,
  Crop,
  Expand,
  Link2Off,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Badge } from '@renderer/components/ui/badge'
import type {
  DrawGraphConfigData,
  DrawGraphEdge,
  DrawGraphNode
} from '../../../../../shared/draw-graph'
import type { ResolvedNodeInputs } from '../../../../../shared/draw-graph-dataflow'
import type { VideoProviderCapability } from '../../../../../shared/media-runtime'

export type CropAspectPreset = 'free' | '1:1' | '16:9' | '9:16' | '4:3'

export interface CanvasInspectorProps {
  selectedNode: DrawGraphNode | null
  selectedEdge: DrawGraphEdge | null
  edgeSourceNode: DrawGraphNode | null
  edgeTargetNode: DrawGraphNode | null
  resolvedInputs: ResolvedNodeInputs | null
  advancedDrawEnabled: boolean
  videoGenerationEnabled: boolean
  videoCapabilities: VideoProviderCapability[]
  cropPreset: CropAspectPreset
  onCropPresetChange: (preset: CropAspectPreset) => void
  outpaintMarginPct: number
  onOutpaintMarginPctChange: (pct: number) => void
  nodeBusy: boolean
  onUpdateNode: (nodeId: string, updater: (node: DrawGraphNode) => DrawGraphNode) => void
  onDeleteNode: (nodeId: string) => void
  onDeleteEdge: (edgeId: string) => void
  onGenerateImage: (node: DrawGraphNode) => void
  onApplyImageOp: (type: 'crop' | 'outpaint' | 'upscale', nodeId: string) => void
  onBeginMask: () => void
  onOpenAngles: (nodeId: string) => void
  onGenerateVideo: (node: DrawGraphNode) => void
  onOpenPromptLibrary: () => void
  onClose: () => void
}

export function CanvasInspector({
  selectedNode,
  selectedEdge,
  edgeSourceNode,
  edgeTargetNode,
  resolvedInputs,
  advancedDrawEnabled,
  videoGenerationEnabled,
  videoCapabilities,
  cropPreset,
  onCropPresetChange,
  outpaintMarginPct,
  onOutpaintMarginPctChange,
  nodeBusy,
  onUpdateNode,
  onDeleteNode,
  onDeleteEdge,
  onGenerateImage,
  onApplyImageOp,
  onBeginMask,
  onOpenAngles,
  onGenerateVideo,
  onOpenPromptLibrary,
  onClose
}: CanvasInspectorProps): React.JSX.Element | null {
  const { t } = useTranslation('layout')

  if (!selectedNode && !selectedEdge) return null

  return (
    <aside className="flex w-72 shrink-0 flex-col border-l bg-background/95 backdrop-blur-xs">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <SlidersHorizontal className="size-3.5 text-muted-foreground" />
          <span>{t('drawPage.graph.inspector.title')}</span>
        </div>
        <Button type="button" size="icon" variant="ghost" className="size-6" onClick={onClose}>
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3 text-xs">
        {selectedEdge ? (
          <div className="space-y-3">
            <div className="rounded-lg border bg-muted/30 p-2.5">
              <div className="text-[11px] text-muted-foreground">
                {t('drawPage.graph.inspector.connection')}
              </div>
              <div className="mt-1 font-medium">
                {edgeSourceNode?.title ?? selectedEdge.source} →{' '}
                {edgeTargetNode?.title ?? selectedEdge.target}
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              className="w-full gap-1.5"
              onClick={() => onDeleteEdge(selectedEdge.id)}
            >
              <Link2Off className="size-3.5" />
              {t('drawPage.graph.inspector.deleteEdge')}
            </Button>
          </div>
        ) : null}

        {selectedNode ? (
          <>
            {/* Node title & delete */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t('drawPage.graph.inspector.nodeTitle')}
              </label>
              <input
                type="text"
                className="h-8 w-full rounded-md border bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring"
                value={selectedNode.title}
                onChange={(event) =>
                  onUpdateNode(selectedNode.id, (node) => ({
                    ...node,
                    title: event.target.value
                  }))
                }
              />
            </div>

            {/* Upstream dataflow summary */}
            {resolvedInputs && resolvedInputs.upstreamNodes.length > 0 ? (
              <div className="space-y-2 rounded-lg border bg-muted/25 p-2.5">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t('drawPage.graph.inspector.upstreamInputs')}
                </div>
                <div className="flex flex-wrap gap-1">
                  {resolvedInputs.upstreamPrompts.length > 0 ? (
                    <Badge variant="secondary" className="text-[10px] font-normal">
                      {t('drawPage.graph.inspector.promptCount', {
                        count: resolvedInputs.upstreamPrompts.length
                      })}
                    </Badge>
                  ) : null}
                  {resolvedInputs.referenceImages.length > 0 ? (
                    <Badge variant="secondary" className="text-[10px] font-normal">
                      {t('drawPage.graph.inspector.imageCount', {
                        count: resolvedInputs.referenceImages.length
                      })}
                    </Badge>
                  ) : null}
                  {Object.keys(resolvedInputs.configOverrides).length > 0 ? (
                    <Badge variant="secondary" className="text-[10px] font-normal">
                      {t('drawPage.graph.inspector.configConnected')}
                    </Badge>
                  ) : null}
                </div>
                {resolvedInputs.referenceImages.length > 0 ? (
                  <div className="grid grid-cols-3 gap-1.5 pt-1">
                    {resolvedInputs.referenceImages.slice(0, 3).map((item, idx) => (
                      <div key={item.nodeId} className="space-y-0.5">
                        <img
                          src={`ola-draw-asset://${item.asset.id}`}
                          alt={item.title}
                          className="h-12 w-full rounded border object-cover"
                        />
                        {selectedNode.kind === 'video' ? (
                          <div className="truncate text-center text-[9px] text-muted-foreground">
                            {idx === 0
                              ? t('drawPage.video.firstFrame')
                              : idx === 1
                                ? t('drawPage.video.lastFrame')
                                : item.title}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Image node actions & adjustable parameters */}
            {selectedNode.kind === 'image' ? (
              <div className="space-y-3">
                <Button
                  type="button"
                  size="sm"
                  className="w-full gap-1.5"
                  disabled={
                    nodeBusy ||
                    ['queued', 'running'].includes(selectedNode.status ?? '') ||
                    !(resolvedInputs?.combinedPrompt || selectedNode.content.trim())
                  }
                  onClick={() => onGenerateImage(selectedNode)}
                >
                  <Sparkles className="size-3.5" />
                  {t('drawPage.graph.inspector.generateImage')}
                </Button>

                {advancedDrawEnabled && selectedNode.asset ? (
                  <div className="space-y-2.5 rounded-lg border p-2.5">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      {t('drawPage.graph.inspector.imageOps')}
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-muted-foreground">
                          {t('drawPage.graph.inspector.cropRatio')}
                        </span>
                        <select
                          className="h-6 rounded border bg-background px-1.5 text-[11px]"
                          value={cropPreset}
                          onChange={(event) =>
                            onCropPresetChange(event.target.value as CropAspectPreset)
                          }
                        >
                          <option value="free">{t('drawPage.graph.inspector.cropFree')}</option>
                          <option value="1:1">1:1</option>
                          <option value="16:9">16:9</option>
                          <option value="9:16">9:16</option>
                          <option value="4:3">4:3</option>
                        </select>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 w-full gap-1.5 text-xs"
                        disabled={nodeBusy}
                        onClick={() => onApplyImageOp('crop', selectedNode.id)}
                      >
                        <Crop className="size-3.5" />
                        {t('drawPage.graph.crop')}
                      </Button>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-muted-foreground">
                          {t('drawPage.graph.inspector.outpaintMargin')}
                        </span>
                        <select
                          className="h-6 rounded border bg-background px-1.5 text-[11px]"
                          value={outpaintMarginPct}
                          onChange={(event) =>
                            onOutpaintMarginPctChange(Number(event.target.value))
                          }
                        >
                          {[10, 20, 30, 50].map((pct) => (
                            <option key={pct} value={pct}>
                              +{pct}%
                            </option>
                          ))}
                        </select>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 w-full gap-1.5 text-xs"
                        disabled={nodeBusy}
                        onClick={() => onApplyImageOp('outpaint', selectedNode.id)}
                      >
                        <Expand className="size-3.5" />
                        {t('drawPage.graph.expand')}
                      </Button>
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-1.5 text-[11px]"
                        disabled={nodeBusy}
                        onClick={onBeginMask}
                      >
                        {t('drawPage.graph.mask')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-1.5 text-[11px]"
                        disabled={nodeBusy}
                        onClick={() => onApplyImageOp('upscale', selectedNode.id)}
                      >
                        {t('drawPage.graph.upscale')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 px-1.5 text-[11px]"
                        disabled={nodeBusy}
                        onClick={() => onOpenAngles(selectedNode.id)}
                      >
                        <Camera className="size-3" />
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Video node controls */}
            {selectedNode.kind === 'video' &&
            videoGenerationEnabled &&
            videoCapabilities.length > 0 ? (
              <div className="space-y-2.5 rounded-lg border p-2.5">
                <Button
                  type="button"
                  size="sm"
                  className="w-full gap-1.5"
                  disabled={
                    ['queued', 'running'].includes(selectedNode.status ?? '') ||
                    !(resolvedInputs?.combinedPrompt || selectedNode.content.trim())
                  }
                  onClick={() => onGenerateVideo(selectedNode)}
                >
                  <Play className="size-3.5" />
                  {t('drawPage.video.generate')}
                </Button>
              </div>
            ) : null}

            {/* Config node structured preset editor */}
            {selectedNode.kind === 'config' ? (
              <div className="space-y-2.5 rounded-lg border p-2.5">
                <div className="text-[11px] font-medium text-muted-foreground">
                  {t('drawPage.graph.inspector.configPresets')}
                </div>
                {(
                  [
                    {
                      key: 'size',
                      label: t('drawPage.imageSize'),
                      options: ['', 'auto', '1024x1024', '1536x1024', '1024x1536']
                    },
                    {
                      key: 'quality',
                      label: t('drawPage.imageQuality'),
                      options: ['', 'auto', 'low', 'medium', 'high']
                    },
                    {
                      key: 'aspectRatio',
                      label: t('drawPage.video.aspectRatio'),
                      options: ['', '16:9', '9:16', '1:1', 'adaptive']
                    },
                    {
                      key: 'resolution',
                      label: t('drawPage.video.resolution'),
                      options: ['', '720p', '1080p']
                    }
                  ] as Array<{
                    key: keyof DrawGraphConfigData
                    label: string
                    options: string[]
                  }>
                ).map((field) => (
                  <div key={field.key} className="space-y-1">
                    <label className="text-[11px] text-muted-foreground">{field.label}</label>
                    <select
                      className="h-7 w-full rounded border bg-background px-2 text-xs"
                      value={String(selectedNode.config?.[field.key] ?? '')}
                      onChange={(event) => {
                        const value = event.target.value || undefined
                        onUpdateNode(selectedNode.id, (node) => ({
                          ...node,
                          config: {
                            ...node.config,
                            [field.key]: value
                          }
                        }))
                      }}
                    >
                      {field.options.map((opt) => (
                        <option key={opt || 'unset'} value={opt}>
                          {opt || t('drawPage.graph.inspector.unset')}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}

                <div className="space-y-1">
                  <label className="text-[11px] text-muted-foreground">
                    {t('drawPage.video.duration')}
                  </label>
                  <select
                    className="h-7 w-full rounded border bg-background px-2 text-xs"
                    value={selectedNode.config?.durationSeconds ?? ''}
                    onChange={(event) => {
                      const val = event.target.value ? Number(event.target.value) : undefined
                      onUpdateNode(selectedNode.id, (node) => ({
                        ...node,
                        config: {
                          ...node.config,
                          durationSeconds: val
                        }
                      }))
                    }}
                  >
                    <option value="">{t('drawPage.graph.inspector.unset')}</option>
                    <option value="5">5s</option>
                    <option value="10">10s</option>
                  </select>
                </div>
              </div>
            ) : null}

            {/* Text node helper */}
            {selectedNode.kind === 'text' && advancedDrawEnabled ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="w-full gap-1.5"
                onClick={onOpenPromptLibrary}
              >
                <Sparkles className="size-3.5" />
                {t('drawPage.graph.promptLibrary')}
              </Button>
            ) : null}

            {/* Delete node */}
            <div className="border-t pt-3">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="w-full gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => onDeleteNode(selectedNode.id)}
              >
                <Trash2 className="size-3.5" />
                {t('drawPage.graph.inspector.deleteNode')}
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </aside>
  )
}
