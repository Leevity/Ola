import { useTranslation } from 'react-i18next'
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { workspaceModelProviders } from '@renderer/lib/workspace-models'

export function useWorkspaceProviders() {
  const { t } = useTranslation('layout')
  const local = useProviderStore((state) => state.providers)
  const { activeWorkspaceId, olaWorkspaces, resourcesByWorkspace } = useWorkspaceStore(
    useShallow((state) => ({
      activeWorkspaceId: state.activeWorkspaceId,
      olaWorkspaces: state.olaWorkspaces,
      resourcesByWorkspace: state.resourcesByWorkspace
    }))
  )
  return useMemo(() => {
    void activeWorkspaceId
    void olaWorkspaces
    void resourcesByWorkspace
    return [
      ...local.map((provider) => ({
        ...provider,
        name: `${t('sidebar.localModelSource')} · ${provider.name}`
      })),
      ...workspaceModelProviders(useWorkspaceStore.getState())
    ]
  }, [local, activeWorkspaceId, olaWorkspaces, resourcesByWorkspace, t])
}

export type WorkspaceModelRoute = 'main' | 'fast' | 'translation' | 'speech' | 'image'
export function workspaceModelRouteKey(workspaceId: string, route: WorkspaceModelRoute): string {
  return route === 'main' ? workspaceId : JSON.stringify([workspaceId, route])
}

export function useWorkspaceModelRoute(route: WorkspaceModelRoute) {
  const providers = useWorkspaceProviders()
  const prefix = route === 'main' ? '' : route[0].toUpperCase() + route.slice(1)
  const { fallbackProviderId, fallbackModelId } = useProviderStore(
    useShallow((state) => {
      const record = state as unknown as Record<string, string | null>
      return {
        fallbackProviderId: record[`active${prefix}ProviderId`] ?? null,
        fallbackModelId: record[`active${prefix}ModelId`] ?? ''
      }
    })
  )
  const { activeWorkspaceId, selectedProviderId, selectedModelId, setModelSelection } =
    useWorkspaceStore(
      useShallow((state) => {
        const selected = state.getModelSelection(
          workspaceModelRouteKey(state.activeWorkspaceId, route)
        )
        return {
          activeWorkspaceId: state.activeWorkspaceId,
          selectedProviderId: selected?.providerId ?? null,
          selectedModelId: selected?.modelId ?? null,
          setModelSelection: state.setModelSelection
        }
      })
    )
  const key = workspaceModelRouteKey(activeWorkspaceId, route)
  const providerId = selectedProviderId ?? fallbackProviderId
  const modelId = selectedModelId ?? fallbackModelId ?? ''
  return {
    providerId,
    modelId,
    setProvider: (id: string) => {
      const provider = providers.find((item) => item.id === id)
      const category = route === 'image' || route === 'speech' ? route : 'chat'
      const candidates = provider?.models.filter((item) => (item.category ?? 'chat') === category)
      if (!provider || !candidates?.length) return
      // Fall back to a disabled model of the right category rather than writing an
      // empty binding: an empty modelId is rejected by parseModelSource and crashes
      // the whole surface (e.g. DrawPage) before the user can fix the selection.
      const model = candidates.find((item) => item.enabled) ?? candidates[0]
      setModelSelection(key, { providerId: id, modelId: model.id })
    },
    setModel: (id: string) => {
      const current = useWorkspaceStore.getState().getModelSelection(key)
      const targetProvider = current?.providerId ?? providerId
      if (targetProvider) setModelSelection(key, { providerId: targetProvider, modelId: id })
    }
  }
}
