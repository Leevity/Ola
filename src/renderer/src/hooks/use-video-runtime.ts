import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { classifyAndLocalizeError } from '@renderer/lib/ui-error-dictionary'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import type {
  MediaRuntimeStatus,
  VideoGenerationRequest,
  VideoProviderCapability,
  VideoTask
} from '../../../shared/media-runtime'

export interface UseVideoRuntimeResult {
  status: MediaRuntimeStatus | null
  capabilities: VideoProviderCapability[]
  tasks: VideoTask[]
  loading: boolean
  submitting: boolean
  refresh: () => Promise<void>
  createTask: (request: VideoGenerationRequest) => Promise<VideoTask>
  cancelTask: (id: string) => Promise<void>
  deleteTask: (id: string) => Promise<void>
}

export function useVideoRuntime(enabled: boolean): UseVideoRuntimeResult {
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const [status, setStatus] = useState<MediaRuntimeStatus | null>(null)
  const [capabilities, setCapabilities] = useState<VideoProviderCapability[]>([])
  const [tasks, setTasks] = useState<VideoTask[]>([])
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const workspaceRef = useRef(workspaceId)
  const prevStatesRef = useRef<Map<string, VideoTask['state']>>(new Map())
  workspaceRef.current = workspaceId

  const notifyTerminalTransitions = useCallback((nextTasks: VideoTask[]): void => {
    const prevStates = prevStatesRef.current
    for (const task of nextTasks) {
      const previous = prevStates.get(task.id)
      if (previous === 'queued' || previous === 'running') {
        if (task.state === 'completed') {
          toast.success('视频生成已完成', {
            description: task.prompt?.slice(0, 60) || undefined
          })
        } else if (task.state === 'failed') {
          const localized = classifyAndLocalizeError(task.error, 'video')
          toast.error(localized.title, {
            description: localized.summary
          })
        } else if (task.state === 'cancelled') {
          toast('已取消视频生成任务')
        }
      }
    }
    const nextMap = new Map<string, VideoTask['state']>()
    for (const task of nextTasks) {
      nextMap.set(task.id, task.state)
    }
    prevStatesRef.current = nextMap
  }, [])

  const refreshTasks = useCallback(async (): Promise<void> => {
    const requestedWorkspace = workspaceRef.current
    try {
      const items = (await ipcClient.invoke('media:tasks-list')) as VideoTask[]
      if (useWorkspaceStore.getState().activeWorkspaceId !== requestedWorkspace) return
      const normalized = Array.isArray(items) ? items : []
      notifyTerminalTransitions(normalized)
      setTasks(normalized)
    } catch {
      // Keep existing task list visible on transient poll errors rather than flashing an empty list.
    }
  }, [notifyTerminalTransitions])

  const refresh = useCallback(async (): Promise<void> => {
    const requestedWorkspace = workspaceRef.current
    if (!enabled) {
      setStatus(null)
      setCapabilities([])
      setTasks([])
      prevStatesRef.current.clear()
      return
    }
    setLoading(true)
    try {
      const [nextStatus, nextTasks] = await Promise.all([
        ipcClient.invoke('media:status') as Promise<MediaRuntimeStatus>,
        ipcClient.invoke('media:tasks-list') as Promise<VideoTask[]>
      ])
      if (useWorkspaceStore.getState().activeWorkspaceId !== requestedWorkspace) return
      const normalized = Array.isArray(nextTasks) ? nextTasks : []
      notifyTerminalTransitions(normalized)
      setStatus(nextStatus)
      setCapabilities(Array.isArray(nextStatus?.capabilities) ? nextStatus.capabilities : [])
      setTasks(normalized)
    } catch {
      if (useWorkspaceStore.getState().activeWorkspaceId === requestedWorkspace) {
        setCapabilities([])
      }
    } finally {
      if (useWorkspaceStore.getState().activeWorkspaceId === requestedWorkspace) {
        setLoading(false)
      }
    }
  }, [enabled, notifyTerminalTransitions])

  useEffect(() => {
    setTasks([])
    setCapabilities([])
    prevStatesRef.current.clear()
    if (!enabled) {
      setStatus(null)
      return
    }
    void refresh()
    const timer = window.setInterval(() => {
      void refreshTasks()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [enabled, workspaceId, refresh, refreshTasks])

  const createTask = useCallback(
    async (request: VideoGenerationRequest): Promise<VideoTask> => {
      setSubmitting(true)
      try {
        const created = (await ipcClient.invoke('media:task-create', request)) as VideoTask
        prevStatesRef.current.set(created.id, created.state)
        setTasks((prev) => [created, ...prev.filter((item) => item.id !== created.id)])
        void refreshTasks()
        return created
      } finally {
        setSubmitting(false)
      }
    },
    [refreshTasks]
  )

  const cancelTask = useCallback(
    async (id: string): Promise<void> => {
      await ipcClient.invoke('media:task-cancel', { id })
      await refreshTasks()
    },
    [refreshTasks]
  )

  const deleteTask = useCallback(
    async (id: string): Promise<void> => {
      await ipcClient.invoke('media:task-delete', { id })
      prevStatesRef.current.delete(id)
      setTasks((prev) => prev.filter((item) => item.id !== id))
      await refreshTasks()
    },
    [refreshTasks]
  )

  return {
    status,
    capabilities,
    tasks,
    loading,
    submitting,
    refresh,
    createTask,
    cancelTask,
    deleteTask
  }
}
