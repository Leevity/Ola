import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import {
  resolveWorkspaceManagedModel,
  workspaceModelProviders
} from '@renderer/lib/workspace-models'

interface SessionModelBinding {
  providerId: string | null
  modelId: string | null
  workspaceId: string | null
}

export function useThinkingModel(sessionModelBinding: SessionModelBinding) {
  const workspaceProviders = useWorkspaceStore(workspaceModelProviders)
  const workspaceResourcesById = useWorkspaceStore((state) => state.resourcesByWorkspace)
  const olaWorkspaces = useWorkspaceStore((state) => state.olaWorkspaces)
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const workspaceSelection = useWorkspaceStore(
    useShallow((state) => {
      const sel = state.getModelSelection(
        sessionModelBinding.workspaceId ?? state.activeWorkspaceId
      )
      return {
        providerId: sel?.providerId ?? null,
        modelId: sel?.modelId ?? null
      }
    })
  )
  const {
    providers: localProviders,
    activeProviderId,
    activeModelId
  } = useProviderStore(
    useShallow((state) => ({
      providers: state.providers,
      activeProviderId: state.activeProviderId,
      activeModelId: state.activeModelId
    }))
  )

  const thinkingModel = useMemo(() => {
    const providerId =
      sessionModelBinding.providerId ?? workspaceSelection.providerId ?? activeProviderId
    const allProviders = [...localProviders, ...workspaceProviders]
    const provider = providerId ? allProviders.find((item) => item.id === providerId) : null
    const fallbackModelId =
      provider?.defaultModel ??
      provider?.models.find((item) => item.enabled)?.id ??
      provider?.models[0]?.id ??
      ''
    const modelId =
      sessionModelBinding.modelId ??
      (provider?.id === workspaceSelection.providerId
        ? workspaceSelection.modelId
        : provider?.id === activeProviderId
          ? activeModelId
          : fallbackModelId)
    const model = provider?.models.find((item) => item.id === modelId)
    if (provider && model) {
      return {
        modelId: modelId || null,
        modelName: model.name,
        modelIcon: model.icon,
        providerName: provider.name,
        providerBuiltinId: provider.builtinId
      }
    }
    const managed = resolveWorkspaceManagedModel(providerId, modelId)
    if (managed) {
      return {
        modelId: managed.modelId,
        modelName: managed.modelName,
        modelIcon: managed.modelIcon,
        providerName: managed.providerName,
        providerBuiltinId: managed.providerBuiltinId
      }
    }
    return {
      modelId: modelId || null,
      modelName: model?.name ?? modelId ?? 'AI',
      modelIcon: model?.icon,
      providerName: provider?.name ?? null,
      providerBuiltinId: provider?.builtinId
    }
  }, [
    activeModelId,
    activeProviderId,
    activeWorkspaceId,
    localProviders,
    olaWorkspaces,
    sessionModelBinding.modelId,
    sessionModelBinding.providerId,
    workspaceProviders,
    workspaceResourcesById,
    workspaceSelection.modelId,
    workspaceSelection.providerId
  ])

  return {
    thinkingModel,
    activeWorkspaceId,
    olaWorkspaces,
    workspaceResourcesById
  }
}
