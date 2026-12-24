import { Download, Play, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { Button } from '@renderer/components/ui/button'
import { LocalizedErrorPanel } from '@renderer/components/ui/LocalizedErrorPanel'
import { cn } from '@renderer/lib/utils'
import type { DrawGraphImageOperation, DrawGraphNode } from '../../../../../shared/draw-graph'
import type { ResolvedNodeInputs } from '../../../../../shared/draw-graph-dataflow'
import type { VideoProviderCapability } from '../../../../../shared/media-runtime'

interface GraphNodeCardProps {
  node: DrawGraphNode
  nodeInputs: ResolvedNodeInputs
  isSelected: boolean
  zoom: number
  spacePressedRef: React.RefObject<boolean>
  advancedDrawEnabled: boolean
  videoGenerationEnabled: boolean
  videoCapabilities: VideoProviderCapability[]
  optionalCapabilityDisabledLabel: string
  onSelect: (nodeId: string, shiftKey: boolean) => void
  onMove: (nodeId: string, x: number, y: number) => void
  onStartPortConnection: (node: DrawGraphNode, event: React.PointerEvent) => void
  onUpdateNode: (nodeId: string, updater: (node: DrawGraphNode) => DrawGraphNode) => void
  onAttachImage: (nodeId: string, file: File) => void
  onGenerateImage: (node: DrawGraphNode) => void
  onApplyImageOp: (
    type: 'crop' | 'outpaint' | 'upscale',
    retryOperation?: DrawGraphImageOperation,
    requestedNodeId?: string
  ) => void
  onCancelImageOp: (nodeId: string, operationId: string) => void
  onOpenAngles: (nodeId: string) => void
  onGenerateVideo: (node: DrawGraphNode) => void
  onCancelVideo: (node: DrawGraphNode) => void
  onDeleteVideoOutput: (node: DrawGraphNode) => void
}

export function GraphNodeCard({
  node,
  nodeInputs,
  isSelected,
  zoom,
  spacePressedRef,
  advancedDrawEnabled,
  videoGenerationEnabled,
  videoCapabilities,
  optionalCapabilityDisabledLabel,
  onSelect,
  onMove,
  onStartPortConnection,
  onUpdateNode,
  onAttachImage,
  onGenerateImage,
  onApplyImageOp,
  onCancelImageOp,
  onOpenAngles,
  onGenerateVideo,
  onCancelVideo,
  onDeleteVideoOutput
}: GraphNodeCardProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const hasUpstream = nodeInputs.upstreamNodes.length > 0

  return (
    <div
      data-graph-node="true"
      data-graph-node-id={node.id}
      className={cn(
        'group absolute rounded-xl border bg-card p-3 shadow-sm transition-shadow',
        isSelected && 'ring-2 ring-primary shadow-md'
      )}
      style={{ left: node.x, top: node.y, width: node.width, minHeight: node.height }}
      onClick={(event) => {
        event.stopPropagation()
        onSelect(node.id, event.shiftKey)
      }}
      onPointerDown={(event) => {
        if (spacePressedRef.current || event.button === 1) return
        if (
          (event.target as HTMLElement).closest(
            'textarea,input,button,select,video,canvas,label,[data-port="true"]'
          )
        )
          return
        event.stopPropagation()
        const startX = event.clientX
        const startY = event.clientY
        const originX = node.x
        const originY = node.y
        const move = (next: PointerEvent): void =>
          onMove(
            node.id,
            originX + (next.clientX - startX) / zoom,
            originY + (next.clientY - startY) / zoom
          )
        const up = (): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
      }}
    >
      {/* Input port (left) */}
      <div
        data-port="true"
        title={t('drawPage.graph.portInput')}
        className="absolute -left-2 top-1/2 size-3.5 -translate-y-1/2 rounded-full border-2 border-primary bg-background transition-transform hover:scale-125"
      />
      {/* Output port (right) — drag to connect */}
      <div
        data-port="true"
        title={t('drawPage.graph.portOutput')}
        onPointerDown={(event) => onStartPortConnection(node, event)}
        className="absolute -right-2 top-1/2 size-3.5 -translate-y-1/2 cursor-crosshair rounded-full border-2 border-primary bg-primary/20 transition-transform hover:scale-125 hover:bg-primary"
      />

      <div className="mb-2 flex items-center justify-between gap-1">
        <div className="truncate text-xs font-semibold">{node.title}</div>
        {hasUpstream ? (
          <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[9px] font-medium text-primary">
            ← {nodeInputs.upstreamNodes.length}
          </span>
        ) : null}
      </div>

      {node.kind === 'image' ? (
        <div className="mb-2 space-y-2">
          {node.asset ? (
            <img
              className="max-h-40 w-full rounded-md bg-black/5 object-contain"
              src={`ola-draw-asset://${node.asset.id}`}
              alt={node.title}
            />
          ) : (
            <label className="flex h-24 cursor-pointer items-center justify-center rounded-md border border-dashed text-xs text-muted-foreground">
              {t('drawPage.graph.selectAsset', { defaultValue: 'Select image asset' })}
              <input
                className="hidden"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) onAttachImage(node.id, file)
                  event.target.value = ''
                }}
              />
            </label>
          )}
          {node.asset?.maskAssetId ? (
            <div className="text-[10px] text-muted-foreground">
              {t('drawPage.graph.maskAttached', {
                defaultValue: 'Editable mask attached'
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <textarea
        className="h-16 w-full resize-none rounded-md bg-muted/40 p-2 text-xs outline-none"
        value={node.content}
        disabled={
          (node.kind === 'video' && !videoGenerationEnabled) ||
          (node.kind === 'image' && !advancedDrawEnabled && !!node.imageOperations?.length)
        }
        placeholder={t(`drawPage.graph.placeholder.${node.kind}`)}
        onChange={(event) =>
          onUpdateNode(node.id, (item) => ({ ...item, content: event.target.value }))
        }
      />

      {node.kind === 'image' ? (
        <div className="mt-2 flex items-center gap-1">
          <Button
            size="sm"
            variant="outline"
            className="h-7 flex-1 gap-1 text-[11px]"
            disabled={
              ['queued', 'running'].includes(node.status ?? '') ||
              !(nodeInputs.combinedPrompt || node.content.trim())
            }
            onClick={() => onGenerateImage(node)}
          >
            <Sparkles className="size-3" />
            {t('drawPage.graph.generate', { defaultValue: 'Generate' })}
          </Button>
        </div>
      ) : null}

      {advancedDrawEnabled && ['image', 'video'].includes(node.kind) ? (
        <select
          className="mt-2 h-7 w-full rounded border bg-background px-1 text-[10px]"
          value={node.trigger?.enabled ? node.trigger.action : 'off'}
          onChange={(event) => {
            const action = event.target.value
            onUpdateNode(node.id, (item) => ({
              ...item,
              trigger:
                action === 'off'
                  ? undefined
                  : {
                      enabled: true,
                      action: action as NonNullable<DrawGraphNode['trigger']>['action']
                    }
            }))
          }}
        >
          <option value="off">{t('drawPage.graph.triggerOff')}</option>
          {node.kind === 'image' ? (
            <>
              <option value="generate_image">{t('drawPage.graph.triggerGenerateImage')}</option>
              <option value="outpaint">{t('drawPage.graph.triggerOutpaint')}</option>
              <option value="upscale">{t('drawPage.graph.triggerUpscale')}</option>
            </>
          ) : (
            <option value="generate_video">{t('drawPage.graph.triggerVideo')}</option>
          )}
        </select>
      ) : null}

      {node.kind === 'image' && node.imageOperations?.length ? (
        advancedDrawEnabled ? (
          <div className="mt-2 space-y-1 text-[10px] text-muted-foreground">
            {node.imageOperations.map((operation) => (
              <div key={operation.id} className="flex items-center justify-between gap-2">
                <span>
                  {operation.type}:{operation.state ?? 'idle'}
                </span>
                {operation.state === 'failed' &&
                ['crop', 'outpaint', 'upscale'].includes(operation.type) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      onApplyImageOp(operation.type as 'crop' | 'outpaint' | 'upscale', operation)
                    }
                  >
                    {t('drawPage.graph.retry', { defaultValue: 'Retry' })}
                  </Button>
                ) : null}
                {['angle', 'outpaint'].includes(operation.type) &&
                ['queued', 'running'].includes(operation.state ?? '') ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onCancelImageOp(node.id, operation.id)}
                  >
                    {t('drawPage.graph.cancel', { defaultValue: 'Cancel' })}
                  </Button>
                ) : null}
                {operation.type === 'angle' && operation.state === 'failed' ? (
                  <Button size="sm" variant="ghost" onClick={() => onOpenAngles(node.id)}>
                    {t('drawPage.graph.retry', { defaultValue: 'Retry' })}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-2 text-[10px] text-muted-foreground">
            {optionalCapabilityDisabledLabel}
          </div>
        )
      ) : null}

      {node.kind === 'image' && node.error ? (
        <LocalizedErrorPanel rawError={node.error} context="image" className="mt-2" />
      ) : null}

      {node.kind === 'video' ? (
        <div className="mt-2 space-y-1 text-[10px] text-muted-foreground">
          {videoGenerationEnabled && videoCapabilities.length > 0 ? (
            <>
              <select
                className="h-7 w-full rounded border bg-background px-1"
                value={`${node.video?.providerId ?? videoCapabilities[0].providerId}:${node.video?.model ?? videoCapabilities[0].models[0]}`}
                onChange={(event) => {
                  const [providerId, model] = event.target.value.split(':')
                  onUpdateNode(node.id, (item) => ({
                    ...item,
                    video: { ...item.video, providerId, model }
                  }))
                }}
              >
                {videoCapabilities.flatMap((capability) =>
                  capability.models.map((model) => (
                    <option
                      key={`${capability.providerId}:${model}`}
                      value={`${capability.providerId}:${model}`}
                    >
                      {capability.providerName} · {model}
                    </option>
                  ))
                )}
              </select>
              <div className="grid grid-cols-3 gap-1">
                <select
                  className="h-6 rounded border bg-background px-1 text-[10px]"
                  value={node.video?.aspectRatio ?? '16:9'}
                  onChange={(event) =>
                    onUpdateNode(node.id, (item) => ({
                      ...item,
                      video: { ...item.video, aspectRatio: event.target.value }
                    }))
                  }
                >
                  {['16:9', '9:16', '1:1', 'adaptive'].map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
                <select
                  className="h-6 rounded border bg-background px-1 text-[10px]"
                  value={node.video?.durationSeconds ?? 5}
                  onChange={(event) =>
                    onUpdateNode(node.id, (item) => ({
                      ...item,
                      video: { ...item.video, durationSeconds: Number(event.target.value) }
                    }))
                  }
                >
                  {[5, 10].map((sec) => (
                    <option key={sec} value={sec}>
                      {sec}s
                    </option>
                  ))}
                </select>
                <select
                  className="h-6 rounded border bg-background px-1 text-[10px]"
                  value={node.video?.resolution ?? '720p'}
                  onChange={(event) =>
                    onUpdateNode(node.id, (item) => ({
                      ...item,
                      video: { ...item.video, resolution: event.target.value }
                    }))
                  }
                >
                  {['720p', '1080p'].map((res) => (
                    <option key={res} value={res}>
                      {res}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  !(nodeInputs.combinedPrompt || node.content.trim()) ||
                  ['queued', 'running'].includes(node.status ?? '')
                }
                onClick={() => onGenerateVideo(node)}
              >
                <Play className="size-3" />
                {t('drawPage.graph.generate', { defaultValue: 'Generate' })}
              </Button>
              {node.video?.taskId && ['queued', 'running'].includes(node.status ?? '') ? (
                <Button size="sm" variant="ghost" onClick={() => onCancelVideo(node)}>
                  {t('drawPage.graph.cancel', { defaultValue: 'Cancel' })}
                </Button>
              ) : null}
            </>
          ) : (
            <div>
              {videoGenerationEnabled
                ? t('drawPage.graph.videoProviderDisabled')
                : optionalCapabilityDisabledLabel}
            </div>
          )}
          {node.video?.outputUrl ? (
            <div className="space-y-1.5">
              <video
                className="w-full rounded border bg-black object-contain"
                controls
                preload="metadata"
                src={node.video.outputUrl}
              />
              {node.video.taskId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 gap-1 px-2 text-[10px]"
                  onClick={() => {
                    const taskId = node.video?.taskId
                    if (!taskId) return
                    void (
                      ipcClient.invoke('media:task-download', { id: taskId }) as Promise<{
                        success?: boolean
                        canceled?: boolean
                        error?: string
                      }>
                    )
                      .then((res) => {
                        if (res?.canceled) return
                        if (res?.error || !res?.success) {
                          throw new Error(res?.error || 'Video download failed')
                        }
                        toast.success(t('drawPage.downloadSuccess'))
                      })
                      .catch((error) => {
                        toast.error(t('drawPage.downloadFailed'), {
                          description: error instanceof Error ? error.message : String(error)
                        })
                      })
                  }}
                >
                  <Download className="size-3" />
                  {t('drawPage.studio.download', { defaultValue: '下载' })}
                </Button>
              ) : null}
            </div>
          ) : null}
          {node.error ? <LocalizedErrorPanel rawError={node.error} context="video" /> : null}
          <div>
            {node.status ?? 'idle'} · {t('drawPage.graph.estimatedCost')}: —
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={!node.video?.taskId || ['queued', 'running'].includes(node.status ?? '')}
            onClick={() => onDeleteVideoOutput(node)}
          >
            {t('drawPage.graph.deleteOutput')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
