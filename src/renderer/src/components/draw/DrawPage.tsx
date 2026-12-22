import { useWorkspaceProviders, useWorkspaceModelRoute } from '@renderer/hooks/use-workspace-models'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent
} from 'react'
import { nanoid } from 'nanoid'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ensureProviderAuthReady } from '@renderer/lib/auth/provider-auth'
import { streamTsOpenAIImages } from '@renderer/lib/api/openai-images-provider'
import type {
  ContentBlock,
  ResponsesImageGenerationQuality,
  UnifiedMessage
} from '@renderer/lib/api/types'
import {
  ACCEPTED_IMAGE_TYPES,
  fileToImageAttachment,
  imageAttachmentToContentBlock,
  type ImageAttachment
} from '@renderer/lib/image-attachments'
import { optimizeDrawPrompt } from '@renderer/lib/draw-prompt-optimizer'
import {
  clearPersistedDrawRuns,
  deletePersistedDrawRun,
  listPersistedDrawRuns,
  savePersistedDrawRun,
  type DrawGifInputMode,
  type DrawGifInputSnapshot,
  type DrawRun,
  type DrawRunImage
} from '@renderer/lib/draw-history'
import { resolveDrawGenerationTarget } from '@renderer/lib/draw-model-resolver'
import { rasterSourceToDataUrl } from '@renderer/lib/draw-image-operations'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { recordUsageEvent } from '@renderer/lib/usage-analytics'
import { cn } from '@renderer/lib/utils'
import {
  isProviderAvailableForModelSelection,
  modelSupportsVision
} from '@renderer/stores/provider-store'
import {
  abortActiveDrawRuns,
  getActiveDrawRunIds,
  registerDrawRunController,
  unregisterDrawRunController,
  useDrawStore
} from '@renderer/stores/draw-store'
import { useDrawGraphStore } from '@renderer/stores/draw-graph-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type { DrawGraphAssetRef, DrawGraphNode } from '../../../../shared/draw-graph'
import type { VideoTask } from '../../../../shared/media-runtime'
import { useVideoRuntime } from '@renderer/hooks/use-video-runtime'
import { DrawGraphCanvas } from './DrawGraphCanvas'
import { DrawComposerPanel, type StudioComposerMode } from './draw-page/DrawComposerPanel'
import { DrawModelPickerDialog, DrawOptimizationDialog } from './draw-page/DrawDialogs'
import { DrawGalleryPanel, type GalleryFilter } from './draw-page/DrawGalleryPanel'
import { DrawStudioHeader } from './draw-page/DrawStudioHeader'
import { VideoComposerFields } from './draw-page/VideoComposerFields'
import { VideoTaskCard } from './draw-page/VideoTaskCard'
import {
  appendPreviewImageFallback,
  attachmentToPersistableReference,
  buildGifPrompt,
  buildGifProviderConfig,
  buildGifRunSummary,
  buildNoImageOutputDetails,
  DRAW_PROMPT_STYLE_OPTIONS,
  drawRunImageFromAsset,
  fromOptionValue,
  GIF_FRAME_DURATION_MS,
  GIF_GRID_SIZE,
  isOpenAiTransparentProvider,
  MAX_REFERENCE_IMAGES,
  normalizeImageSrc,
  pickFastTextModel,
  readStoredStreamPreviewEnabled,
  supportsImageQuality,
  supportsImageStreamPreview,
  toOptionValue,
  withImageQualityConfig,
  withImageSizeConfig,
  withImageStreamPreviewConfig,
  writeStoredStreamPreviewEnabled,
  type DrawImageSizeOption,
  type DrawPromptStyleId,
  type GenerateTarget,
  type GifPostprocessResult,
  type ProviderModelGroup
} from './draw-page/draw-page-helpers'

export function DrawPage(): React.JSX.Element {
  const [pageMode, setPageMode] = useState<'generate' | 'graph'>('generate')
  const { t } = useTranslation('layout')
  const closeDrawPage = useUIStore((state) => state.closeDrawPage)
  const openSettingsPage = useUIStore((state) => state.openSettingsPage)
  const videoGenerationEnabled = useSettingsStore((state) => state.videoGenerationEnabled)

  const providers = useWorkspaceProviders()
  const imageRoute = useWorkspaceModelRoute('image')
  const activeImageProviderId = imageRoute.providerId
  const activeImageModelId = imageRoute.modelId
  const setActiveImageProvider = imageRoute.setProvider
  const setActiveImageModel = imageRoute.setModel

  const [composerMode, setComposerMode] = useState<StudioComposerMode>('image')
  const [composerCollapsed, setComposerCollapsed] = useState(false)
  const [galleryFilter, setGalleryFilter] = useState<GalleryFilter>('all')
  const [prompt, setPrompt] = useState('')
  const videoRuntime = useVideoRuntime(videoGenerationEnabled)
  const [videoPrompt, setVideoPrompt] = useState('')
  const [videoModelKey, setVideoModelKey] = useState('')
  const [videoAspectRatio, setVideoAspectRatio] = useState('16:9')
  const [videoDurationSeconds, setVideoDurationSeconds] = useState(5)
  const [videoResolution, setVideoResolution] = useState('720p')
  const [videoFirstFrameUrl, setVideoFirstFrameUrl] = useState<string | null>(null)
  const [videoLastFrameUrl, setVideoLastFrameUrl] = useState<string | null>(null)
  const [promptCoreSuggestion, setPromptCoreSuggestion] = useState('')
  const [selectedPromptStyleIds, setSelectedPromptStyleIds] = useState<DrawPromptStyleId[]>([])
  const [drawImageQuality, setDrawImageQuality] = useState<ResponsesImageGenerationQuality>('auto')
  const [drawImageSize, setDrawImageSize] = useState<DrawImageSizeOption>('auto')
  const [gifInputMode, setGifInputMode] = useState<DrawGifInputMode>('text')
  const [gifCharacterPrompt, setGifCharacterPrompt] = useState('')
  const [gifStylePrompt, setGifStylePrompt] = useState('')
  const [gifActionPrompt, setGifActionPrompt] = useState('')
  const [streamPreviewEnabled, setStreamPreviewEnabled] = useState(readStoredStreamPreviewEnabled)
  const runs = useDrawStore((state) => state.runs)
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const commitRuns = useDrawStore((state) => state.commitRuns)
  const updateStoredRun = useDrawStore((state) => state.updateRun)
  const [attachedImages, setAttachedImages] = useState<ImageAttachment[]>([])
  const [isOptimizingPrompt, setIsOptimizingPrompt] = useState(false)
  const [optimizedPrompt, setOptimizedPrompt] = useState('')
  const [optimizationStartedAt, setOptimizationStartedAt] = useState<number | null>(null)
  const [optimizationElapsedMs, setOptimizationElapsedMs] = useState<number | null>(null)
  const [optimizationDialogOpen, setOptimizationDialogOpen] = useState(false)
  const [modelDialogOpen, setModelDialogOpen] = useState(false)
  const [dialogProviderId, setDialogProviderId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const isGenerating = runs.some((run) => run.isGenerating)

  const providerModelGroups = useMemo<ProviderModelGroup[]>(() => {
    return providers
      .map((provider) => ({
        provider,
        models: [...provider.models]
          .filter((model) => (model.category ?? 'chat') === 'image')
          .sort((a, b) => Number(b.enabled) - Number(a.enabled))
      }))
      .filter((group) => group.models.length > 0)
      .sort((a, b) => {
        const aReady =
          isProviderAvailableForModelSelection(a.provider) &&
          a.models.some((model) => model.enabled)
        const bReady =
          isProviderAvailableForModelSelection(b.provider) &&
          b.models.some((model) => model.enabled)
        if (aReady !== bReady) return Number(bReady) - Number(aReady)
        if (a.provider.enabled !== b.provider.enabled) {
          return Number(b.provider.enabled) - Number(a.provider.enabled)
        }
        return 0
      })
  }, [providers])

  useEffect(() => {
    if (!isOptimizingPrompt || optimizationStartedAt === null) return
    const updateElapsed = (): void => {
      setOptimizationElapsedMs(Date.now() - optimizationStartedAt)
    }
    updateElapsed()
    const timer = window.setInterval(updateElapsed, 200)
    return () => window.clearInterval(timer)
  }, [isOptimizingPrompt, optimizationStartedAt])

  const imageModelCount = useMemo(
    () => providerModelGroups.reduce((count, group) => count + group.models.length, 0),
    [providerModelGroups]
  )

  const selectedGroup = useMemo(
    () => providerModelGroups.find((group) => group.provider.id === activeImageProviderId) ?? null,
    [providerModelGroups, activeImageProviderId]
  )

  const selectedProvider = selectedGroup?.provider ?? providerModelGroups[0]?.provider ?? null
  const selectedModel =
    selectedGroup?.models.find((model) => model.id === activeImageModelId) ??
    selectedGroup?.models[0] ??
    providerModelGroups[0]?.models[0] ??
    null

  useEffect(() => {
    const firstGroup = providerModelGroups[0]
    const firstModel = firstGroup?.models[0]
    if (!firstGroup || !firstModel) return

    if (!selectedGroup) {
      setActiveImageProvider(firstGroup.provider.id)
      setActiveImageModel(firstModel.id)
      return
    }

    if (!selectedModel) {
      setActiveImageModel(selectedGroup.models[0].id)
    }
  }, [
    providerModelGroups,
    selectedGroup,
    selectedModel,
    setActiveImageModel,
    setActiveImageProvider
  ])

  useEffect(() => {
    writeStoredStreamPreviewEnabled(streamPreviewEnabled)
  }, [streamPreviewEnabled])

  useEffect(() => {
    let cancelled = false
    if (useDrawStore.getState().runs.some((run) => run.workspaceId !== activeWorkspaceId)) {
      abortActiveDrawRuns()
      commitRuns([])
    }

    void listPersistedDrawRuns(activeWorkspaceId, t('drawPage.interrupted'), {
      activeRunIds: getActiveDrawRunIds()
    })
      .then((persistedRuns) => {
        if (!cancelled) {
          commitRuns((current) => {
            const currentActiveRunIds = getActiveDrawRunIds()
            if (currentActiveRunIds.size === 0) return persistedRuns

            const activeRunsById = new Map(
              current.filter((run) => currentActiveRunIds.has(run.id)).map((run) => [run.id, run])
            )
            const mergedRunIds = new Set<string>()
            const mergedRuns = persistedRuns.map((run) => {
              mergedRunIds.add(run.id)
              return activeRunsById.get(run.id) ?? run
            })

            for (const activeRun of activeRunsById.values()) {
              if (!mergedRunIds.has(activeRun.id)) {
                mergedRuns.push(activeRun)
              }
            }

            return mergedRuns.sort((a, b) => b.createdAt - a.createdAt)
          })
        }
      })
      .catch(() => {})

    return () => {
      cancelled = true
    }
  }, [activeWorkspaceId, commitRuns, t])

  useEffect(() => {
    if (!modelDialogOpen) return
    setDialogProviderId(selectedProvider?.id ?? providerModelGroups[0]?.provider.id ?? null)
  }, [modelDialogOpen, providerModelGroups, selectedProvider])

  const resolveGenerationTarget = useCallback(
    (providerId?: string, modelId?: string): GenerateTarget | null =>
      resolveDrawGenerationTarget(providers, {
        providerId,
        modelId,
        fallbackProvider: selectedProvider,
        fallbackModel: selectedModel,
        category: 'image'
      }),
    [providers, selectedModel, selectedProvider]
  )

  const selectedGenerationTarget = useMemo(
    () => resolveGenerationTarget(),
    [resolveGenerationTarget]
  )
  const streamPreviewSupported = supportsImageStreamPreview(selectedGenerationTarget?.config)
  const streamPreviewActive = streamPreviewEnabled && streamPreviewSupported
  const imageQualitySupported = supportsImageQuality(selectedGenerationTarget?.config)

  const resetGifForm = useCallback((): void => {
    setGifInputMode('text')
    setGifCharacterPrompt('')
    setGifStylePrompt('')
    setGifActionPrompt('')
    setAttachedImages([])
  }, [])

  const buildCurrentGifSnapshot = useCallback((): DrawGifInputSnapshot => {
    return {
      inputMode: gifInputMode,
      characterPrompt: gifCharacterPrompt.trim(),
      stylePrompt: gifStylePrompt.trim(),
      actionPrompt: gifActionPrompt.trim(),
      referenceImage: attachmentToPersistableReference(attachedImages[0] ?? null),
      frameDurationMs: GIF_FRAME_DURATION_MS,
      gridSize: GIF_GRID_SIZE,
      stage: 'requesting'
    }
  }, [attachedImages, gifActionPrompt, gifCharacterPrompt, gifInputMode, gifStylePrompt])

  const addImages = useCallback(
    async (files: File[]): Promise<void> => {
      const results = await Promise.all(files.map(fileToImageAttachment))
      const valid = results.filter(Boolean) as ImageAttachment[]
      if (valid.length === 0) return
      if (composerMode === 'gif') {
        setAttachedImages([valid[0]])
        return
      }
      setAttachedImages((current) => [...current, ...valid].slice(0, MAX_REFERENCE_IMAGES))
    },
    [composerMode]
  )

  const persistRun = useCallback((run: DrawRun): void => {
    void savePersistedDrawRun(run)
  }, [])

  const updateRun = useCallback(
    (runId: string, updater: (run: DrawRun) => DrawRun, options?: { persist?: boolean }): void => {
      const nextRun = updateStoredRun(runId, updater)
      if (nextRun && options?.persist !== false) {
        persistRun(nextRun)
      }
    },
    [persistRun, updateStoredRun]
  )

  const finishRun = useCallback(
    (runId: string): void => {
      updateRun(runId, (run) => {
        const images = appendPreviewImageFallback(run)
        const noImageOutputDetails =
          !run.error && images.length === 0 ? buildNoImageOutputDetails(run, t) : undefined

        return {
          ...run,
          isGenerating: false,
          images,
          previewImage: undefined,
          previewImageIndex: undefined,
          error:
            run.error || images.length > 0
              ? run.error
              : {
                  code: 'unknown',
                  message: t('drawPage.noImageOutput'),
                  details: noImageOutputDetails
                }
        }
      })
    },
    [t, updateRun]
  )

  const handleStop = useCallback((): void => {
    abortActiveDrawRuns()
  }, [])

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>): void => {
      const imageFiles = Array.from(event.clipboardData.items)
        .filter((item) => item.kind === 'file' && ACCEPTED_IMAGE_TYPES.includes(item.type))
        .map((item) => item.getAsFile())
        .filter(Boolean) as File[]

      if (imageFiles.length > 0) {
        event.preventDefault()
        void addImages(imageFiles)
      }
    },
    [addImages]
  )

  const handleDrop = useCallback(
    (event: DragEvent<HTMLTextAreaElement>): void => {
      const files = Array.from(event.dataTransfer.files ?? [])
      const imageFiles = files.filter((file) => ACCEPTED_IMAGE_TYPES.includes(file.type))

      if (imageFiles.length > 0) {
        event.preventDefault()
        void addImages(imageFiles)
      }
    },
    [addImages]
  )

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      const files = Array.from(event.target.files ?? [])
      if (files.length > 0) {
        void addImages(files)
      }
      event.target.value = ''
    },
    [addImages]
  )

  const handleRemoveAttachedImage = useCallback((imageId: string): void => {
    setAttachedImages((current) => current.filter((image) => image.id !== imageId))
  }, [])

  const handleDeleteRun = useCallback(
    (runId: string): void => {
      commitRuns((current) => current.filter((run) => run.id !== runId))
      void deletePersistedDrawRun(runId, activeWorkspaceId)
    },
    [activeWorkspaceId, commitRuns]
  )

  const handleClearHistory = useCallback((): void => {
    commitRuns([])
    void clearPersistedDrawRuns(activeWorkspaceId)
  }, [activeWorkspaceId, commitRuns])

  const handleSelectModel = useCallback(
    (value: string): void => {
      const { providerId, modelId } = fromOptionValue(value)
      if (!providerId || !modelId) return
      setActiveImageProvider(providerId)
      setActiveImageModel(modelId)
      setModelDialogOpen(false)
    },
    [setActiveImageModel, setActiveImageProvider]
  )

  const handleTogglePromptStyle = useCallback((styleId: DrawPromptStyleId): void => {
    setSelectedPromptStyleIds((current) =>
      current.includes(styleId) ? current.filter((id) => id !== styleId) : [...current, styleId]
    )
  }, [])

  const handleOptimizePrompt = useCallback(async (): Promise<void> => {
    const trimmedPrompt = prompt.trim()
    if (composerMode !== 'image' || !trimmedPrompt || isGenerating || isOptimizingPrompt) return

    const fastTarget = pickFastTextModel(providers)
    if (!fastTarget) {
      toast.error(t('drawPage.optimizeUnavailable'))
      return
    }

    const startedAt = Date.now()
    setOptimizationStartedAt(startedAt)
    setOptimizationElapsedMs(0)
    setIsOptimizingPrompt(true)
    setOptimizedPrompt('')

    try {
      const optimizeImages = modelSupportsVision(fastTarget.model, fastTarget.provider.type)
        ? attachedImages
        : []
      const selectedStyleDirections = DRAW_PROMPT_STYLE_OPTIONS.filter((option) =>
        selectedPromptStyleIds.includes(option.id)
      ).map((option) => `${t(`drawPage.promptStyleOptions.${option.id}`)} - ${option.description}`)
      const result = await optimizeDrawPrompt(trimmedPrompt, fastTarget.config, optimizeImages, {
        userCoreSuggestion: promptCoreSuggestion.trim() || undefined,
        selectedStyleDirections
      })
      setOptimizedPrompt(result.prompt)
      setOptimizationDialogOpen(true)
    } catch (error) {
      toast.error(t('drawPage.optimizeFailed'), {
        description: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setOptimizationElapsedMs(Date.now() - startedAt)
      setOptimizationStartedAt(null)
      setIsOptimizingPrompt(false)
    }
  }, [
    attachedImages,
    composerMode,
    isGenerating,
    isOptimizingPrompt,
    prompt,
    promptCoreSuggestion,
    providers,
    selectedPromptStyleIds,
    t
  ])

  const handleOpenOptimizationDialog = useCallback((): void => {
    if (composerMode !== 'image' || !prompt.trim() || isGenerating) return
    setOptimizedPrompt('')
    setOptimizationStartedAt(null)
    setOptimizationElapsedMs(null)
    setOptimizationDialogOpen(true)
  }, [composerMode, isGenerating, prompt])

  const handleUseOptimizedPrompt = useCallback((): void => {
    if (!optimizedPrompt.trim()) return
    setPrompt(optimizedPrompt)
    setOptimizationDialogOpen(false)
  }, [optimizedPrompt])

  const handleOptimizationDialogChange = useCallback((open: boolean): void => {
    setOptimizationDialogOpen(open)
    if (!open) {
      setOptimizedPrompt('')
      setOptimizationStartedAt(null)
      setOptimizationElapsedMs(null)
    }
  }, [])

  const handleDownloadAsset = useCallback(
    async (image: DrawRunImage | null, fallbackName: string): Promise<void> => {
      if (!image?.filePath) return
      try {
        const readResult = (await ipcClient.invoke(IPC.FS_READ_FILE_BINARY, {
          path: image.filePath
        })) as { data?: string; error?: string }

        if (readResult.error || !readResult.data) {
          throw new Error(readResult.error || 'Failed to read generated asset.')
        }

        const saveResult = (await ipcClient.invoke(IPC.FS_SELECT_SAVE_FILE, {
          defaultPath: fallbackName,
          filters: [
            {
              name: 'Images',
              extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']
            }
          ]
        })) as { path?: string; canceled?: boolean }

        if (saveResult.canceled || !saveResult.path) return

        const writeResult = (await ipcClient.invoke(IPC.FS_WRITE_FILE_BINARY, {
          path: saveResult.path,
          data: readResult.data
        })) as { success?: boolean; error?: string }

        if (writeResult.error) {
          throw new Error(writeResult.error)
        }

        toast.success(t('drawPage.downloadSuccess'))
      } catch (error) {
        toast.error(t('drawPage.downloadFailed'), {
          description: error instanceof Error ? error.message : String(error)
        })
      }
    },
    [t]
  )

  const handleUseAsReference = useCallback(
    async (image: DrawRunImage): Promise<void> => {
      try {
        const dataUrl = image.src.startsWith('data:')
          ? image.src
          : (await rasterSourceToDataUrl(image.src)).dataUrl
        const attachment: ImageAttachment = {
          id: nanoid(),
          dataUrl,
          mediaType: image.mediaType || 'image/png'
        }
        setComposerMode('image')
        setComposerCollapsed(false)
        setAttachedImages((current) => [...current, attachment].slice(-MAX_REFERENCE_IMAGES))
        toast.success(t('drawPage.studio.addedAsReference'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    [t]
  )

  const handleSendToVideo = useCallback(
    async (image: DrawRunImage, sourcePrompt?: string): Promise<void> => {
      try {
        const dataUrl = image.src.startsWith('data:')
          ? image.src
          : (await rasterSourceToDataUrl(image.src)).dataUrl
        setVideoFirstFrameUrl(dataUrl)
        if (sourcePrompt?.trim() && !videoPrompt.trim()) {
          setVideoPrompt(sourcePrompt)
        }
        setComposerMode('video')
        setComposerCollapsed(false)
        toast.success(t('drawPage.video.frameAttached'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    [t, videoPrompt]
  )

  const handleGenerateVideo = useCallback(async (): Promise<void> => {
    const trimmedPrompt = videoPrompt.trim()
    if (!trimmedPrompt) return
    const options = videoRuntime.capabilities.flatMap((cap) =>
      cap.models.map((model) => ({ key: `${cap.providerId}::${model}`, cap, model }))
    )
    const active = options.find((item) => item.key === videoModelKey) ?? options[0]
    if (!active) {
      toast.error(t('drawPage.gate.videoModelMissingTitle'))
      return
    }
    try {
      await videoRuntime.createTask({
        provider: active.cap.provider,
        providerId: active.cap.providerId,
        model: active.model,
        prompt: trimmedPrompt,
        aspectRatio: videoAspectRatio,
        durationSeconds: videoDurationSeconds,
        resolution: videoResolution,
        ...(videoFirstFrameUrl ? { firstFrameUrl: videoFirstFrameUrl } : {}),
        ...(videoLastFrameUrl ? { lastFrameUrl: videoLastFrameUrl } : {})
      })
      toast.success(t('drawPage.video.taskCreated'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [
    t,
    videoAspectRatio,
    videoDurationSeconds,
    videoFirstFrameUrl,
    videoLastFrameUrl,
    videoModelKey,
    videoPrompt,
    videoResolution,
    videoRuntime
  ])

  const handleSendVideoToCanvas = useCallback(
    async (task: VideoTask): Promise<void> => {
      try {
        const graphStore = useDrawGraphStore.getState()
        const project =
          graphStore.loadedProjectId === null
            ? await graphStore.loadProject('default')
            : graphStore.project
        const node: DrawGraphNode = {
          id: nanoid(),
          kind: 'video',
          x: 100 + project.nodes.length * 36,
          y: 100 + project.nodes.length * 24,
          width: 280,
          height: 220,
          title: t('drawPage.graph.node.video'),
          content: task.prompt,
          status: task.state,
          video: {
            providerId: task.providerId,
            model: task.model,
            aspectRatio: task.request?.aspectRatio,
            durationSeconds: task.request?.durationSeconds,
            resolution: task.request?.resolution,
            taskId: task.id,
            outputUrl: task.previewUrl
          }
        }
        const nextProject = {
          ...project,
          updatedAt: Date.now(),
          nodes: [...project.nodes, node]
        }
        graphStore.setProject(nextProject)
        await ipcClient.invoke('draw-graph:save', nextProject)
        setPageMode('graph')
        toast.success(t('drawPage.studio.sentToCanvas'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    [t]
  )

  const handleReuseVideoPrompt = useCallback((task: VideoTask): void => {
    setComposerMode('video')
    setComposerCollapsed(false)
    setVideoPrompt(task.prompt)
    setVideoModelKey(`${task.providerId}::${task.model}`)
    if (task.request?.aspectRatio) setVideoAspectRatio(task.request.aspectRatio)
    if (task.request?.durationSeconds) setVideoDurationSeconds(task.request.durationSeconds)
    if (task.request?.resolution) setVideoResolution(task.request.resolution)
  }, [])

  const handleSendToCanvas = useCallback(
    async (image: DrawRunImage, title?: string): Promise<void> => {
      try {
        const dataUrl = image.src.startsWith('data:')
          ? image.src
          : (await rasterSourceToDataUrl(image.src)).dataUrl
        const saved = (await ipcClient.invoke('draw-graph:asset-save', {
          dataUrl
        })) as DrawGraphAssetRef & { url: string }
        const graphStore = useDrawGraphStore.getState()
        const project =
          graphStore.loadedProjectId === null
            ? await graphStore.loadProject('default')
            : graphStore.project
        const node: DrawGraphNode = {
          id: nanoid(),
          kind: 'image',
          x: 100 + project.nodes.length * 36,
          y: 100 + project.nodes.length * 24,
          width: 240,
          height: 200,
          title: title?.trim() || t('drawPage.graph.node.image'),
          content: '',
          asset: {
            id: saved.id,
            mediaType: saved.mediaType,
            width: saved.width,
            height: saved.height
          },
          status: 'completed'
        }
        const nextProject = {
          ...project,
          updatedAt: Date.now(),
          nodes: [...project.nodes, node]
        }
        graphStore.setProject(nextProject)
        await ipcClient.invoke('draw-graph:save', nextProject)
        setPageMode('graph')
        toast.success(t('drawPage.studio.sentToCanvas'))
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      }
    },
    [t]
  )

  const handleReusePrompt = useCallback(
    (run: DrawRun): void => {
      setComposerMode('image')
      setComposerCollapsed(false)
      setPrompt(run.prompt)
      if (run.meta?.providerId) setActiveImageProvider(run.meta.providerId)
      if (run.meta?.modelId) setActiveImageModel(run.meta.modelId)
    },
    [setActiveImageModel, setActiveImageProvider]
  )

  const postprocessGifGrid = useCallback(
    async (runId: string, image: DrawRunImage, workspaceId: string): Promise<DrawRunImage[]> => {
      const base64Data = image.src.startsWith('data:') ? image.src.split(',', 2)[1] || '' : ''
      const result = (await ipcClient.invoke(IPC.IMAGE_CREATE_GIF_FROM_GRID, {
        workspaceId,
        runId,
        filePath: image.filePath,
        data: base64Data,
        mediaType: image.mediaType,
        frameDurationMs: GIF_FRAME_DURATION_MS
      })) as GifPostprocessResult

      if (!result.success || !result.grid || !result.gif || !result.frames?.length) {
        throw new Error(result.error || t('drawPage.gifProcessFailed'))
      }

      return [
        drawRunImageFromAsset(result.grid, 'gif-grid', t('drawPage.gifGridLabel')),
        ...result.frames.map((frame, index) =>
          drawRunImageFromAsset(
            frame,
            'gif-frame',
            t('drawPage.gifFrameLabel', { index: index + 1 }),
            index + 1
          )
        ),
        drawRunImageFromAsset(result.gif, 'gif-output', t('drawPage.gifOutputLabel'))
      ]
    },
    [t]
  )

  const generateStandardRun = useCallback(async (): Promise<void> => {
    const trimmedPrompt = prompt.trim()
    if (!trimmedPrompt) return

    const target = resolveGenerationTarget()
    if (!target) {
      toast.error(t('drawPage.noModel'))
      return
    }
    if (!target.provider.enabled) {
      toast.error(t('drawPage.providerDisabled'))
      return
    }
    if (!target.model.enabled) {
      toast.error(t('drawPage.modelDisabled'))
      return
    }

    const ready = await ensureProviderAuthReady(target.provider.id)
    if (!ready) {
      toast.error(t('drawPage.authRequired'), {
        action: {
          label: t('drawPage.openProviderSettings'),
          onClick: () => openSettingsPage('provider')
        }
      })
      return
    }

    const runId = nanoid()
    const createdAt = Date.now()
    const controller = new AbortController()
    const newRun: DrawRun = {
      id: runId,
      workspaceId: activeWorkspaceId,
      prompt: trimmedPrompt,
      providerName: target.provider.name,
      modelName: target.model.name,
      mode: 'image',
      meta: {
        providerId: target.provider.id,
        modelId: target.model.id,
        requestType: target.config.type,
        baseUrl: target.config.baseUrl
      },
      createdAt,
      isGenerating: true,
      images: [],
      error: null
    }

    registerDrawRunController(runId, controller)
    commitRuns((current) => [newRun, ...current])
    persistRun(newRun)

    const baseProviderConfig = withImageSizeConfig(
      withImageQualityConfig(target.config, drawImageQuality),
      drawImageSize
    )
    const streamPreviewEnabledForRun =
      streamPreviewEnabled && supportsImageStreamPreview(baseProviderConfig)
    const providerConfig = withImageStreamPreviewConfig(
      baseProviderConfig,
      streamPreviewEnabledForRun
    )
    const requestStartedAt = Date.now()
    const content: string | ContentBlock[] =
      attachedImages.length > 0
        ? [
            ...attachedImages.map(imageAttachmentToContentBlock),
            { type: 'text', text: trimmedPrompt }
          ]
        : trimmedPrompt

    const messages: UnifiedMessage[] = [
      { id: nanoid(), role: 'user', content, createdAt: Date.now() }
    ]

    try {
      for await (const event of streamTsOpenAIImages({
        messages,
        config: providerConfig,
        signal: controller.signal
      })) {
        switch (event.type) {
          case 'image_generation_partial': {
            const image = normalizeImageSrc(event)
            if (!image) break
            updateRun(
              runId,
              (run) => ({
                ...run,
                previewImage: image,
                previewImageIndex: event.partialImageIndex
              }),
              { persist: false }
            )
            break
          }
          case 'image_generated': {
            const image = normalizeImageSrc(event)
            if (!image) break
            updateRun(runId, (run) => ({
              ...run,
              images: [...run.images, image],
              previewImage: undefined,
              previewImageIndex: undefined,
              error: null
            }))
            break
          }
          case 'image_error': {
            if (controller.signal.aborted) break
            const imageError = event.imageError
            if (!imageError) break
            updateRun(runId, (run) => ({
              ...run,
              images: appendPreviewImageFallback(run),
              previewImage: undefined,
              previewImageIndex: undefined,
              error: { code: imageError.code, message: imageError.message }
            }))
            break
          }
          case 'error': {
            if (controller.signal.aborted) break
            updateRun(runId, (run) => ({
              ...run,
              images: appendPreviewImageFallback(run),
              previewImage: undefined,
              previewImageIndex: undefined,
              error: {
                code: 'unknown',
                message: event.error?.message || t('drawPage.unknownError')
              }
            }))
            break
          }
          case 'message_end': {
            void recordUsageEvent({
              sourceKind: 'draw',
              providerId: target.provider.id,
              modelId: target.model.id,
              usage: event.usage,
              timing: event.timing ?? {
                totalMs: Date.now() - requestStartedAt,
                ttftMs: Date.now() - requestStartedAt
              },
              providerResponseId: event.providerResponseId,
              createdAt: Date.now(),
              meta: { drawRunId: runId, mode: 'image' }
            })
            finishRun(runId)
            break
          }
          default:
            break
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        updateRun(runId, (run) => ({
          ...run,
          images: appendPreviewImageFallback(run),
          previewImage: undefined,
          previewImageIndex: undefined,
          error: {
            code: 'unknown',
            message: error instanceof Error ? error.message : String(error)
          }
        }))
      }
    } finally {
      if (controller.signal.aborted) {
        updateRun(runId, (run) => ({
          ...run,
          previewImage: undefined,
          previewImageIndex: undefined,
          error:
            run.error || run.images.length > 0
              ? run.error
              : { code: 'request_aborted', message: t('drawPage.interrupted') }
        }))
      }
      finishRun(runId)
      unregisterDrawRunController(runId, controller)
    }
  }, [
    attachedImages,
    finishRun,
    openSettingsPage,
    persistRun,
    prompt,
    resolveGenerationTarget,
    drawImageQuality,
    drawImageSize,
    streamPreviewEnabled,
    t,
    updateRun,
    commitRuns,
    activeWorkspaceId
  ])

  const generateGifRun = useCallback(
    async (
      snapshot: DrawGifInputSnapshot,
      providerId?: string,
      modelId?: string
    ): Promise<void> => {
      if (snapshot.inputMode === 'text' && !snapshot.characterPrompt.trim()) {
        toast.error(t('drawPage.gifCharacterRequired'))
        return
      }
      if (!snapshot.stylePrompt.trim()) {
        toast.error(t('drawPage.gifStyleRequired'))
        return
      }
      if (!snapshot.actionPrompt.trim()) {
        toast.error(t('drawPage.gifActionRequired'))
        return
      }
      if (snapshot.inputMode === 'reference' && !snapshot.referenceImage) {
        toast.error(t('drawPage.gifReferenceRequired'))
        return
      }

      const target = resolveGenerationTarget(providerId, modelId)
      if (!target) {
        toast.error(t('drawPage.noModel'))
        return
      }
      if (!target.provider.enabled) {
        toast.error(t('drawPage.providerDisabled'))
        return
      }
      if (!target.model.enabled) {
        toast.error(t('drawPage.modelDisabled'))
        return
      }

      const ready = await ensureProviderAuthReady(target.provider.id)
      if (!ready) {
        toast.error(t('drawPage.authRequired'), {
          action: {
            label: t('drawPage.openProviderSettings'),
            onClick: () => openSettingsPage('provider')
          }
        })
        return
      }

      const runId = nanoid()
      const createdAt = Date.now()
      const controller = new AbortController()
      const newRun: DrawRun = {
        id: runId,
        workspaceId: activeWorkspaceId,
        prompt: buildGifRunSummary(snapshot),
        providerName: target.provider.name,
        modelName: target.model.name,
        mode: 'gif',
        meta: {
          providerId: target.provider.id,
          modelId: target.model.id,
          requestType: target.config.type,
          baseUrl: target.config.baseUrl,
          gif: snapshot
        },
        createdAt,
        isGenerating: true,
        images: [],
        error: null
      }

      registerDrawRunController(runId, controller)
      commitRuns((current) => [newRun, ...current])
      persistRun(newRun)

      const baseProviderConfig = buildGifProviderConfig(
        withImageQualityConfig(target.config, drawImageQuality)
      )
      const streamPreviewEnabledForRun =
        streamPreviewEnabled && supportsImageStreamPreview(baseProviderConfig)
      const providerConfig = withImageStreamPreviewConfig(
        baseProviderConfig,
        streamPreviewEnabledForRun
      )
      const promptText = buildGifPrompt(snapshot, {
        transparentBackgroundRequested: isOpenAiTransparentProvider(baseProviderConfig)
      })
      const content: string | ContentBlock[] =
        snapshot.inputMode === 'reference' && snapshot.referenceImage
          ? [
              imageAttachmentToContentBlock({
                id: nanoid(),
                dataUrl: snapshot.referenceImage.dataUrl,
                mediaType: snapshot.referenceImage.mediaType
              }),
              { type: 'text', text: promptText }
            ]
          : promptText
      const messages: UnifiedMessage[] = [
        { id: nanoid(), role: 'user', content, createdAt: Date.now() }
      ]
      const requestStartedAt = Date.now()
      let processed = false

      try {
        for await (const event of streamTsOpenAIImages({
          messages,
          config: providerConfig,
          signal: controller.signal
        })) {
          switch (event.type) {
            case 'image_generation_partial': {
              const image = normalizeImageSrc(event)
              if (!image) break
              updateRun(
                runId,
                (run) => ({
                  ...run,
                  previewImage: image,
                  previewImageIndex: event.partialImageIndex
                }),
                { persist: false }
              )
              break
            }
            case 'image_generated': {
              if (processed) break
              const image = normalizeImageSrc(event)
              if (!image) break
              processed = true
              updateRun(runId, (run) => ({
                ...run,
                error: null,
                previewImage: undefined,
                previewImageIndex: undefined,
                meta: run.meta?.gif
                  ? { ...run.meta, gif: { ...run.meta.gif, stage: 'processing' } }
                  : run.meta
              }))
              try {
                const processedImages = await postprocessGifGrid(runId, image, newRun.workspaceId)
                updateRun(runId, (run) => ({
                  ...run,
                  images: processedImages,
                  error: null,
                  meta: run.meta?.gif
                    ? { ...run.meta, gif: { ...run.meta.gif, stage: 'completed' } }
                    : run.meta
                }))
              } catch (error) {
                updateRun(runId, (run) => ({
                  ...run,
                  error: {
                    code: 'unknown',
                    message: error instanceof Error ? error.message : String(error)
                  }
                }))
              }
              break
            }
            case 'image_error': {
              if (controller.signal.aborted) break
              const imageError = event.imageError
              if (!imageError) break
              updateRun(runId, (run) => ({
                ...run,
                images: appendPreviewImageFallback(run),
                previewImage: undefined,
                previewImageIndex: undefined,
                error: { code: imageError.code, message: imageError.message }
              }))
              break
            }
            case 'error': {
              if (controller.signal.aborted) break
              updateRun(runId, (run) => ({
                ...run,
                images: appendPreviewImageFallback(run),
                previewImage: undefined,
                previewImageIndex: undefined,
                error: {
                  code: 'unknown',
                  message: event.error?.message || t('drawPage.unknownError')
                }
              }))
              break
            }
            case 'message_end': {
              void recordUsageEvent({
                sourceKind: 'draw',
                providerId: target.provider.id,
                modelId: target.model.id,
                usage: event.usage,
                timing: event.timing ?? {
                  totalMs: Date.now() - requestStartedAt,
                  ttftMs: Date.now() - requestStartedAt
                },
                providerResponseId: event.providerResponseId,
                createdAt: Date.now(),
                meta: { drawRunId: runId, mode: 'gif' }
              })
              break
            }
            default:
              break
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          updateRun(runId, (run) => ({
            ...run,
            images: appendPreviewImageFallback(run),
            previewImage: undefined,
            previewImageIndex: undefined,
            error: {
              code: 'unknown',
              message: error instanceof Error ? error.message : String(error)
            }
          }))
        }
      } finally {
        if (controller.signal.aborted) {
          updateRun(runId, (run) => ({
            ...run,
            previewImage: undefined,
            previewImageIndex: undefined,
            error:
              run.error || run.images.length > 0
                ? run.error
                : { code: 'request_aborted', message: t('drawPage.interrupted') }
          }))
        }
        finishRun(runId)
        unregisterDrawRunController(runId, controller)
      }
    },
    [
      finishRun,
      openSettingsPage,
      persistRun,
      postprocessGifGrid,
      resolveGenerationTarget,
      drawImageQuality,
      streamPreviewEnabled,
      t,
      updateRun,
      commitRuns,
      activeWorkspaceId
    ]
  )

  const handleRetryGifRun = useCallback(
    async (run: DrawRun): Promise<void> => {
      if (run.mode !== 'gif' || !run.meta?.gif) return
      setComposerMode('gif')
      setGifInputMode(run.meta.gif.inputMode)
      setGifCharacterPrompt(run.meta.gif.characterPrompt)
      setGifStylePrompt(run.meta.gif.stylePrompt)
      setGifActionPrompt(run.meta.gif.actionPrompt)
      setAttachedImages(
        run.meta.gif.referenceImage
          ? [
              {
                id: nanoid(),
                dataUrl: run.meta.gif.referenceImage.dataUrl,
                mediaType: run.meta.gif.referenceImage.mediaType
              }
            ]
          : []
      )
      if (run.meta.providerId) setActiveImageProvider(run.meta.providerId)
      if (run.meta.modelId) setActiveImageModel(run.meta.modelId)
      await generateGifRun(
        { ...run.meta.gif, stage: 'requesting' },
        run.meta.providerId,
        run.meta.modelId
      )
    },
    [generateGifRun, setActiveImageModel, setActiveImageProvider]
  )

  const handleGenerate = useCallback(async (): Promise<void> => {
    if (composerMode === 'gif') {
      await generateGifRun(buildCurrentGifSnapshot())
      return
    }
    await generateStandardRun()
  }, [buildCurrentGifSnapshot, composerMode, generateGifRun, generateStandardRun])

  const gifFormValid =
    !!gifStylePrompt.trim() &&
    !!gifActionPrompt.trim() &&
    (gifInputMode === 'reference' ? attachedImages.length > 0 : !!gifCharacterPrompt.trim())

  const canGenerate =
    (composerMode === 'gif' ? gifFormValid : !!prompt.trim()) &&
    !!selectedProvider &&
    !!selectedModel &&
    !isGenerating &&
    providerModelGroups.length > 0

  const canOptimizePrompt =
    composerMode === 'image' && !!prompt.trim() && !isGenerating && !isOptimizingPrompt

  const selectedOptionValue =
    selectedProvider && selectedModel
      ? toOptionValue(selectedProvider.id, selectedModel.id)
      : undefined

  const dialogGroup =
    providerModelGroups.find((group) => group.provider.id === dialogProviderId) ??
    selectedGroup ??
    providerModelGroups[0] ??
    null

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <DrawStudioHeader
        pageMode={pageMode}
        imageModelCount={imageModelCount}
        onPageModeChange={setPageMode}
        onClose={closeDrawPage}
        onOpenSettings={() => openSettingsPage('provider')}
      />

      {pageMode === 'graph' ? <DrawGraphCanvas /> : null}

      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-4 p-4 md:flex-row',
          pageMode === 'graph' && 'hidden'
        )}
      >
        <DrawComposerPanel
          collapsed={composerCollapsed}
          onToggleCollapse={() => setComposerCollapsed((value) => !value)}
          composerMode={composerMode}
          onComposerModeChange={setComposerMode}
          hasImageModels={providerModelGroups.length > 0}
          selectedProvider={selectedProvider}
          selectedModel={selectedModel}
          onOpenModelDialog={() => setModelDialogOpen(true)}
          onOpenProviderSettings={() => openSettingsPage('provider')}
          prompt={prompt}
          onPromptChange={setPrompt}
          drawImageQuality={drawImageQuality}
          onDrawImageQualityChange={setDrawImageQuality}
          drawImageSize={drawImageSize}
          onDrawImageSizeChange={setDrawImageSize}
          streamPreviewActive={streamPreviewActive}
          streamPreviewSupported={streamPreviewSupported}
          onStreamPreviewChange={setStreamPreviewEnabled}
          imageQualitySupported={imageQualitySupported}
          gifInputMode={gifInputMode}
          onGifInputModeChange={setGifInputMode}
          gifCharacterPrompt={gifCharacterPrompt}
          onGifCharacterPromptChange={setGifCharacterPrompt}
          gifStylePrompt={gifStylePrompt}
          onGifStylePromptChange={setGifStylePrompt}
          gifActionPrompt={gifActionPrompt}
          onGifActionPromptChange={setGifActionPrompt}
          attachedImages={attachedImages}
          onRemoveAttachedImage={handleRemoveAttachedImage}
          onPaste={handlePaste}
          onDrop={handleDrop}
          fileInputRef={fileInputRef}
          onFileInputChange={handleFileInputChange}
          isGenerating={isGenerating}
          canGenerate={canGenerate}
          canOptimizePrompt={canOptimizePrompt}
          onOpenOptimizationDialog={handleOpenOptimizationDialog}
          onGenerate={() => void handleGenerate()}
          onStop={handleStop}
          onClear={() => {
            if (composerMode === 'gif') {
              resetGifForm()
            } else {
              setPrompt('')
              setPromptCoreSuggestion('')
              setSelectedPromptStyleIds([])
              setAttachedImages([])
            }
          }}
          videoComposerSlot={
            <VideoComposerFields
              videoGenerationEnabled={videoGenerationEnabled}
              capabilities={videoRuntime.capabilities}
              prompt={videoPrompt}
              onPromptChange={setVideoPrompt}
              selectedModelKey={videoModelKey}
              onSelectedModelKeyChange={setVideoModelKey}
              aspectRatio={videoAspectRatio}
              onAspectRatioChange={setVideoAspectRatio}
              durationSeconds={videoDurationSeconds}
              onDurationSecondsChange={setVideoDurationSeconds}
              resolution={videoResolution}
              onResolutionChange={setVideoResolution}
              firstFrameUrl={videoFirstFrameUrl}
              onFirstFrameChange={setVideoFirstFrameUrl}
              lastFrameUrl={videoLastFrameUrl}
              onLastFrameChange={setVideoLastFrameUrl}
              submitting={videoRuntime.submitting}
              onGenerate={() => void handleGenerateVideo()}
            />
          }
        />

        <DrawGalleryPanel
          runs={runs}
          videoTasks={videoRuntime.tasks}
          renderVideoCard={(task) => (
            <VideoTaskCard
              key={task.id}
              task={task}
              onCancel={(id) => void videoRuntime.cancelTask(id)}
              onDelete={(id) => void videoRuntime.deleteTask(id)}
              onSendToCanvas={(targetTask) => void handleSendVideoToCanvas(targetTask)}
              onReusePrompt={handleReuseVideoPrompt}
            />
          )}
          filter={galleryFilter}
          onFilterChange={setGalleryFilter}
          isGenerating={isGenerating}
          onClearHistory={handleClearHistory}
          onDeleteRun={handleDeleteRun}
          onRetryGifRun={(targetRun) => void handleRetryGifRun(targetRun)}
          onDownloadAsset={(image, fallbackName) => void handleDownloadAsset(image, fallbackName)}
          onUseAsReference={(image) => void handleUseAsReference(image)}
          onSendToVideo={(image, sourcePrompt) => void handleSendToVideo(image, sourcePrompt)}
          onSendToCanvas={(image, title) => void handleSendToCanvas(image, title)}
          onReusePrompt={handleReusePrompt}
        />
      </div>

      <DrawOptimizationDialog
        open={optimizationDialogOpen}
        onOpenChange={handleOptimizationDialogChange}
        prompt={prompt}
        promptCoreSuggestion={promptCoreSuggestion}
        onPromptCoreSuggestionChange={setPromptCoreSuggestion}
        selectedPromptStyleIds={selectedPromptStyleIds}
        onTogglePromptStyle={handleTogglePromptStyle}
        optimizedPrompt={optimizedPrompt}
        isOptimizingPrompt={isOptimizingPrompt}
        optimizationElapsedMs={optimizationElapsedMs}
        onOptimizePrompt={() => void handleOptimizePrompt()}
        onUseOptimizedPrompt={handleUseOptimizedPrompt}
      />

      <DrawModelPickerDialog
        open={modelDialogOpen}
        onOpenChange={setModelDialogOpen}
        imageModelCount={imageModelCount}
        providerModelGroups={providerModelGroups}
        dialogGroup={dialogGroup}
        selectedOptionValue={selectedOptionValue}
        onDialogProviderChange={setDialogProviderId}
        onSelectModel={handleSelectModel}
      />
    </div>
  )
}
