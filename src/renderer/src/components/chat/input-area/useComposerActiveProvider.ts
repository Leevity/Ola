import * as React from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { workspaceModelProviders } from '@renderer/lib/workspace-models'
import { resolveSessionModelSelection } from '@renderer/lib/session-model-resolution'
import type { AIModelConfig, AIProvider } from '@renderer/lib/api/types'
import type { Session } from '@renderer/stores/chat-store'
import type { MainModelSelectionMode } from '@renderer/stores/settings-store'

export interface ComposerActiveProviderInfo {
  apiKey: AIProvider['apiKey']
  requiresApiKey: AIProvider['requiresApiKey']
  type: AIProvider['type']
  models: AIModelConfig[]
  modelId: string
}

interface UseComposerActiveProviderParams {
  modelRoute: 'main' | 'fast'
  isSessionComposer: boolean
  targetSession:
    | Pick<
        Session,
        'id' | 'projectId' | 'pluginId' | 'providerId' | 'modelId' | 'modelSelectionMode'
      >
    | undefined
  channels: Array<{ id: string; providerId?: string | null; model?: string | null }>
  mainModelSelectionMode: MainModelSelectionMode
  autoSelection: { providerId?: string | null; modelId?: string | null } | null
}

export function useComposerActiveProvider({
  modelRoute,
  isSessionComposer,
  targetSession,
  channels,
  mainModelSelectionMode,
  autoSelection
}: UseComposerActiveProviderParams): ComposerActiveProviderInfo | null {
  const workspaceDirectory = useWorkspaceStore(
    useShallow((state) => ({
      activeWorkspaceId: state.activeWorkspaceId,
      olaWorkspaces: state.olaWorkspaces,
      resourcesByWorkspace: state.resourcesByWorkspace,
      modelSelections: state.modelSelections,
      modelSources: state.modelSources
    }))
  )
  const workspaceProviders = React.useMemo(
    () => workspaceModelProviders({ ...useWorkspaceStore.getState(), ...workspaceDirectory }),
    [workspaceDirectory]
  )

  return useProviderStore(
    useShallow((s) => {
      const { providers, activeProviderId, activeModelId } = s
      const scopedProviders = [...providers, ...workspaceProviders]
      const workspaceSelection = useWorkspaceStore
        .getState()
        .getModelSelection(workspaceDirectory.activeWorkspaceId)
      const effectiveActiveProviderId = workspaceSelection?.providerId ?? activeProviderId
      const effectiveActiveModelId = workspaceSelection?.modelId ?? activeModelId
      const fastConfig = modelRoute === 'fast' ? s.getFastProviderConfig() : null
      const session = isSessionComposer ? targetSession : null
      const channel = session?.pluginId
        ? (channels.find((item) => item.id === session.pluginId) ?? null)
        : null
      const selection = session
        ? resolveSessionModelSelection({
            session,
            providers: scopedProviders,
            activeProviderId: effectiveActiveProviderId,
            activeModelId: effectiveActiveModelId,
            globalMode: mainModelSelectionMode,
            channelProviderId: channel?.providerId,
            channelModelId: channel?.model
          })
        : null
      const providerId =
        fastConfig?.providerId ??
        (selection
          ? selection.isAutoModeActive && autoSelection?.providerId
            ? autoSelection.providerId
            : selection.providerId
          : effectiveActiveProviderId)
      const modelId =
        fastConfig?.model ??
        (selection
          ? selection.isAutoModeActive && autoSelection?.modelId
            ? autoSelection.modelId
            : selection.modelId
          : effectiveActiveModelId)
      if (!providerId || !modelId) return null
      const provider = scopedProviders.find((item) => item.id === providerId)
      if (!provider) return null
      const model = provider.models.find((item) => item.id === modelId)
      if (!model) return null
      return {
        apiKey: provider.apiKey,
        requiresApiKey: provider.requiresApiKey,
        type: provider.type,
        models: provider.models,
        modelId
      }
    })
  )
}
