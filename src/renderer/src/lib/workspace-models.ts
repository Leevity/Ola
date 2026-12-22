import type { AIProvider, ProviderConfig } from './api/types'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import {
  isOlaManagedProviderId,
  workspaceProviderId,
  type OlaModelResource,
  type WorkspaceContext
} from './workspace-context'

const EMPTY_PROVIDERS: AIProvider[] = []
const EMPTY_RESOURCES: OlaModelResource[] = []

type CachedWorkspaceProviders = {
  kind: WorkspaceContext['kind']
  name: string
  resources: OlaModelResource[]
  providers: AIProvider[]
}

const workspaceProvidersCache = new Map<string, CachedWorkspaceProviders>()

function workspaceProviderDisplayName(workspace: WorkspaceContext): string {
  return workspace.kind === 'local-personal'
    ? 'Ola Cloud'
    : `${workspace.kind === 'ola-team' ? 'Ola Team' : 'Ola'} · ${workspace.name}`
}

// A view of the resource directory, never inserted into the local Provider Store.
export function workspaceModelProviders(state = useWorkspaceStore.getState()): AIProvider[] {
  const workspace = state.getActiveWorkspace()
  const resources = state.resourcesByWorkspace[workspace.id] ?? EMPTY_RESOURCES
  if (workspace.kind === 'local-personal' && resources.length === 0) {
    return EMPTY_PROVIDERS
  }

  const cached = workspaceProvidersCache.get(workspace.id)
  if (
    cached &&
    cached.kind === workspace.kind &&
    cached.name === workspace.name &&
    cached.resources === resources
  ) {
    return cached.providers
  }

  const name = workspaceProviderDisplayName(workspace)

  const providers: AIProvider[] = [
    {
      id: workspaceProviderId(workspace.id),
      builtinId: 'ola-cloud',
      name,
      type: 'openai-chat',
      apiKey: '',
      baseUrl: 'https://ola.invalid',
      enabled: true,
      requiresApiKey: false,
      createdAt: 0,
      models: resources.map((resource) => ({
        id: resource.id,
        name: resource.displayName ?? resource.model,
        icon: 'ola-cloud',
        enabled: resource.enabled,
        category: resource?.category,
        supportsVision: resource.supportsVision,
        supportsFunctionCall: resource.supportsFunctionCall,
        managedBy: resource.managedBy,
        requestWeight: resource.requestWeight
      }))
    }
  ]

  workspaceProvidersCache.set(workspace.id, {
    kind: workspace.kind,
    name: workspace.name,
    resources,
    providers
  })
  return providers
}

export interface ResolvedWorkspaceManagedModel {
  providerId: string
  providerName: string
  providerBuiltinId: 'ola-cloud'
  modelId: string | null
  modelName: string
  modelIcon: 'ola-cloud'
}

export function resolveWorkspaceManagedModel(
  providerId?: string | null,
  modelId?: string | null,
  state = useWorkspaceStore.getState()
): ResolvedWorkspaceManagedModel | null {
  const workspaces = state.getWorkspaces()
  const findWorkspace = (workspaceId: string): WorkspaceContext | undefined =>
    workspaces.find((item) => item.id === workspaceId)

  if (providerId && isOlaManagedProviderId(providerId)) {
    const workspaceId = providerId.slice('ola-managed:'.length)
    const workspace = findWorkspace(workspaceId)
    const resources = state.resourcesByWorkspace[workspaceId] ?? EMPTY_RESOURCES
    const resource = modelId
      ? resources.find((item) => item.id === modelId)
      : (resources.find((item) => item.enabled) ?? resources[0])
    const providerName = workspace ? workspaceProviderDisplayName(workspace) : 'Ola Cloud'
    return {
      providerId,
      providerName,
      providerBuiltinId: 'ola-cloud',
      modelId: resource?.id ?? modelId ?? null,
      modelName: resource ? (resource.displayName ?? resource.model) : (modelId ?? providerName),
      modelIcon: 'ola-cloud'
    }
  }

  if (modelId) {
    for (const [workspaceId, resources] of Object.entries(state.resourcesByWorkspace)) {
      const resource = resources.find((item) => item.id === modelId)
      if (!resource) continue
      const workspace = findWorkspace(workspaceId)
      const providerName = workspace ? workspaceProviderDisplayName(workspace) : 'Ola Cloud'
      return {
        providerId: workspaceProviderId(workspaceId),
        providerName,
        providerBuiltinId: 'ola-cloud',
        modelId: resource.id,
        modelName: resource.displayName ?? resource.model,
        modelIcon: 'ola-cloud'
      }
    }
  }

  return null
}

export function managedProviderConfig(
  providerId: string,
  resourceId: string
): ProviderConfig | null {
  if (!isOlaManagedProviderId(providerId)) return null
  const state = useWorkspaceStore.getState()
  const workspaceId = providerId.slice('ola-managed:'.length)
  const resource = state.resourcesByWorkspace[workspaceId]?.find((item) => item.id === resourceId)
  // Never silently replace a revoked model with another provider.
  const available = workspaceId === state.activeWorkspaceId && resource?.enabled === true
  return {
    type: resource?.category === 'image' ? 'openai-images' : 'openai-chat',
    providerId,
    providerBuiltinId: 'ola-cloud',
    model: resourceId,
    category: resource?.category,
    apiKey: '',
    requiresApiKey: false,
    baseUrl: available
      ? `https://ola.invalid/workspaces/${encodeURIComponent(workspaceId)}/resources/${encodeURIComponent(resourceId)}/v1`
      : 'https://ola.invalid/unavailable/v1'
  }
}
