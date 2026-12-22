import type { AIModelConfig, AIProvider, ProviderConfig } from '@renderer/lib/api/types'
import { isOlaManagedProviderId } from '@renderer/lib/workspace-context'
import { managedProviderConfig, workspaceModelProviders } from '@renderer/lib/workspace-models'
import { workspaceModelRouteKey } from '@renderer/hooks/use-workspace-models'
import {
  isProviderAvailableForModelSelection,
  useProviderStore
} from '@renderer/stores/provider-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'

export interface DrawGenerationTarget {
  provider: AIProvider
  model: AIModelConfig
  config: ProviderConfig
}

export interface DrawModelResolverDeps {
  getLocalProviderConfig?: (providerId: string, modelId: string) => ProviderConfig | null
  getManagedProviderConfig?: (providerId: string, modelId: string) => ProviderConfig | null
  isManagedProvider?: (providerId: string) => boolean
}

export function resolveDrawProviderConfig(
  providerId: string,
  modelId: string,
  deps?: DrawModelResolverDeps
): ProviderConfig | null {
  if (!providerId || !modelId) return null
  const checkManaged = deps?.isManagedProvider ?? isOlaManagedProviderId
  if (checkManaged(providerId)) {
    const resolveManaged = deps?.getManagedProviderConfig ?? managedProviderConfig
    return resolveManaged(providerId, modelId)
  }
  const resolveLocal =
    deps?.getLocalProviderConfig ??
    ((pid: string, mid: string) => useProviderStore.getState().getProviderConfigById(pid, mid))
  return resolveLocal(providerId, modelId)
}

export function resolveDrawGenerationTarget(
  providers: AIProvider[],
  options?: {
    providerId?: string | null
    modelId?: string | null
    fallbackProvider?: AIProvider | null
    fallbackModel?: AIModelConfig | null
    category?: 'image' | 'chat'
  },
  deps?: DrawModelResolverDeps
): DrawGenerationTarget | null {
  const category = options?.category ?? 'image'
  const matchesCategory = (model: AIModelConfig): boolean => (model.category ?? 'chat') === category

  const resolvedProvider = options?.providerId
    ? (providers.find((provider) => provider.id === options.providerId) ?? null)
    : (options?.fallbackProvider ??
      providers.find(
        (provider) =>
          isProviderAvailableForModelSelection(provider) &&
          provider.models.some((model) => model.enabled && matchesCategory(model))
      ) ??
      providers.find((provider) => provider.models.some(matchesCategory)) ??
      null)

  if (!resolvedProvider) return null

  const resolvedModel = options?.modelId
    ? (resolvedProvider.models.find((model) => model.id === options.modelId) ?? null)
    : (resolvedProvider.models.find((model) => model.id === options?.fallbackModel?.id) ??
      options?.fallbackModel ??
      resolvedProvider.models.find((model) => model.enabled && matchesCategory(model)) ??
      resolvedProvider.models.find(matchesCategory) ??
      null)

  if (!resolvedModel) return null

  const config = resolveDrawProviderConfig(resolvedProvider.id, resolvedModel.id, deps)
  if (!config) return null

  return {
    provider: resolvedProvider,
    model: resolvedModel,
    config
  }
}

export function getAllWorkspaceImageProviders(): AIProvider[] {
  const local = useProviderStore.getState().providers
  const managed = workspaceModelProviders(useWorkspaceStore.getState())
  return [...local, ...managed]
}

export function resolveActiveImageTarget(
  providersOverride?: AIProvider[],
  routeOverride?: { providerId?: string | null; modelId?: string | null },
  deps?: DrawModelResolverDeps
): DrawGenerationTarget | null {
  const providers = providersOverride ?? getAllWorkspaceImageProviders()
  const workspaceState = useWorkspaceStore.getState()
  const providerState = useProviderStore.getState()

  const workspaceSelection = workspaceState.getModelSelection(
    workspaceModelRouteKey(workspaceState.activeWorkspaceId, 'image')
  )
  const preferredProviderId =
    routeOverride?.providerId ??
    workspaceSelection?.providerId ??
    providerState.activeImageProviderId ??
    null
  const preferredModelId =
    routeOverride?.modelId ??
    workspaceSelection?.modelId ??
    providerState.activeImageModelId ??
    null

  if (preferredProviderId && preferredModelId) {
    const direct = resolveDrawGenerationTarget(
      providers,
      {
        providerId: preferredProviderId,
        modelId: preferredModelId,
        category: 'image'
      },
      deps
    )
    if (direct && direct.provider.enabled && direct.model.enabled) {
      return direct
    }
  }

  // Fallback to first enabled available image provider in current workspace
  const readyProvider = providers.find(
    (provider) =>
      isProviderAvailableForModelSelection(provider) &&
      provider.models.some((model) => model.enabled && (model.category ?? 'chat') === 'image')
  )
  if (readyProvider) {
    const readyModel = readyProvider.models.find(
      (model) => model.enabled && (model.category ?? 'chat') === 'image'
    )
    if (readyModel) {
      return resolveDrawGenerationTarget(
        providers,
        {
          providerId: readyProvider.id,
          modelId: readyModel.id,
          category: 'image'
        },
        deps
      )
    }
  }

  return resolveDrawGenerationTarget(
    providers,
    {
      providerId: preferredProviderId,
      modelId: preferredModelId,
      category: 'image'
    },
    deps
  )
}
