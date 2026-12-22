import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import {
  Crop,
  Camera,
  Expand,
  FolderPlus,
  Image,
  Link2,
  Map as MapIcon,
  Maximize2,
  Minus,
  Plus,
  Redo2,
  Settings2,
  Trash2,
  Type,
  Video,
  Sparkles,
  Undo2
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { cn } from '@renderer/lib/utils'
import { ensureProviderAuthReady } from '@renderer/lib/auth/provider-auth'
import { generateTsOpenAIImages } from '@renderer/lib/api/openai-images-provider'
import {
  buildMask,
  cropRaster,
  expandRaster,
  normalizeImageFile,
  rasterSourceToDataUrl,
  upscaleRaster,
  type MaskStroke,
  type RasterAsset
} from '@renderer/lib/draw-image-operations'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  resolveActiveImageTarget,
  resolveDrawProviderConfig
} from '@renderer/lib/draw-model-resolver'
import { useDrawGraphStore } from '@renderer/stores/draw-graph-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { getSessionInputDraftKey, useInputDraftStore } from '@renderer/stores/input-draft-store'
import { useUIStore } from '@renderer/stores/ui-store'
import type { ResponsesImageGenerationQuality } from '@renderer/lib/api/types'
import {
  createEmptyDrawGraphProject,
  wouldCreateDrawGraphCycle,
  type DrawGraphNode,
  type DrawGraphAssetRef,
  type DrawGraphImageOperation,
  type DrawGraphProject
} from '../../../../shared/draw-graph'
import { resolveNodeInputs } from '../../../../shared/draw-graph-dataflow'
import { resolveReadyDrawGraphTriggers } from '../../../../shared/draw-graph-triggers'
import { AssetLibraryDialog, type AssetLibraryItem } from './graph/AssetLibraryDialog'
import { MaskEditorDialog } from './graph/MaskEditorDialog'
import { PromptLibraryDialog } from './graph/PromptLibraryDialog'
import { AngleGenerationDialog } from './graph/AngleGenerationDialog'
import { CanvasInspector, type CropAspectPreset } from './graph/CanvasInspector'
import { GraphEdgesLayer } from './graph/GraphEdgesLayer'
import { GraphNodeCard } from './graph/GraphNodeCard'
import { useGraphVideo } from './graph/use-graph-video'
import {
  clampZoom,
  computeCanvasBounds,
  computeCropRect,
  computeFitViewTransform,
  type CanvasViewport
} from './graph/canvas-geometry'
import { CapabilityGateBanner } from './draw-page/CapabilityGateBanner'
import {
  withImageQualityConfig,
  withImageSizeConfig,
  type DrawImageSizeOption
} from './draw-page/draw-page-helpers'

type Snapshot = Pick<DrawGraphProject, 'nodes' | 'edges'>

function toAssetRef(asset: AssetLibraryItem): DrawGraphAssetRef {
  return {
    id: asset.id,
    mediaType: asset.mediaType,
    width: asset.width,
    height: asset.height,
    ...(asset.maskAssetId ? { maskAssetId: asset.maskAssetId } : {})
  }
}

export function DrawGraphCanvas(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const project = useDrawGraphStore((state) => state.project)
  const setProject = useDrawGraphStore((state) => state.setProject)
  const loadProject = useDrawGraphStore((state) => state.loadProject)
  const [selected, setSelected] = useState<string[]>([])
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  const [viewport, setViewport] = useState<CanvasViewport>({ x: 40, y: 40, zoom: 1 })
  const [draftEdge, setDraftEdge] = useState<{
    sourceId: string
    x: number
    y: number
  } | null>(null)
  const [cropPreset, setCropPreset] = useState<CropAspectPreset>('free')
  const [outpaintMarginPct, setOutpaintMarginPct] = useState(20)
  const [history, setHistory] = useState<Snapshot[]>([])
  const [future, setFuture] = useState<Snapshot[]>([])
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [maskNodeId, setMaskNodeId] = useState<string | null>(null)
  const [maskStrokes, setMaskStrokes] = useState<MaskStroke[]>([])
  const [maskBrushSize, setMaskBrushSize] = useState(48)
  const [assetLibraryOpen, setAssetLibraryOpen] = useState(false)
  const [assetLibrary, setAssetLibrary] = useState<AssetLibraryItem[]>([])
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false)
  const [angleNodeId, setAngleNodeId] = useState<string | null>(null)
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const spacePressedRef = useRef(false)
  const imageOperationControllers = useRef(new Map<string, AbortController>())
  const activeTriggerRuns = useRef(new Set<string>())
  const triggerRunner = useRef<
    | ((
        action: NonNullable<DrawGraphNode['trigger']>['action'],
        node: DrawGraphNode
      ) => Promise<void>)
    | null
  >(null)
  const advancedDrawEnabled = useSettingsStore((state) => state.advancedDrawEnabled)
  const videoGenerationEnabled = useSettingsStore((state) => state.videoGenerationEnabled)
  const loaded = useRef(false)

  useEffect(
    () => () => {
      for (const controller of imageOperationControllers.current.values()) controller.abort()
      imageOperationControllers.current.clear()
    },
    []
  )

  useEffect(() => {
    void ipcClient
      .invoke('draw-graph:list')
      .then((value) => setProjects(value as Array<{ id: string; name: string }>))
    void loadProject('default').then(() => {
      loaded.current = true
    })
  }, [loadProject])

  const openProject = (id: string): void => {
    loaded.current = false
    void loadProject(id).then(() => {
      setHistory([])
      setFuture([])
      setSelected([])
      setSelectedEdgeId(null)
      loaded.current = true
    })
  }

  const createProject = (): void => {
    const id = `canvas-${Date.now()}`
    const next = {
      ...createEmptyDrawGraphProject(id),
      name: `${t('drawPage.graph.project')} ${projects.length + 1}`
    }
    setProject(next)
    setProjects((items) => [...items, { id, name: next.name }])
    setSelected([])
    setSelectedEdgeId(null)
    loaded.current = true
  }

  const openCanvasAssistant = async (): Promise<void> => {
    const chat = useChatStore.getState()
    const sessionId = chat.createSession('execute', chat.activeProjectId)
    chat.updateSessionTitle(sessionId, t('drawPage.graph.assistantTitle'))
    await useInputDraftStore.getState().setDraft(getSessionInputDraftKey(sessionId), {
      text: t('drawPage.graph.assistantDraft', { projectId: project.id }),
      images: [],
      skill: null,
      selectedFiles: []
    })
    useUIStore.getState().navigateToSession(sessionId)
  }

  useEffect(() => {
    if (!loaded.current) return
    const timer = window.setTimeout(() => void ipcClient.invoke('draw-graph:save', project), 350)
    return () => window.clearTimeout(timer)
  }, [project])

  const commit = useCallback(
    (change: (current: DrawGraphProject) => DrawGraphProject): void => {
      setProject((current) => {
        setHistory((items) => [...items.slice(-49), { nodes: current.nodes, edges: current.edges }])
        setFuture([])
        return change(current)
      })
    },
    [setProject]
  )

  const { videoCapabilities, generateVideo, cancelVideo, deleteVideoOutput } = useGraphVideo({
    project,
    videoGenerationEnabled,
    setProject,
    commit
  })

  const addNode = (kind: DrawGraphNode['kind']): void => {
    const rect = canvasRef.current?.getBoundingClientRect()
    const worldCenterX = rect
      ? (rect.width / 2 - viewport.x) / viewport.zoom - 120
      : 80 + project.nodes.length * 24
    const worldCenterY = rect
      ? (rect.height / 2 - viewport.y) / viewport.zoom - 80
      : 80 + project.nodes.length * 20
    const offset = (project.nodes.length % 6) * 28
    const node: DrawGraphNode = {
      id: nanoid(),
      kind,
      x: Math.round(worldCenterX + offset),
      y: Math.round(worldCenterY + offset),
      width: kind === 'video' ? 260 : 240,
      height: kind === 'image' ? 180 : 140,
      title: t(`drawPage.graph.node.${kind}`),
      content: ''
    }
    commit((current) => ({ ...current, nodes: [...current.nodes, node] }))
    setSelected([node.id])
    setSelectedEdgeId(null)
  }

  const deleteNodes = useCallback(
    (nodeIds: string[]): void => {
      if (nodeIds.length === 0) return
      const idSet = new Set(nodeIds)
      commit((current) => ({
        ...current,
        nodes: current.nodes.filter((node) => !idSet.has(node.id)),
        edges: current.edges.filter((edge) => !idSet.has(edge.source) && !idSet.has(edge.target))
      }))
      setSelected((items) => items.filter((id) => !idSet.has(id)))
    },
    [commit]
  )

  const deleteEdge = useCallback(
    (edgeId: string): void => {
      commit((current) => ({
        ...current,
        edges: current.edges.filter((edge) => edge.id !== edgeId)
      }))
      setSelectedEdgeId((current) => (current === edgeId ? null : current))
    },
    [commit]
  )

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.code === 'Space') {
        const target = event.target as HTMLElement | null
        if (!target?.closest('input,textarea,select,[contenteditable="true"]')) {
          spacePressedRef.current = true
        }
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        const target = event.target as HTMLElement | null
        if (target?.closest('input,textarea,select,[contenteditable="true"]')) return
        if (selectedEdgeId) {
          event.preventDefault()
          deleteEdge(selectedEdgeId)
        } else if (selected.length > 0) {
          event.preventDefault()
          deleteNodes(selected)
        }
      }
    }
    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space') spacePressedRef.current = false
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
    }
  }, [deleteEdge, deleteNodes, selected, selectedEdgeId])

  const undo = (): void => {
    const previous = history.at(-1)
    if (!previous) return
    setFuture((items) => [{ nodes: project.nodes, edges: project.edges }, ...items])
    setHistory((items) => items.slice(0, -1))
    setProject((current) => ({ ...current, ...previous }))
  }
  const redo = (): void => {
    const next = future[0]
    if (!next) return
    setHistory((items) => [...items, { nodes: project.nodes, edges: project.edges }])
    setFuture((items) => items.slice(1))
    setProject((current) => ({ ...current, ...next }))
  }

  const fitView = (): void => {
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return
    setViewport(computeFitViewTransform(project.nodes, rect.width, rect.height))
  }

  const nodeMap = useMemo(
    () => new Map(project.nodes.map((node) => [node.id, node])),
    [project.nodes]
  )
  const selectedImageBusy = Boolean(
    nodeMap
      .get(selected[0])
      ?.imageOperations?.some((operation) => ['queued', 'running'].includes(operation.state ?? ''))
  )

  const connectPair = useCallback(
    (source: string, target: string): void => {
      if (source === target) return
      if (project.edges.some((edge) => edge.source === source && edge.target === target)) return
      if (wouldCreateDrawGraphCycle(project.edges, source, target)) return
      commit((current) => ({
        ...current,
        edges: [...current.edges, { id: nanoid(), source, target }]
      }))
    },
    [commit, project.edges]
  )

  const connect = (): void => {
    if (selected.length !== 2) return
    connectPair(selected[0], selected[1])
  }

  const saveAsset = async (dataUrl: string): Promise<DrawGraphAssetRef & { url: string }> =>
    (await ipcClient.invoke('draw-graph:asset-save', { dataUrl })) as AssetLibraryItem

  const refreshAssetLibrary = useCallback(async (): Promise<void> => {
    setAssetLibrary((await ipcClient.invoke('draw-graph:assets-list')) as AssetLibraryItem[])
  }, [])

  const attachImage = async (nodeId: string, file: File): Promise<void> => {
    try {
      const normalized = await normalizeImageFile(file)
      const asset = await saveAsset(normalized.dataUrl)
      void refreshAssetLibrary()
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === nodeId
            ? { ...node, asset: toAssetRef(asset), status: 'completed', error: undefined }
            : node
        )
      }))
    } catch (error) {
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                status: 'failed',
                error: error instanceof Error ? error.message : String(error)
              }
            : node
        )
      }))
    }
  }

  const selectLibraryAsset = (asset: AssetLibraryItem): void => {
    const selectedNode = nodeMap.get(selected[0])
    if (selectedNode?.kind === 'image') {
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === selectedNode.id
            ? { ...node, asset: toAssetRef(asset), status: 'completed' }
            : node
        )
      }))
    } else {
      const node: DrawGraphNode = {
        id: nanoid(),
        kind: 'image',
        x: 80 + project.nodes.length * 24,
        y: 80 + project.nodes.length * 20,
        width: 240,
        height: 180,
        title: t('drawPage.graph.node.image'),
        content: '',
        asset: toAssetRef(asset),
        status: 'completed'
      }
      commit((current) => ({ ...current, nodes: [...current.nodes, node] }))
      setSelected([node.id])
    }
    setAssetLibraryOpen(false)
  }

  const usePrompt = ({ title, prompt }: { title: string; prompt: string }): void => {
    const selectedNode = nodeMap.get(selected[0])
    if (selectedNode?.kind === 'text') {
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === selectedNode.id ? { ...node, title, content: prompt } : node
        )
      }))
      return
    }
    const node: DrawGraphNode = {
      id: nanoid(),
      kind: 'text',
      x: 80 + project.nodes.length * 24,
      y: 80 + project.nodes.length * 20,
      width: 260,
      height: 160,
      title,
      content: prompt
    }
    commit((current) => ({ ...current, nodes: [...current.nodes, node] }))
    setSelected([node.id])
  }

  const setOperationState = (
    nodeId: string,
    operationId: string,
    state: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled',
    patch?: { outputAssetId?: string; error?: string }
  ): void => {
    setProject((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === nodeId
          ? {
              ...node,
              imageOperations: node.imageOperations?.map((operation) =>
                operation.id === operationId ? { ...operation, state, ...patch } : operation
              )
            }
          : node
      )
    }))
  }

  const generateImageNode = async (node: DrawGraphNode): Promise<void> => {
    const inputs = resolveNodeInputs(project, node.id)
    const finalPrompt = inputs.combinedPrompt
    if (!finalPrompt) return

    const overrideConfig =
      inputs.configOverrides.providerId && inputs.configOverrides.model
        ? resolveDrawProviderConfig(inputs.configOverrides.providerId, inputs.configOverrides.model)
        : null
    let providerConfig = overrideConfig ?? resolveActiveImageTarget()?.config ?? null
    if (!providerConfig?.providerId) {
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === node.id
            ? {
                ...item,
                status: 'failed',
                error: t('drawPage.graph.imageProviderRequired', {
                  defaultValue: 'Configure an enabled image generation model first.'
                })
              }
            : item
        )
      }))
      return
    }

    const resolvedProviderId = providerConfig.providerId

    if (inputs.configOverrides.size) {
      providerConfig = withImageSizeConfig(
        providerConfig,
        inputs.configOverrides.size as DrawImageSizeOption
      )
    }
    if (inputs.configOverrides.quality) {
      providerConfig = withImageQualityConfig(
        providerConfig,
        inputs.configOverrides.quality as ResponsesImageGenerationQuality
      )
    }

    const controller = new AbortController()
    const opKey = `gen-${node.id}`
    imageOperationControllers.current.set(opKey, controller)
    commit((current) => ({
      ...current,
      nodes: current.nodes.map((item) =>
        item.id === node.id ? { ...item, status: 'running', error: undefined } : item
      )
    }))

    try {
      if (!(await ensureProviderAuthReady(resolvedProviderId))) {
        throw new Error(
          t('drawPage.graph.imageProviderAuthRequired', {
            defaultValue: 'Image provider authentication is required.'
          })
        )
      }

      const referenceDataUrls: Array<{ dataUrl: string; mediaType: string }> = []
      for (const ref of inputs.referenceImages.slice(0, 4)) {
        const raster = await rasterSourceToDataUrl(`ola-draw-asset://${ref.asset.id}`)
        referenceDataUrls.push({ dataUrl: raster.dataUrl, mediaType: ref.asset.mediaType })
      }
      if (referenceDataUrls.length === 0 && node.asset) {
        const raster = await rasterSourceToDataUrl(`ola-draw-asset://${node.asset.id}`)
        referenceDataUrls.push({ dataUrl: raster.dataUrl, mediaType: node.asset.mediaType })
      }

      const outputs = await generateTsOpenAIImages({
        config: providerConfig,
        prompt: finalPrompt,
        ...(referenceDataUrls.length > 0 ? { images: referenceDataUrls } : {}),
        signal: controller.signal
      })
      const generated = outputs[0]
      if (!generated) throw new Error('Image provider returned no output')
      const outputDataUrl =
        generated.sourceType === 'base64'
          ? `data:${generated.mediaType};base64,${generated.data}`
          : (await rasterSourceToDataUrl(generated.data)).dataUrl
      const outputAsset = await saveAsset(outputDataUrl)
      void refreshAssetLibrary()
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === node.id
            ? {
                ...item,
                asset: toAssetRef(outputAsset),
                outputAssetId: outputAsset.id,
                status: 'completed',
                error: undefined
              }
            : item
        )
      }))
    } catch (error) {
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === node.id
            ? {
                ...item,
                status: controller.signal.aborted ? 'cancelled' : 'failed',
                error: controller.signal.aborted
                  ? undefined
                  : error instanceof Error
                    ? error.message
                    : String(error)
              }
            : item
        )
      }))
    } finally {
      imageOperationControllers.current.delete(opKey)
    }
  }

  const applyImageOperation = async (
    type: 'crop' | 'outpaint' | 'upscale',
    retryOperation?: DrawGraphImageOperation,
    requestedNodeId?: string
  ): Promise<void> => {
    const nodeId = requestedNodeId ?? selected[0]
    const sourceNode = nodeMap.get(nodeId)
    if (!nodeId || sourceNode?.kind !== 'image' || !sourceNode.asset) return
    const operationId = retryOperation?.id ?? nanoid()
    const retryParameters = retryOperation?.parameters
    const marginRatio = Math.max(0.05, Math.min(0.5, outpaintMarginPct / 100))
    const parameters: Record<string, number> = retryParameters
      ? Object.fromEntries(
          Object.entries(retryParameters).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number'
          )
        )
      : type === 'crop'
        ? computeCropRect(sourceNode.asset.width, sourceNode.asset.height, cropPreset)
        : type === 'outpaint'
          ? {
              left: Math.round(sourceNode.asset.width * marginRatio),
              right: Math.round(sourceNode.asset.width * marginRatio),
              top: Math.round(sourceNode.asset.height * marginRatio),
              bottom: Math.round(sourceNode.asset.height * marginRatio)
            }
          : { scale: 2 }
    commit((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === nodeId
          ? {
              ...node,
              imageOperations: [
                ...(retryOperation
                  ? (node.imageOperations ?? []).map((operation) =>
                      operation.id === operationId
                        ? { ...operation, state: 'queued' as const, error: undefined }
                        : operation
                    )
                  : [
                      ...(node.imageOperations ?? []),
                      {
                        id: operationId,
                        type,
                        value: type === 'upscale' ? 2 : 1,
                        parameters,
                        state: 'queued' as const
                      }
                    ])
              ]
            }
          : node
      )
    }))
    setOperationState(nodeId, operationId, 'running')
    const controller = type === 'outpaint' ? new AbortController() : null
    if (controller) imageOperationControllers.current.set(operationId, controller)
    try {
      const source = `ola-draw-asset://${sourceNode.asset.id}`
      let result: RasterAsset & { maskDataUrl?: string } =
        type === 'crop'
          ? await cropRaster(source, {
              x: parameters.x,
              y: parameters.y,
              width: parameters.width,
              height: parameters.height
            })
          : type === 'outpaint'
            ? await expandRaster(source, {
                left: parameters.left,
                right: parameters.right,
                top: parameters.top,
                bottom: parameters.bottom
              })
            : await upscaleRaster(source, 2)
      if (type === 'outpaint') {
        const providerConfig = resolveActiveImageTarget()?.config ?? null
        if (!providerConfig?.providerId) {
          throw new Error(
            t('drawPage.graph.imageProviderRequired', {
              defaultValue: 'Configure an enabled image generation model first.'
            })
          )
        }
        if (!(await ensureProviderAuthReady(providerConfig.providerId))) {
          throw new Error(
            t('drawPage.graph.imageProviderAuthRequired', {
              defaultValue: 'Image provider authentication is required.'
            })
          )
        }
        const upstreamInputs = resolveNodeInputs(project, sourceNode.id)
        const outputs = await generateTsOpenAIImages({
          config: providerConfig,
          prompt: [
            'Extend this image naturally into the transparent border.',
            'Preserve the original subject, composition, lighting, colors, and visual style.',
            upstreamInputs.combinedPrompt || sourceNode.content.trim()
          ]
            .filter(Boolean)
            .join(' '),
          images: [{ dataUrl: result.dataUrl, mediaType: 'image/png' }],
          signal: controller?.signal
        })
        const generated = outputs[0]
        if (!generated) throw new Error('Image provider returned no output')
        result =
          generated.sourceType === 'base64'
            ? {
                dataUrl: `data:${generated.mediaType};base64,${generated.data}`,
                width: result.width,
                height: result.height
              }
            : await rasterSourceToDataUrl(generated.data)
      }
      const outputAsset = await saveAsset(result.dataUrl)
      let maskAssetId: string | undefined
      if (result.maskDataUrl) maskAssetId = (await saveAsset(result.maskDataUrl)).id
      void refreshAssetLibrary()
      const outputNodeId = nanoid()
      const outputNode: DrawGraphNode = {
        ...sourceNode,
        id: outputNodeId,
        x: sourceNode.x + sourceNode.width + 80,
        title: `${sourceNode.title} · ${type}`,
        asset: { ...toAssetRef(outputAsset), ...(maskAssetId ? { maskAssetId } : {}) },
        imageOperations: [],
        status: 'completed',
        error: undefined
      }
      commit((current) => ({
        ...current,
        nodes: [...current.nodes, outputNode],
        edges: [...current.edges, { id: nanoid(), source: sourceNode.id, target: outputNodeId }]
      }))
      setOperationState(nodeId, operationId, 'completed', { outputAssetId: outputAsset.id })
      setSelected([outputNodeId])
    } catch (error) {
      if (controller?.signal.aborted) {
        setOperationState(nodeId, operationId, 'cancelled')
      } else {
        setOperationState(nodeId, operationId, 'failed', {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    } finally {
      imageOperationControllers.current.delete(operationId)
    }
  }

  const beginMaskEdit = (): void => {
    const node = nodeMap.get(selected[0])
    if (node?.kind !== 'image' || !node.asset) return
    setMaskNodeId(node.id)
    setMaskStrokes([])
    setMaskBrushSize(Math.max(8, Math.round(Math.min(node.asset.width, node.asset.height) * 0.05)))
  }

  const generateAngles = async (angles: string[], instructions: string): Promise<void> => {
    const sourceNode = nodeMap.get(angleNodeId ?? '')
    if (!sourceNode?.asset) return
    const setSourceError = (message: string): void =>
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((node) =>
          node.id === sourceNode.id ? { ...node, error: message } : node
        )
      }))

    const providerConfig = resolveActiveImageTarget()?.config ?? null
    if (!providerConfig?.providerId) {
      setSourceError(
        t('drawPage.graph.imageProviderRequired', {
          defaultValue: 'Configure an enabled image generation model first.'
        })
      )
      return
    }
    let source: Awaited<ReturnType<typeof rasterSourceToDataUrl>>
    try {
      if (!(await ensureProviderAuthReady(providerConfig.providerId))) return
      source = await rasterSourceToDataUrl(`ola-draw-asset://${sourceNode.asset.id}`)
    } catch (error) {
      setSourceError(error instanceof Error ? error.message : String(error))
      return
    }
    const operations = angles.map((angle) => ({
      id: nanoid(),
      angle,
      controller: new AbortController()
    }))
    for (const operation of operations) {
      imageOperationControllers.current.set(operation.id, operation.controller)
    }
    commit((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === sourceNode.id
          ? {
              ...node,
              error: undefined,
              imageOperations: [
                ...(node.imageOperations ?? []),
                ...operations.map((operation) => ({
                  id: operation.id,
                  type: 'angle' as const,
                  value: 1,
                  parameters: { angle: operation.angle, instructions },
                  state: 'queued' as const
                }))
              ]
            }
          : node
      )
    }))
    setAngleNodeId(null)

    for (const [index, operation] of operations.entries()) {
      if (operation.controller.signal.aborted) continue
      setOperationState(sourceNode.id, operation.id, 'running')
      const prompt = [
        `Render the same subject from a ${operation.angle.replaceAll('-', ' ')} camera angle.`,
        'Preserve identity, materials, colors, proportions, lighting continuity, and background style.',
        instructions
      ]
        .filter(Boolean)
        .join(' ')
      try {
        const outputs = await generateTsOpenAIImages({
          config: providerConfig,
          prompt,
          images: [{ dataUrl: source.dataUrl, mediaType: 'image/png' }],
          signal: operation.controller.signal
        })
        if (operation.controller.signal.aborted) {
          setOperationState(sourceNode.id, operation.id, 'cancelled')
          continue
        }
        const generated = outputs[0]
        if (!generated) throw new Error('Image provider returned no output')
        const outputDataUrl =
          generated.sourceType === 'base64'
            ? `data:${generated.mediaType};base64,${generated.data}`
            : (await rasterSourceToDataUrl(generated.data)).dataUrl
        const outputAsset = await saveAsset(outputDataUrl)
        const outputNodeId = nanoid()
        const outputNode: DrawGraphNode = {
          ...sourceNode,
          id: outputNodeId,
          x: sourceNode.x + sourceNode.width + 80,
          y: sourceNode.y + index * (sourceNode.height + 32),
          title: `${sourceNode.title} · ${operation.angle}`,
          asset: toAssetRef(outputAsset),
          imageOperations: [],
          status: 'completed',
          error: undefined
        }
        commit((current) => ({
          ...current,
          nodes: [...current.nodes, outputNode],
          edges: [...current.edges, { id: nanoid(), source: sourceNode.id, target: outputNodeId }]
        }))
        setOperationState(sourceNode.id, operation.id, 'completed', {
          outputAssetId: outputAsset.id
        })
        void refreshAssetLibrary()
      } catch (error) {
        if (operation.controller.signal.aborted) {
          setOperationState(sourceNode.id, operation.id, 'cancelled')
        } else {
          setOperationState(sourceNode.id, operation.id, 'failed', {
            error: error instanceof Error ? error.message : String(error)
          })
        }
      } finally {
        imageOperationControllers.current.delete(operation.id)
      }
    }
  }

  const cancelImageOperation = (nodeId: string, operationId: string): void => {
    imageOperationControllers.current.get(operationId)?.abort()
    setOperationState(nodeId, operationId, 'cancelled')
  }

  const saveMaskEdit = async (): Promise<void> => {
    const sourceNode = nodeMap.get(maskNodeId ?? '')
    if (!sourceNode?.asset || maskStrokes.length === 0) return
    const operationId = nanoid()
    commit((current) => ({
      ...current,
      nodes: current.nodes.map((node) =>
        node.id === sourceNode.id
          ? {
              ...node,
              imageOperations: [
                ...(node.imageOperations ?? []),
                {
                  id: operationId,
                  type: 'mask',
                  value: maskBrushSize,
                  parameters: { strokeCount: maskStrokes.length, brushSize: maskBrushSize },
                  state: 'running'
                }
              ]
            }
          : node
      )
    }))
    try {
      const mask = buildMask(sourceNode.asset.width, sourceNode.asset.height, maskStrokes)
      const maskAsset = await saveAsset(mask.dataUrl)
      void refreshAssetLibrary()
      const outputNodeId = nanoid()
      const outputNode: DrawGraphNode = {
        ...sourceNode,
        id: outputNodeId,
        x: sourceNode.x + sourceNode.width + 80,
        title: `${sourceNode.title} · mask`,
        asset: { ...sourceNode.asset, maskAssetId: maskAsset.id },
        imageOperations: [],
        status: 'completed',
        error: undefined
      }
      commit((current) => ({
        ...current,
        nodes: [...current.nodes, outputNode],
        edges: [...current.edges, { id: nanoid(), source: sourceNode.id, target: outputNodeId }]
      }))
      setOperationState(sourceNode.id, operationId, 'completed', {
        outputAssetId: sourceNode.asset.id
      })
      setSelected([outputNodeId])
      setMaskNodeId(null)
      setMaskStrokes([])
    } catch (error) {
      setOperationState(sourceNode.id, operationId, 'failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  triggerRunner.current = (action, node) =>
    action === 'generate_video'
      ? generateVideo(node)
      : action === 'generate_image'
        ? generateImageNode(node)
        : applyImageOperation(action, undefined, node.id)

  useEffect(() => {
    if (!advancedDrawEnabled) return
    const ready = resolveReadyDrawGraphTriggers(project)
    for (const run of ready) {
      const executionKey = `${project.id}:${run.nodeId}:${run.runKey}`
      if (activeTriggerRuns.current.has(executionKey)) continue
      if (run.action === 'generate_video' && !videoGenerationEnabled) continue
      const node = project.nodes.find((item) => item.id === run.nodeId)
      if (!node) continue
      activeTriggerRuns.current.add(executionKey)
      setProject((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === run.nodeId && item.trigger
            ? {
                ...item,
                trigger: { ...item.trigger, lastRunKey: run.runKey, lastTriggeredAt: Date.now() }
              }
            : item
        )
      }))
      const operation = triggerRunner.current?.(run.action, node)
      if (!operation) continue
      void operation.finally(() => activeTriggerRuns.current.delete(executionKey))
    }
  }, [advancedDrawEnabled, project, setProject, videoGenerationEnabled])

  const selectedPrimaryNode = selected.length === 1 ? (nodeMap.get(selected[0]) ?? null) : null
  const selectedEdge = selectedEdgeId
    ? (project.edges.find((edge) => edge.id === selectedEdgeId) ?? null)
    : null
  const selectedResolvedInputs = useMemo(
    () => (selectedPrimaryNode ? resolveNodeInputs(project, selectedPrimaryNode.id) : null),
    [project, selectedPrimaryNode]
  )
  const canvasBounds = useMemo(() => computeCanvasBounds(project.nodes), [project.nodes])

  const startCanvasPan = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button === 2) return
    const target = event.target as HTMLElement
    const isMiddleMouse = event.button === 1
    if (!isMiddleMouse && !spacePressedRef.current && target.closest('[data-graph-node="true"]')) {
      return
    }
    if (!isMiddleMouse && target.closest('[data-graph-edge="true"],button,select,input,textarea')) {
      return
    }
    if (!isMiddleMouse && !spacePressedRef.current) {
      setSelected([])
      setSelectedEdgeId(null)
    }
    const startX = event.clientX
    const startY = event.clientY
    const originX = viewport.x
    const originY = viewport.y
    const move = (next: PointerEvent): void => {
      setViewport((current) => ({
        ...current,
        x: originX + (next.clientX - startX),
        y: originY + (next.clientY - startY)
      }))
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const startPortConnection = (sourceNode: DrawGraphNode, event: React.PointerEvent): void => {
    event.stopPropagation()
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!rect) return
    const toWorld = (clientX: number, clientY: number): { x: number; y: number } => ({
      x: (clientX - rect.left - viewport.x) / viewport.zoom,
      y: (clientY - rect.top - viewport.y) / viewport.zoom
    })
    const initial = toWorld(event.clientX, event.clientY)
    setDraftEdge({ sourceId: sourceNode.id, x: initial.x, y: initial.y })

    const move = (next: PointerEvent): void => {
      const pt = toWorld(next.clientX, next.clientY)
      setDraftEdge({ sourceId: sourceNode.id, x: pt.x, y: pt.y })
    }
    const up = (next: PointerEvent): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDraftEdge(null)
      const hit = document.elementFromPoint(next.clientX, next.clientY) as HTMLElement | null
      const targetNodeEl = hit?.closest('[data-graph-node-id]') as HTMLElement | null
      const targetId = targetNodeEl?.dataset.graphNodeId
      if (targetId && targetId !== sourceNode.id) {
        connectPair(sourceNode.id, targetId)
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-muted/10">
      <div className="flex flex-wrap items-center gap-2 border-b bg-background/95 p-2">
        <select
          className="h-8 rounded-md border bg-background px-2 text-xs"
          value={project.id}
          onChange={(event) => openProject(event.target.value)}
        >
          {projects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
          {!projects.some((item) => item.id === project.id) ? (
            <option value={project.id}>{project.name}</option>
          ) : null}
        </select>
        <Button size="icon" variant="ghost" onClick={createProject}>
          <FolderPlus className="size-4" />
        </Button>
        <Button size="sm" variant="outline" onClick={() => addNode('image')}>
          <Image className="size-4" />
          {t('drawPage.graph.image')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => addNode('video')}>
          <Video className="size-4" />
          {t('drawPage.graph.video')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => addNode('text')}>
          <Type className="size-4" />
          {t('drawPage.graph.text')}
        </Button>
        <Button size="sm" variant="outline" onClick={() => addNode('config')}>
          <Settings2 className="size-4" />
          {t('drawPage.graph.config')}
        </Button>
        {advancedDrawEnabled ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setPromptLibraryOpen(true)}>
              {t('drawPage.graph.promptLibrary')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void openCanvasAssistant()}>
              <Sparkles className="size-4" />
              {t('drawPage.graph.assistantTitle')}
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="outline" disabled={selected.length !== 2} onClick={connect}>
          <Link2 className="size-4" />
          {t('drawPage.graph.connect')}
        </Button>
        {selected.length > 0 || selectedEdgeId ? (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:text-destructive"
            onClick={() => {
              if (selectedEdgeId) deleteEdge(selectedEdgeId)
              else deleteNodes(selected)
            }}
          >
            <Trash2 className="size-4" />
          </Button>
        ) : null}
        {advancedDrawEnabled && nodeMap.get(selected[0])?.kind === 'image' ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedImageBusy || !nodeMap.get(selected[0])?.asset}
              onClick={() => void applyImageOperation('crop')}
            >
              <Crop className="size-4" />
              {t('drawPage.graph.crop')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedImageBusy || !nodeMap.get(selected[0])?.asset}
              onClick={beginMaskEdit}
            >
              {t('drawPage.graph.mask')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedImageBusy || !nodeMap.get(selected[0])?.asset}
              onClick={() => void applyImageOperation('outpaint')}
            >
              <Expand className="size-4" />
              {t('drawPage.graph.expand')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedImageBusy || !nodeMap.get(selected[0])?.asset}
              onClick={() => void applyImageOperation('upscale')}
            >
              {t('drawPage.graph.upscale')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={selectedImageBusy || !nodeMap.get(selected[0])?.asset}
              onClick={() => setAngleNodeId(selected[0])}
            >
              <Camera className="size-4" />
              {t('drawPage.graph.multiAngle', { defaultValue: 'Angles' })}
            </Button>
          </>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <Button size="icon" variant="ghost" disabled={!history.length} onClick={undo}>
            <Undo2 className="size-4" />
          </Button>
          <Button size="icon" variant="ghost" disabled={!future.length} onClick={redo}>
            <Redo2 className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={() =>
              setViewport((current) => ({ ...current, zoom: clampZoom(current.zoom - 0.15) }))
            }
          >
            <Minus className="size-4" />
          </Button>
          <span className="min-w-12 self-center text-center text-xs">
            {Math.round(viewport.zoom * 100)}%
          </span>
          <Button
            size="icon"
            variant="ghost"
            onClick={() =>
              setViewport((current) => ({ ...current, zoom: clampZoom(current.zoom + 0.15) }))
            }
          >
            <Plus className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title={t('drawPage.graph.fitView')}
            aria-label={t('drawPage.graph.fitView')}
            onClick={fitView}
          >
            <Maximize2 className="size-3.5" />
          </Button>
        </div>
      </div>
      {!advancedDrawEnabled || !videoGenerationEnabled ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/20 px-3 py-1.5">
          {!advancedDrawEnabled ? <CapabilityGateBanner kind="advancedDraw" compact /> : null}
          {!videoGenerationEnabled ? <CapabilityGateBanner kind="video" compact /> : null}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={canvasRef}
          className="relative flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
          style={{
            backgroundImage: 'radial-gradient(circle, hsl(var(--border)) 1px, transparent 1px)',
            backgroundSize: `${24 * viewport.zoom}px ${24 * viewport.zoom}px`,
            backgroundPosition: `${viewport.x}px ${viewport.y}px`
          }}
          onPointerDown={startCanvasPan}
          onWheel={(event) => {
            event.preventDefault()
            const rect = canvasRef.current?.getBoundingClientRect()
            if (!rect) return
            const mouseX = event.clientX - rect.left
            const mouseY = event.clientY - rect.top
            setViewport((current) => {
              const factor = event.deltaY < 0 ? 1.1 : 0.9
              const nextZoom = clampZoom(current.zoom * factor)
              const worldX = (mouseX - current.x) / current.zoom
              const worldY = (mouseY - current.y) / current.zoom
              return {
                zoom: nextZoom,
                x: mouseX - worldX * nextZoom,
                y: mouseY - worldY * nextZoom
              }
            })
          }}
        >
          <div
            className="absolute left-0 top-0 origin-top-left"
            style={{
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`
            }}
          >
            <GraphEdgesLayer
              edges={project.edges}
              nodeMap={nodeMap}
              selectedEdgeId={selectedEdgeId}
              draftEdge={draftEdge}
              onSelectEdge={(edgeId) => {
                setSelected([])
                setSelectedEdgeId(edgeId)
              }}
            />

            {project.nodes.map((node) => (
              <GraphNodeCard
                key={node.id}
                node={node}
                nodeInputs={resolveNodeInputs(project, node.id)}
                isSelected={selected.includes(node.id)}
                zoom={viewport.zoom}
                spacePressedRef={spacePressedRef}
                advancedDrawEnabled={advancedDrawEnabled}
                videoGenerationEnabled={videoGenerationEnabled}
                videoCapabilities={videoCapabilities}
                optionalCapabilityDisabledLabel={t('drawPage.graph.optionalCapabilityDisabled')}
                onSelect={(nodeId, shiftKey) => {
                  setSelectedEdgeId(null)
                  setSelected((items) =>
                    shiftKey ? Array.from(new Set([...items, nodeId])).slice(-2) : [nodeId]
                  )
                }}
                onMove={(nodeId, x, y) =>
                  setProject((current) => ({
                    ...current,
                    nodes: current.nodes.map((item) =>
                      item.id === nodeId ? { ...item, x, y } : item
                    )
                  }))
                }
                onStartPortConnection={startPortConnection}
                onUpdateNode={(nodeId, updater) =>
                  setProject((current) => ({
                    ...current,
                    nodes: current.nodes.map((item) => (item.id === nodeId ? updater(item) : item))
                  }))
                }
                onAttachImage={(nodeId, file) => void attachImage(nodeId, file)}
                onGenerateImage={(target) => void generateImageNode(target)}
                onApplyImageOp={(type, retryOp, reqNodeId) =>
                  void applyImageOperation(type, retryOp, reqNodeId)
                }
                onCancelImageOp={cancelImageOperation}
                onOpenAngles={(nodeId) => setAngleNodeId(nodeId)}
                onGenerateVideo={(target) => void generateVideo(target)}
                onCancelVideo={(target) => void cancelVideo(target)}
                onDeleteVideoOutput={(target) => void deleteVideoOutput(target)}
              />
            ))}
          </div>

          {/* Interactive minimap */}
          <div className="absolute bottom-3 right-3 h-28 w-44 overflow-hidden rounded-lg border bg-background/90 p-2 shadow">
            <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground">
              <MapIcon className="size-3" />
              {t('drawPage.graph.minimap')}
            </div>
            <div
              className="relative h-20 cursor-pointer bg-muted/30"
              onClick={(event) => {
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                const canvasRect = canvasRef.current?.getBoundingClientRect()
                if (!canvasRect) return
                const ratioX = (event.clientX - rect.left) / rect.width
                const ratioY = (event.clientY - rect.top) / rect.height
                const targetWorldX = canvasBounds.minX + ratioX * canvasBounds.width
                const targetWorldY = canvasBounds.minY + ratioY * canvasBounds.height
                setViewport((current) => ({
                  ...current,
                  x: canvasRect.width / 2 - targetWorldX * current.zoom,
                  y: canvasRect.height / 2 - targetWorldY * current.zoom
                }))
              }}
            >
              {project.nodes.map((node) => (
                <span
                  key={node.id}
                  className={cn(
                    'absolute size-2 rounded-sm',
                    selected.includes(node.id) ? 'bg-primary' : 'bg-primary/60'
                  )}
                  style={{
                    left: `${Math.max(0, Math.min(92, ((node.x - canvasBounds.minX) / canvasBounds.width) * 100))}%`,
                    top: `${Math.max(0, Math.min(86, ((node.y - canvasBounds.minY) / canvasBounds.height) * 100))}%`
                  }}
                />
              ))}
            </div>
          </div>

          <button
            type="button"
            className="absolute bottom-3 left-3 rounded-lg border bg-background/90 p-2 text-left shadow"
            onClick={(event) => {
              event.stopPropagation()
              void refreshAssetLibrary()
              setAssetLibraryOpen(true)
            }}
          >
            <div className="text-[10px] font-medium">{t('drawPage.graph.assetLibrary')}</div>
            <div className="mt-1 text-[10px] text-muted-foreground">
              {assetLibrary.length} {t('drawPage.graph.assets')}
            </div>
          </button>
        </div>

        <CanvasInspector
          selectedNode={selectedPrimaryNode}
          selectedEdge={selectedEdge}
          edgeSourceNode={selectedEdge ? (nodeMap.get(selectedEdge.source) ?? null) : null}
          edgeTargetNode={selectedEdge ? (nodeMap.get(selectedEdge.target) ?? null) : null}
          resolvedInputs={selectedResolvedInputs}
          advancedDrawEnabled={advancedDrawEnabled}
          videoGenerationEnabled={videoGenerationEnabled}
          videoCapabilities={videoCapabilities}
          cropPreset={cropPreset}
          onCropPresetChange={setCropPreset}
          outpaintMarginPct={outpaintMarginPct}
          onOutpaintMarginPctChange={setOutpaintMarginPct}
          nodeBusy={selectedImageBusy}
          onUpdateNode={(nodeId, updater) =>
            setProject((current) => ({
              ...current,
              nodes: current.nodes.map((node) => (node.id === nodeId ? updater(node) : node))
            }))
          }
          onDeleteNode={(nodeId) => deleteNodes([nodeId])}
          onDeleteEdge={deleteEdge}
          onGenerateImage={(node) => void generateImageNode(node)}
          onApplyImageOp={(type, nodeId) => void applyImageOperation(type, undefined, nodeId)}
          onBeginMask={beginMaskEdit}
          onOpenAngles={(nodeId) => setAngleNodeId(nodeId)}
          onGenerateVideo={(node) => void generateVideo(node)}
          onOpenPromptLibrary={() => setPromptLibraryOpen(true)}
          onClose={() => {
            setSelected([])
            setSelectedEdgeId(null)
          }}
        />
      </div>

      <AssetLibraryDialog
        open={assetLibraryOpen}
        assets={assetLibrary}
        onOpenChange={setAssetLibraryOpen}
        onSelect={selectLibraryAsset}
      />
      <MaskEditorDialog
        open={maskNodeId !== null}
        asset={maskNodeId ? (nodeMap.get(maskNodeId)?.asset ?? null) : null}
        strokes={maskStrokes}
        brushSize={maskBrushSize}
        onOpenChange={(open) => {
          if (!open) setMaskNodeId(null)
        }}
        onStrokesChange={setMaskStrokes}
        onBrushSizeChange={setMaskBrushSize}
        onSave={() => void saveMaskEdit()}
      />
      <PromptLibraryDialog
        open={promptLibraryOpen}
        onOpenChange={setPromptLibraryOpen}
        onUsePrompt={usePrompt}
      />
      <AngleGenerationDialog
        open={angleNodeId !== null}
        busy={selectedImageBusy}
        onOpenChange={(open) => {
          if (!open) setAngleNodeId(null)
        }}
        onGenerate={(angles, instructions) => void generateAngles(angles, instructions)}
      />
    </div>
  )
}
