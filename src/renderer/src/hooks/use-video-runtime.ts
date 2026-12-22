import { useCallback, useEffect, useRef, useState } from 'react'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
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
  workspaceRef.current = workspaceId

  const refreshTasks = useCallback(async (): Promise<void> => {
    const requestedWorkspace = workspaceRef.current
    try {
      const items = (await ipcClient.invoke('media:tasks-list')) as VideoTask[]
      if (useWorkspaceStore.getState().activeWorkspaceId !== requestedWorkspace) return
      setTasks(Array.isArray(items) ? items : [])
    } catch {
      if (useWorkspaceStore.getState().activeWorkspaceId === requestedWorkspace) {
        setTasks([])
      }
    }
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    const requestedWorkspace = workspaceRef.current
    if (!enabled) {
      setStatus(null)
      setCapabilities([])
      setTasks([])
      return
    }
    setLoading(true)
    try {
      const [nextStatus, nextTasks] = await Promise.all([
        ipcClient.invoke('media:status') as Promise<MediaRuntimeStatus>,
        ipcClient.invoke('media:tasks-list') as Promise<VideoTask[]>
      ])
      if (useWorkspaceStore.getState().activeWorkspaceId !== requestedWorkspace) return
      setStatus(nextStatus)
      setCapabilities(Array.isArray(nextStatus?.capabilities) ? nextStatus.capabilities : [])
      setTasks(Array.isArray(nextTasks) ? nextTasks : [])
    } catch {
      if (useWorkspaceStore.getState().activeWorkspaceId === requestedWorkspace) {
        setCapabilities([])
      }
    } finally {
      if (useWorkspaceStore.getState().activeWorkspaceId === requestedWorkspace) {
        setLoading(false)
      }
    }
  }, [enabled])

  useEffect(() => {
    setTasks([])
    setCapabilities([])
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
