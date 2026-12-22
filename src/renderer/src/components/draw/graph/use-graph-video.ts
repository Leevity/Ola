import { useCallback, useEffect, useState } from 'react'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { rasterSourceToDataUrl } from '@renderer/lib/draw-image-operations'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type { DrawGraphNode, DrawGraphProject } from '../../../../../shared/draw-graph'
import { resolveNodeInputs } from '../../../../../shared/draw-graph-dataflow'
import type {
  MediaRuntimeStatus,
  VideoProviderCapability,
  VideoTask
} from '../../../../../shared/media-runtime'

interface UseGraphVideoParams {
  project: DrawGraphProject
  videoGenerationEnabled: boolean
  setProject: (
    updater: DrawGraphProject | ((current: DrawGraphProject) => DrawGraphProject)
  ) => void
  commit: (change: (current: DrawGraphProject) => DrawGraphProject) => void
}

export function useGraphVideo({
  project,
  videoGenerationEnabled,
  setProject,
  commit
}: UseGraphVideoParams): {
  videoCapabilities: VideoProviderCapability[]
  generateVideo: (node: DrawGraphNode) => Promise<void>
  cancelVideo: (node: DrawGraphNode) => Promise<void>
  deleteVideoOutput: (node: DrawGraphNode) => Promise<void>
} {
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const [videoCapabilities, setVideoCapabilities] = useState<VideoProviderCapability[]>([])
  const [videoTasks, setVideoTasks] = useState<Map<string, VideoTask>>(new Map())

  const refreshVideoTasks = useCallback(async (): Promise<void> => {
    const items = (await ipcClient.invoke('media:tasks-list')) as VideoTask[]
    if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return
    setVideoTasks(new Map(items.map((task) => [task.id, task])))
  }, [workspaceId])

  useEffect(() => {
    setVideoTasks(new Map())
    if (!videoGenerationEnabled) {
      setVideoCapabilities([])
      return
    }
    void ipcClient
      .invoke('media:status')
      .then((value) => {
        const status = value as MediaRuntimeStatus
        if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return
        setVideoCapabilities(status.capabilities)
      })
      .catch(() => {
        if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) setVideoCapabilities([])
      })
    void refreshVideoTasks().catch(() => setVideoTasks(new Map()))
    const timer = window.setInterval(() => void refreshVideoTasks().catch(() => undefined), 3000)
    return () => window.clearInterval(timer)
  }, [refreshVideoTasks, videoGenerationEnabled, workspaceId])

  useEffect(() => {
    if (videoTasks.size === 0) return
    setProject((current) => {
      let changed = false
      const nodes = current.nodes.map((node) => {
        if (!node.video?.taskId) return node
        const task = videoTasks.get(node.video.taskId)
        if (!task) return node
        const outputUrl = task.previewUrl
        if (
          node.status === task.state &&
          node.error === task.error &&
          node.video.outputUrl === outputUrl
        )
          return node
        changed = true
        return {
          ...node,
          status: task.state,
          error: task.error,
          video: { ...node.video, outputUrl }
        }
      })
      return changed ? { ...current, nodes } : current
    })
  }, [setProject, videoTasks])

  const generateVideo = async (node: DrawGraphNode): Promise<void> => {
    const inputs = resolveNodeInputs(project, node.id)
    const finalPrompt = inputs.combinedPrompt
    const preferredProviderId = inputs.configOverrides.providerId ?? node.video?.providerId
    const preferredModel = inputs.configOverrides.model ?? node.video?.model
    const selectedCapability =
      videoCapabilities.find(
        (item) =>
          item.providerId === preferredProviderId && item.models.includes(preferredModel ?? '')
      ) ?? videoCapabilities[0]
    const model = preferredModel ?? selectedCapability?.models[0]
    if (!selectedCapability || !model || !finalPrompt) return
    commit((current) => ({
      ...current,
      nodes: current.nodes.map((item) =>
        item.id === node.id ? { ...item, status: 'queued', error: undefined } : item
      )
    }))
    try {
      const firstFrameUrl = inputs.firstFrameAsset
        ? (await rasterSourceToDataUrl(`ola-draw-asset://${inputs.firstFrameAsset.id}`)).dataUrl
        : undefined
      const lastFrameUrl = inputs.lastFrameAsset
        ? (await rasterSourceToDataUrl(`ola-draw-asset://${inputs.lastFrameAsset.id}`)).dataUrl
        : undefined
      const task = (await ipcClient.invoke('media:task-create', {
        provider: selectedCapability.provider,
        providerId: selectedCapability.providerId,
        model,
        prompt: finalPrompt,
        aspectRatio: inputs.configOverrides.aspectRatio ?? node.video?.aspectRatio ?? '16:9',
        durationSeconds: inputs.configOverrides.durationSeconds ?? node.video?.durationSeconds ?? 5,
        resolution: inputs.configOverrides.resolution ?? node.video?.resolution ?? '720p',
        ...(firstFrameUrl ? { firstFrameUrl } : {}),
        ...(lastFrameUrl ? { lastFrameUrl } : {})
      })) as VideoTask
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === node.id
            ? {
                ...item,
                status: task.state,
                video: {
                  ...item.video,
                  providerId: task.providerId,
                  model: task.model,
                  taskId: task.id
                }
              }
            : item
        )
      }))
      void refreshVideoTasks()
    } catch (error) {
      commit((current) => ({
        ...current,
        nodes: current.nodes.map((item) =>
          item.id === node.id
            ? {
                ...item,
                status: 'failed',
                error: error instanceof Error ? error.message : String(error)
              }
            : item
        )
      }))
    }
  }

  const cancelVideo = async (node: DrawGraphNode): Promise<void> => {
    if (!node.video?.taskId) return
    await ipcClient.invoke('media:task-cancel', { id: node.video.taskId })
    await refreshVideoTasks()
  }

  const deleteVideoOutput = async (node: DrawGraphNode): Promise<void> => {
    if (!node.video?.taskId) return
    await ipcClient.invoke('media:task-delete', { id: node.video.taskId })
    commit((current) => ({
      ...current,
      nodes: current.nodes.map((item) =>
        item.id === node.id
          ? {
              ...item,
              status: 'idle',
              error: undefined,
              video: { ...item.video, taskId: undefined, outputUrl: undefined }
            }
          : item
      )
    }))
    await refreshVideoTasks()
  }

  return { videoCapabilities, generateVideo, cancelVideo, deleteVideoOutput }
}
