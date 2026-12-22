import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import i18n from '@renderer/locales'
import { awaitPendingSessionCreate, useChatStore } from '@renderer/stores/chat-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import {
  modelExplicitlyRejectsVision,
  modelSupportsVision,
  useProviderStore
} from '@renderer/stores/provider-store'
import { ensureProviderAuthReady } from '@renderer/lib/auth/provider-auth'
import { ensureTokenEncoder } from '@renderer/lib/token-encoder'
import { useAgentStore } from '@renderer/stores/agent-store'
import {
  clearSessionAbortController,
  getSessionAbortController,
  registerSessionAbortController
} from '@renderer/lib/agent/session-run-lifecycle'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSshStore } from '@renderer/stores/ssh-store'
import { toolRegistry } from '@renderer/lib/agent/tool-registry'
import { createRequestTaskToolDefinition } from '@renderer/lib/agent/sub-agents/builtin'
import { createRequestToolDefinitionSnapshot } from '@renderer/lib/agent/task-profile-tool-definitions'
import { buildCacheShapeDebugInfo, calculateCacheReadRatio } from '@renderer/lib/agent/cache-shape'
import { prependTurnContextToLastUserMessage } from '@renderer/lib/agent/turn-context'
import { resolvePromptEnvironmentContext } from '@renderer/lib/agent/system-prompt'
import { subAgentEvents } from '@renderer/lib/agent/sub-agents/events'
import { clearLastTaskInvocation } from '@renderer/lib/agent/sub-agents/create-tool'
import { filterTeamToolDefinitions } from '@renderer/lib/agent/teams/register'
import { useTeamStore } from '@renderer/stores/team-store'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { scenarioAllowsTool } from '../../../../shared/scenario-policy'
import { PLAN_MODE_ALLOWED_TOOLS } from '@renderer/lib/tools/plan-tool'
import { usePlanStore } from '@renderer/stores/plan-store'
import { useTaskStore } from '@renderer/stores/task-store'
import { useGoalStore } from '@renderer/stores/goal-store'
import { generateSessionTitle } from '@renderer/lib/api/generate-title'
import {
  RESPONSES_SESSION_SCOPE_AGENT_MAIN,
  withResponsesSessionScope
} from '@renderer/lib/api/responses-session-policy'
import { resolveSessionModelSelection } from '@renderer/lib/session-model-resolution'
import type { UnifiedMessage, TokenUsage, ContentBlock } from '@renderer/lib/api/types'
import { setRequestTraceInfo } from '@renderer/lib/debug-store'
import {
  QUEUED_IMAGE_ONLY_TEXT,
  VisionInputUnsupportedError,
  type ImageAttachment
} from '@renderer/lib/image-attachments'
import {
  serializeSystemCommand,
  type SystemCommandSnapshot
} from '@renderer/lib/commands/system-command'
import { type AgentEvent, type LoopEndReason } from '@renderer/lib/agent/types'
import { resolveCompressionContextLength } from '@renderer/lib/agent/context-compression'
import { applyRecentVisualContext } from '@renderer/lib/agent/visual-context'
import {
  appendRuntimeContentBlock,
  flushRuntimeForegroundMutations,
  isSessionForeground,
  updateRuntimeMessage
} from '@renderer/lib/agent/session-runtime-router'
import { emitSessionRuntimeSync } from '@renderer/lib/session-runtime-sync'
import { useChannelStore } from '@renderer/stores/channel-store'
import { useAppPluginStore } from '@renderer/stores/app-plugin-store'
import { useRuntimeProjectionStore } from '@renderer/stores/runtime-projection-store'
import { useExtensionStore } from '@renderer/stores/extension-store'
import { withRequestExtensionToolDefinitions } from '@renderer/lib/extensions/extension-tools'
import {
  registerPluginTools,
  unregisterPluginTools,
  isPluginToolsRegistered
} from '@renderer/lib/channel/plugin-tools'
import { useMcpStore } from '@renderer/stores/mcp-store'
import {
  loadLayeredMemorySnapshot,
  type LayeredMemorySnapshot,
  type SessionMemoryScope
} from '@renderer/lib/agent/memory-files'
import { runMemoryAutomationForSession } from '@renderer/lib/agent/memory-automation'
import { resolveDroppedCapabilities } from '@renderer/lib/run-capability-notice'
import { updateAppPluginToolRegistration } from '@renderer/lib/app-plugin'
import {
  extractLatestUserInput,
  shouldAllowToolsForRequest
} from '@renderer/lib/api/auto-model-selector'
import {
  buildChatModePromptContextCacheKey,
  buildChatModeSystemPrompt,
  filterAcpCoordinatorToolDefinitions,
  filterChatModeToolDefinitions,
  sortToolDefinitionsForTaskProfile,
  hasChatModePluginTools
} from '@renderer/lib/chat-mode-tools'
import { IPC } from '@renderer/lib/ipc/channels'
import { resolveAgentMentionDispatch } from '@renderer/lib/select-file-tags'
import { resolveAvailableExternalAcpAgents } from '../../../../shared/acp/config'
import type { AcpOrchestratorCatalogContext } from './system-prompt'
import { ensureDefaultChatWorkingFolder } from '@renderer/lib/chat-working-folder'
import { ensureRequestToolCatalogFresh } from '@renderer/lib/tools/dynamic-tool-catalog'
import { validateGoalObjective } from '@renderer/lib/agent/goal-context'
import { isTsRuntimeAvailable, streamTsRuntimeTextTurn } from '@renderer/lib/ipc/ts-runtime-bridge'
import type { TsRuntimeProjectedEvent } from '@renderer/lib/ipc/ts-runtime-projection'
import {
  diagnoseTsRuntimeProviderOptions,
  explicitTsRuntimeModelSource,
  supportsTsRuntimeReadOnlyTools
} from '@renderer/lib/ipc/ts-runtime-text-eligibility'
import { assessTsRuntimeAgentEligibility } from '@renderer/lib/ipc/ts-runtime-agent-eligibility'
import {
  enqueuePendingSessionMessage,
  flushPendingSessionQueue,
  hasPendingSessionMessages,
  hydratePendingSessionQueue,
  isPendingSessionDispatchPaused,
  MAX_PENDING_SESSION_MESSAGES,
  replaceSessionPendingMessages,
  setPendingSessionDispatchPaused
} from '@renderer/hooks/use-pending-session-queue'
import type { MessageSource, SendMessageOptions } from '@renderer/hooks/send-message-options'
import {
  type ConversationMode,
  mapConversationModeToSendParams
} from '@renderer/lib/conversation-mode'
import {
  buildGoalMessageSystemReminder,
  buildProviderConfigWithRuntimeSettings,
  buildSelectedFileReadContext,
  buildUserMessageContent,
  canAutoGenerateSessionTitle,
  DEFAULT_AGENT_MAX_ITERATIONS,
  dispatchNextQueuedMessage,
  emitHooks,
  ensureChatSessionWorkingFolder,
  ensureRequestContainsExpectedUserMessage,
  ensureSshSessionReadyForRequest,
  extractPluginChatId,
  getTaskProgressSnapshot,
  hasActiveSessionRun,
  hookStartedSessions,
  latestUserMessageContainsImage,
  messageContainsImage,
  QUEUED_MESSAGE_SYSTEM_REMIND,
  requestLikelyRequiresExecute,
  resolveActiveMcpContext,
  ResolvedUserCommand,
  resolveHealthyAutoProvider,
  resolveMainRequestProvider,
  resolveSessionWorkingFolder,
  resolveUserCommand,
  resumeTeamAutoTrigger,
  RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES,
  setGeneratingImagePreviewWithSync,
  setGeneratingImageWithSync,
  setStreamingMessageIdWithSync,
  shouldClearCompletedSessionTasks,
  stopAfterCurrentRequestSessions,
  tryHandleGoalSlashCommand
} from '@renderer/lib/agent/chat-turn-control'
import { workspaceModelProviders } from '@renderer/lib/workspace-models'
import { findPersistedContextLength } from '@renderer/lib/agent/context-usage'
import { clearRequestRetryState, createSubAgentEventBuffer } from '@renderer/hooks/use-run-stream'
import {
  buildPlanRevisionPrompt,
  mergeTokenUsage
} from '../../../../shared/runtime/turn/turn-helpers'
import { runSimpleChat } from './chat-simple-run'
import { reportAgentLoopException, runAgentStreamLoop } from './chat-send/agent-stream-reducer'
import { resolveAgentPromptContext } from './chat-send/build-agent-prompt-context'
import { finalizeAgentTurn } from './chat-send/finalize-agent-turn'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('ChatSendMessage')

export {
  sendImplementPlan,
  sendImplementPlanInNewSession,
  sendPlanRevision
} from './chat-plan-actions'

let lastMcpServersRefreshAt = 0

/**
 * Runs one user turn: preflight, provider resolution, the agent loop and the
 * bookkeeping that follows it. Kept out of useChatActions so the hook stays a
 * thin wiring layer.
 */
export async function sendChatMessage(
  text: string,
  images?: ImageAttachment[],
  source?: MessageSource,
  targetSessionId?: string,
  commandOverride?: SystemCommandSnapshot | null,
  reuseAssistantMessageId?: string,
  options?: SendMessageOptions
): Promise<void> {
  // Context budgets below are computed by sync helpers, so the tokenizer must already
  // be resident before the turn starts.
  await ensureTokenEncoder()

  // Reset auto-trigger counter and unpause when user manually sends a message
  if (source !== 'team') {
    resumeTeamAutoTrigger()
  }

  const chatStore = useChatStore.getState()
  const settings = useSettingsStore.getState()
  const agentStore = useAgentStore.getState()
  const uiStore = useUIStore.getState()

  const providerStore = useProviderStore.getState()

  if (targetSessionId && !chatStore.sessions.some((s) => s.id === targetSessionId)) {
    // Session may have been created externally (e.g. channel auto-reply in main process).
    // Try reloading from DB before giving up.
    log.info(`[sendMessage] Session ${targetSessionId} not in store, reloading from DB...`)
    await useChatStore.getState().loadFromDb()
    const refreshedStore = useChatStore.getState()
    if (!refreshedStore.sessions.some((s) => s.id === targetSessionId)) {
      console.warn(
        `[sendMessage] Session ${targetSessionId} still not found after DB reload, aborting`
      )
      replaceSessionPendingMessages(targetSessionId, [])
      return
    }
  }

  // Resolve the turn's mode once. Renderer conversation modes are a UI contract over the
  // existing appMode/taskProfile/plan fields; they never widen tools or permissions.
  const sendModeParams = options?.conversationMode
    ? mapConversationModeToSendParams(options.conversationMode)
    : null

  // Ensure we have an active session
  let sessionId = targetSessionId ?? chatStore.activeSessionId
  if (!sessionId) {
    const effectiveCreateMode = sendModeParams?.appMode ?? uiStore.mode
    const chatWorkingFolder = await ensureDefaultChatWorkingFolder()
    sessionId = chatStore.createSession(effectiveCreateMode, undefined, {
      ...options,
      preserveProjectless: true,
      workingFolder: chatWorkingFolder,
      ...(sendModeParams?.taskProfile ? { taskProfile: sendModeParams.taskProfile } : {})
    })
  }
  await ensureChatSessionWorkingFolder(sessionId)
  await awaitPendingSessionCreate(sessionId)
  const hookSession = useChatStore.getState().sessions.find((item) => item.id === sessionId)
  if (!hookStartedSessions.has(sessionId)) {
    hookStartedSessions.add(sessionId)
    await emitHooks('sessionStart', {
      sessionId,
      projectPath: hookSession?.workingFolder,
      cancellationKey: sessionId
    }).catch((error) => console.warn('[Hooks] sessionStart failed:', error))
  }
  if (source !== 'continue' && source !== 'team') {
    const promptOutputs = await emitHooks('userPromptSubmit', {
      sessionId,
      projectPath: hookSession?.workingFolder,
      prompt: text,
      cancellationKey: sessionId
    }).catch((error) => {
      console.warn('[Hooks] userPromptSubmit failed:', error)
      return []
    })
    const block = promptOutputs.find((output) => output.block)?.block
    if (block) throw new Error(block.reason)
    for (const output of promptOutputs) {
      if (output.updatedPrompt !== undefined) text = output.updatedPrompt
      if (output.additionalContext) text = `${output.additionalContext}\n\n${text}`
    }
  }
  if (source !== 'continue') {
    // Reset the back-to-back Task dedup guard on every fresh user turn —
    // the guard is only meant to block immediate retries within one loop,
    // not carry over into new user messages.
    clearLastTaskInvocation(sessionId)
  }
  await chatStore.loadRecentSessionMessages(sessionId)

  if (options?.enablePlanMode || options?.conversationMode === 'plan') {
    useUIStore.getState().enterPlanMode(sessionId)
  }

  if (options?.goalObjective === undefined) {
    const goalSlashResult = await tryHandleGoalSlashCommand({
      sessionId,
      text,
      source,
      images,
      commandOverride
    })
    if (goalSlashResult) {
      return
    }
  }

  const inMemoryMessages = chatStore.getSessionMessages(sessionId)
  const existingAssistantMessage =
    source === 'continue' && reuseAssistantMessageId
      ? inMemoryMessages.find(
          (message) => message.id === reuseAssistantMessageId && message.role === 'assistant'
        )
      : undefined

  const resolvedCommand = await resolveUserCommand(text, commandOverride)
  if ('error' in resolvedCommand) {
    toast.error(
      i18n.t('error.commandUnavailable', { ns: 'chat', defaultValue: 'Command unavailable' }),
      {
        description: resolvedCommand.error
      }
    )
    return
  }

  const preflightSession = chatStore.sessions.find((item) => item.id === sessionId)
  const preflightPlanMode =
    Boolean(options?.enablePlanMode) || useUIStore.getState().isPlanModeEnabled(sessionId)
  const preflightConversationMode: ConversationMode | undefined =
    options?.conversationMode ??
    (preflightSession?.mode === 'chat' ? 'chat' : preflightPlanMode ? 'plan' : undefined)
  const agentMentionDispatch = resolveAgentMentionDispatch(text, preflightConversationMode)
  if (agentMentionDispatch.blockedReason === 'chat-readonly') {
    toast.error(
      i18n.t('input.mentionBlockedInChat', {
        ns: 'chat',
        defaultValue:
          'Chat mode is read-only. Switch to Execute, Code, or ACP Orchestrator mode to dispatch @agents.'
      })
    )
    return
  }
  if (agentMentionDispatch.blockedReason === 'plan-acp-forbidden') {
    toast.error(
      i18n.t('input.mentionAcpBlockedInPlan', {
        ns: 'chat',
        defaultValue:
          'Plan mode does not allow external ACP agents to modify the workspace. Switch to ACP Orchestrator, Code, or Execute mode first.'
      })
    )
    return
  }

  await hydratePendingSessionQueue(sessionId)

  const hasActiveRun = hasActiveSessionRun(sessionId)
  const sessionRunStatus = useAgentStore.getState().runningSessions[sessionId]
  const statusIsRunning = sessionRunStatus === 'running' || sessionRunStatus === 'retrying'
  const hasPendingQueue = hasPendingSessionMessages(sessionId)
  const isQueueDispatchPaused = isPendingSessionDispatchPaused(sessionId)

  if (source !== 'continue' && isQueueDispatchPaused && hasPendingQueue && source !== 'queued') {
    const queued = enqueuePendingSessionMessage(sessionId, {
      text: resolvedCommand.command ? resolvedCommand.userText : text,
      images,
      command: resolvedCommand.command,
      source,
      options
    })
    if (queued === null) {
      toast.error(
        i18n.t('error.messageQueueFull', { ns: 'chat', defaultValue: 'Message queue is full' }),
        {
          description: i18n.t('error.messageQueueFullDesc', {
            ns: 'chat',
            count: MAX_PENDING_SESSION_MESSAGES,
            defaultValue: `This conversation can hold up to ${MAX_PENDING_SESSION_MESSAGES} pending messages.`
          })
        }
      )
      return
    }
    await flushPendingSessionQueue(sessionId)
    if (source === undefined) {
      setPendingSessionDispatchPaused(sessionId, false)
      dispatchNextQueuedMessage(sessionId)
    }
    return
  }

  if (source !== 'continue' && isQueueDispatchPaused && source === undefined && !hasPendingQueue) {
    setPendingSessionDispatchPaused(sessionId, false)
  }

  const shouldQueue =
    source !== 'continue' && (hasActiveRun || (statusIsRunning && source !== 'queued'))

  if (shouldQueue) {
    const queued = enqueuePendingSessionMessage(sessionId, {
      text: resolvedCommand.command ? resolvedCommand.userText : text,
      images,
      command: resolvedCommand.command,
      source,
      options
    })
    if (queued === null) {
      toast.error(
        i18n.t('error.messageQueueFull', { ns: 'chat', defaultValue: 'Message queue is full' }),
        {
          description: i18n.t('error.messageQueueFullDesc', {
            ns: 'chat',
            count: MAX_PENDING_SESSION_MESSAGES,
            defaultValue: `This conversation can hold up to ${MAX_PENDING_SESSION_MESSAGES} pending messages.`
          })
        }
      )
    }
    if (queued !== null) await flushPendingSessionQueue(sessionId)
    return
  }

  let preflightIndicatorActive = false
  const clearPreflightIndicator = (): void => {
    if (!preflightIndicatorActive) return
    clearRequestRetryState(sessionId)
    agentStore.setSessionStatus(sessionId, null)
    preflightIndicatorActive = false
  }

  agentStore.setSessionStatus(sessionId, 'running')
  preflightIndicatorActive = true

  try {
    if (
      options?.clearCompletedTasksOnTurnStart &&
      source !== 'continue' &&
      source !== 'team' &&
      shouldClearCompletedSessionTasks(sessionId)
    ) {
      await useTaskStore.getState().deleteSessionTasks(sessionId)
    }

    const pendingReviewPlan =
      source === undefined && !options?.skipPendingPlanRevision
        ? usePlanStore.getState().getPendingReviewPlan(sessionId)
        : undefined
    if (pendingReviewPlan) {
      usePlanStore.getState().rejectPlan(pendingReviewPlan.id)
      usePlanStore.getState().setActivePlan(pendingReviewPlan.id)
      useUIStore.getState().enterPlanMode(sessionId)
    }
    const pendingPlanRevisionContext = pendingReviewPlan
      ? {
          title: pendingReviewPlan.title,
          filePath: pendingReviewPlan.filePath
        }
      : null
    const effectiveResolvedCommand: ResolvedUserCommand = pendingReviewPlan
      ? {
          command: null,
          userText: text.trim(),
          titleInput: text.trim()
        }
      : resolvedCommand

    // A mode picked while idle applies from this turn onward. Replays (continue/team/queued)
    // keep the semantics captured when they were enqueued, so we only align an existing
    // session on an explicit fresh send.
    if (sendModeParams && source !== 'continue' && source !== 'team') {
      const currentSession = useChatStore.getState().sessions.find((s) => s.id === sessionId)
      if (currentSession) {
        if (currentSession.mode !== sendModeParams.appMode) {
          useChatStore.getState().updateSessionMode(sessionId, sendModeParams.appMode)
        }
        if (
          sendModeParams.taskProfile &&
          currentSession.taskProfile !== sendModeParams.taskProfile
        ) {
          useChatStore.getState().updateSessionTaskProfile(sessionId, sendModeParams.taskProfile)
        }
      }
    }

    const resolvedSession = useChatStore.getState().sessions.find((s) => s.id === sessionId)
    const workspaceState = useWorkspaceStore.getState()
    const workspaceSelection = workspaceState.getModelSelection(
      resolvedSession?.workspaceId ?? workspaceState.activeWorkspaceId
    )
    let resolvedSessionMode = resolvedSession?.mode ?? uiStore.mode
    const resolvedChannelMeta = resolvedSession?.pluginId
      ? (useChannelStore.getState().channels.find((item) => item.id === resolvedSession.pluginId) ??
        null)
      : null
    const resolvedSessionModelSelection = resolveSessionModelSelection({
      session: resolvedSession,
      providers: [...providerStore.providers, ...workspaceModelProviders()],
      activeProviderId: workspaceSelection?.providerId ?? providerStore.activeProviderId,
      activeModelId: workspaceSelection?.modelId ?? providerStore.activeModelId,
      globalMode: settings.mainModelSelectionMode,
      channelProviderId: resolvedChannelMeta?.providerId,
      channelModelId: resolvedChannelMeta?.model
    })
    const shouldShowAutoRouting = resolvedSessionModelSelection.isAutoModeActive
    const latestUserInput =
      source === 'continue'
        ? extractLatestUserInput(inMemoryMessages)
        : effectiveResolvedCommand.userText || text
    const latestUserHasImages =
      source === 'continue'
        ? latestUserMessageContainsImage(inMemoryMessages)
        : Boolean(images?.length)
    if (
      resolvedSessionMode === 'chat' &&
      !resolvedSession?.scenarioPolicy &&
      options?.conversationMode !== 'chat' &&
      source !== 'continue' &&
      source !== 'team' &&
      requestLikelyRequiresExecute(latestUserInput)
    ) {
      resolvedSessionMode = 'execute'
      useChatStore.getState().updateSessionMode(sessionId, 'execute')
      if (useChatStore.getState().activeSessionId === sessionId) {
        useUIStore.getState().setMode('execute')
      }
    }
    const requestedToolsAllowed = shouldAllowToolsForRequest({
      latestUserInput,
      mode: resolvedSessionMode,
      isContinue: source === 'continue',
      projectId: resolvedSession?.projectId ?? null
    })
    if (shouldShowAutoRouting) {
      useUIStore.getState().setAutoModelRoutingState(sessionId, 'routing')
    }
    const providerResolution = await resolveMainRequestProvider({
      sessionId,
      latestUserInput,
      mode: resolvedSessionMode,
      allowTools: requestedToolsAllowed,
      isContinue: source === 'continue',
      requiresVision: latestUserHasImages
    })
    const healthyProvider =
      resolvedSessionModelSelection.effectiveMode === 'auto'
        ? await resolveHealthyAutoProvider({
            providerConfig: providerResolution.providerConfig,
            modelConfig: providerResolution.modelConfig,
            requiresVision: latestUserHasImages
          })
        : providerResolution
    const baseProviderConfig = buildProviderConfigWithRuntimeSettings(
      healthyProvider.providerConfig,
      healthyProvider.modelConfig,
      sessionId,
      settings
    )

    useUIStore.getState().setAutoModelSelection(sessionId, providerResolution.autoSelection)
    if (providerResolution.autoSelection?.confidence === 'high') {
      useUIStore
        .getState()
        .setAutoModelHighConfidenceSelection(sessionId, providerResolution.autoSelection)
    }
    if (shouldShowAutoRouting) {
      useUIStore.getState().setAutoModelRoutingState(sessionId, 'idle')
    }

    // Stop before appending a user message or opening an assistant stream. Text-only
    // endpoints may silently drop an image and make the model claim it saw no attachment.
    if (
      latestUserHasImages &&
      !options?.imageEdit &&
      modelExplicitlyRejectsVision(healthyProvider.modelConfig, baseProviderConfig?.type)
    ) {
      clearPreflightIndicator()
      const modelName =
        healthyProvider.modelConfig?.name?.trim() || baseProviderConfig?.model || 'Model'
      toast.error(i18n.t('input.visionUnsupportedTitle', { ns: 'chat' }), {
        description: i18n.t('input.visionUnsupportedDescription', {
          ns: 'chat',
          model: modelName
        }),
        action: {
          label: i18n.t('input.openModelSettings', { ns: 'chat' }),
          onClick: () => uiStore.openSettingsPage('model')
        }
      })
      throw new VisionInputUnsupportedError()
    }

    if (
      !baseProviderConfig ||
      (!baseProviderConfig.apiKey && baseProviderConfig.requiresApiKey !== false)
    ) {
      if (shouldShowAutoRouting) {
        useUIStore.getState().setAutoModelRoutingState(sessionId, 'idle')
      }
      clearPreflightIndicator()
      toast.error(
        i18n.t('error.apiKeyRequired', { ns: 'chat', defaultValue: 'API key required' }),
        {
          description: i18n.t('error.apiKeyRequiredDesc', {
            ns: 'chat',
            defaultValue: 'Please configure an AI provider in Settings'
          }),
          action: {
            label: i18n.t('error.openSettings', { ns: 'chat', defaultValue: 'Open Settings' }),
            onClick: () => uiStore.openSettingsPage('provider')
          }
        }
      )
      return
    }

    if (baseProviderConfig.providerId) {
      const ready = await ensureProviderAuthReady(baseProviderConfig.providerId)
      if (!ready) {
        if (shouldShowAutoRouting) {
          useUIStore.getState().setAutoModelRoutingState(sessionId, 'idle')
        }
        clearPreflightIndicator()
        const provider = providerStore.providers.find(
          (item) => item.id === baseProviderConfig.providerId
        )
        const authHint =
          provider?.authMode === 'oauth'
            ? i18n.t('error.authHintOAuth', {
                ns: 'chat',
                defaultValue: 'Please connect via OAuth in Settings'
              })
            : provider?.authMode === 'channel'
              ? i18n.t('error.authHintChannel', {
                  ns: 'chat',
                  defaultValue: 'Please complete channel login in Settings'
                })
              : i18n.t('error.authHintApiKey', {
                  ns: 'chat',
                  defaultValue: 'Please configure API key in Settings'
                })
        toast.error(
          i18n.t('error.authRequired', { ns: 'chat', defaultValue: 'Authentication required' }),
          {
            description: authHint,
            action: {
              label: i18n.t('error.openSettings', { ns: 'chat', defaultValue: 'Open Settings' }),
              onClick: () => uiStore.openSettingsPage('provider')
            }
          }
        )
        return
      }
    }

    if (options?.imageEdit) {
      if (baseProviderConfig.type !== 'openai-responses') {
        clearPreflightIndicator()
        toast.error(
          i18n.t('error.imageEditUnavailable', {
            ns: 'chat',
            defaultValue: 'Image editing unavailable'
          }),
          {
            description: i18n.t('error.imageEditResponsesOnly', {
              ns: 'chat',
              defaultValue:
                'Responses image editing is only available for OpenAI Responses sessions.'
            })
          }
        )
        return
      }

      if (!images || images.length === 0) {
        clearPreflightIndicator()
        toast.error(
          i18n.t('error.imageEditUnavailable', {
            ns: 'chat',
            defaultValue: 'Image editing unavailable'
          }),
          {
            description: i18n.t('error.imageEditSourceRequired', {
              ns: 'chat',
              defaultValue: 'A source image is required for image editing.'
            })
          }
        )
        return
      }

      const responsesImageGeneration = {
        ...(baseProviderConfig.responsesImageGeneration ?? {})
      }
      delete responsesImageGeneration.inputImageMask

      baseProviderConfig.responsesImageGeneration = {
        ...responsesImageGeneration,
        enabled: true,
        action: 'edit',
        ...(options.imageEdit.maskDataUrl?.trim()
          ? {
              inputImageMask: {
                imageUrl: options.imageEdit.maskDataUrl.trim()
              }
            }
          : {})
      }
    }

    let appliedGoalObjective: string | null = null
    if (options?.goalObjective !== undefined && source !== 'continue') {
      const objective = options.goalObjective.trim()
      const validationError = validateGoalObjective(objective)
      if (validationError) {
        clearPreflightIndicator()
        toast.error(i18n.t('goal.toasts.objectiveInvalid', { ns: 'chat' }), {
          description: validationError
        })
        return
      }

      const result = await useGoalStore.getState().setGoal({
        sessionId,
        objective,
        status: 'active'
      })
      if (!result.success) {
        clearPreflightIndicator()
        toast.error(i18n.t('goal.toasts.createFailed', { ns: 'chat' }), {
          description: result.error
        })
        return
      }
      appliedGoalObjective = objective
    }

    // After a manual abort, stale tail error blocks can break the next request.
    // Tool replay consistency is sanitized later for the request payload only,
    // so visible history is not rewritten when starting a new turn.
    chatStore.sanitizeToolErrorsForResend(sessionId)

    baseProviderConfig.sessionId = sessionId

    const sessionSnapshot = useChatStore.getState().sessions.find((s) => s.id === sessionId)
    const sessionMode = resolvedSessionMode
    // A quoted message is already rendered in the transcript; skip re-inserting it.
    const preRenderedUserMessageId = options?.preRenderedUserMessageId
    const shouldAppendUserMessage = source !== 'continue' && !preRenderedUserMessageId
    const selectedFileReadContext =
      shouldAppendUserMessage && source !== 'team'
        ? await buildSelectedFileReadContext({
            text: effectiveResolvedCommand.userText || text,
            options,
            session: sessionSnapshot
          })
        : {}

    // Add user message (multi-modal when images attached)
    const isQueuedInsertion = source === 'queued'
    let expectedUserRequestMessage: UnifiedMessage | null = null
    if (shouldAppendUserMessage) {
      const textBlocks: Array<Extract<ContentBlock, { type: 'text' }>> = []
      const hasImages = Boolean(images && images.length > 0)
      const textForUserBlock =
        effectiveResolvedCommand.userText ||
        (isQueuedInsertion && hasImages && !effectiveResolvedCommand.command
          ? QUEUED_IMAGE_ONLY_TEXT
          : '')

      if (isQueuedInsertion) {
        textBlocks.push({ type: 'text', text: QUEUED_MESSAGE_SYSTEM_REMIND })
      }

      if (appliedGoalObjective) {
        textBlocks.push({
          type: 'text',
          text: buildGoalMessageSystemReminder(appliedGoalObjective)
        })
      }

      if (selectedFileReadContext.contextText) {
        textBlocks.push({ type: 'text', text: selectedFileReadContext.contextText })
      }

      if (effectiveResolvedCommand.command) {
        textBlocks.push({
          type: 'text',
          text: serializeSystemCommand(effectiveResolvedCommand.command)
        })
      }

      const userMsg: UnifiedMessage = {
        id: nanoid(),
        role: 'user',
        content: buildUserMessageContent(textForUserBlock, images, textBlocks),
        createdAt: Date.now(),
        ...(selectedFileReadContext.meta
          ? { meta: { selectedFileReads: selectedFileReadContext.meta } }
          : {}),
        ...(source && { source })
      }
      expectedUserRequestMessage = userMsg
    }

    // Auto-title: fire-and-forget AI title + icon generation for the first message (skip for team notifications)
    const session = useChatStore.getState().sessions.find((s) => s.id === sessionId)
    if (shouldAppendUserMessage && session && canAutoGenerateSessionTitle(session.title)) {
      const capturedSessionId = sessionId
      setTimeout(() => {
        generateSessionTitle(effectiveResolvedCommand.titleInput, { sessionId: capturedSessionId })
          .then((result) => {
            if (result) {
              const store = useChatStore.getState()
              const latestSession = store.sessions.find((item) => item.id === capturedSessionId)
              if (!latestSession || !canAutoGenerateSessionTitle(latestSession.title)) return
              store.updateSessionTitle(capturedSessionId, result.title)
              store.updateSessionIcon(capturedSessionId, result.icon)
            }
          })
          .catch(() => {
            /* keep default title on failure */
          })
      }, 500)
    }

    // Create assistant placeholder message unless we're continuing on the same assistant bubble
    const assistantMsgId = existingAssistantMessage?.id ?? nanoid()
    const assistantMsgForTurn: UnifiedMessage | null = existingAssistantMessage
      ? null
      : {
          id: assistantMsgId,
          role: 'assistant',
          content: [],
          createdAt: Date.now()
        }

    // Atomic turn start: insert user + assistant messages and set streaming pointer in a single set()
    // to avoid 3 separate store updates causing 3 MessageList re-renders.
    const userMsgForTurn = shouldAppendUserMessage ? (expectedUserRequestMessage ?? null) : null
    if (userMsgForTurn || assistantMsgForTurn) {
      if (userMsgForTurn) chatStore.lockSessionTaskProfile(sessionId)
      chatStore.beginUserTurn(sessionId, userMsgForTurn, assistantMsgForTurn, assistantMsgId)
      if (userMsgForTurn) {
        emitSessionRuntimeSync({ kind: 'add_message', sessionId, message: userMsgForTurn })
      }
      if (assistantMsgForTurn) {
        emitSessionRuntimeSync({ kind: 'add_message', sessionId, message: assistantMsgForTurn })
      }
      emitSessionRuntimeSync({
        kind: 'set_streaming_message',
        sessionId,
        messageId: assistantMsgId
      })
    } else {
      setStreamingMessageIdWithSync(sessionId, assistantMsgId)
    }
    setGeneratingImagePreviewWithSync(assistantMsgId, null)

    const sshPreflightFailure = await ensureSshSessionReadyForRequest(sessionId)
    if (sshPreflightFailure) {
      toast.error(sshPreflightFailure.title, {
        description: sshPreflightFailure.description
      })
      appendRuntimeContentBlock(sessionId, assistantMsgId, {
        type: 'agent_error',
        code: 'runtime_error',
        message: sshPreflightFailure.description,
        errorType: sshPreflightFailure.code
      })
      clearPreflightIndicator()
      setStreamingMessageIdWithSync(sessionId, null)
      dispatchNextQueuedMessage(sessionId)
      return
    }

    const isImageRequest = baseProviderConfig.type === 'openai-images'
    if (isImageRequest) {
      setGeneratingImageWithSync(assistantMsgId, true)
    }

    // Setup abort controller (per-session)
    // If this session already has a running agent, abort it first
    const existingAc = getSessionAbortController(sessionId)
    if (existingAc) existingAc.abort()
    const abortController = new AbortController()
    registerSessionAbortController(sessionId, abortController)

    updateAppPluginToolRegistration()

    const mode = sessionMode
    const activeChannels = useChannelStore.getState().getActiveChannels()
    const needsPluginTools =
      !session?.scenarioPolicy && (activeChannels.length > 0 || !!session?.pluginId)
    if (needsPluginTools && !isPluginToolsRegistered()) {
      registerPluginTools()
    } else if (!needsPluginTools && isPluginToolsRegistered()) {
      unregisterPluginTools()
    }

    const scopedActiveChannels =
      session?.projectId && !session.scenarioPolicy
        ? activeChannels.filter((channel) => channel.projectId === session.projectId)
        : []
    const sessionGoalSnapshot =
      useGoalStore.getState().getGoalBySession(sessionId) ??
      (await useGoalStore.getState().loadGoalForSession(sessionId, true))
    const hasGoalContextForRun =
      !!sessionGoalSnapshot &&
      sessionGoalSnapshot.status !== 'paused' &&
      sessionGoalSnapshot.status !== 'complete'
    if (!session?.scenarioPolicy) {
      let mcpStore = useMcpStore.getState()
      if (mcpStore.servers.length === 0) {
        await mcpStore.loadServers()
        mcpStore = useMcpStore.getState()
      }
      if (
        mcpStore.servers.some((server) => server.enabled) &&
        Date.now() - lastMcpServersRefreshAt > 30_000
      ) {
        lastMcpServersRefreshAt = Date.now()
        // Keep the renderer cache in sync with main-process auto-connects before resolving MCP tools.
        await mcpStore.refreshAllServers()
      }
    }
    const chatMcpContext =
      mode === 'chat' && !session?.scenarioPolicy
        ? resolveActiveMcpContext(session?.projectId ?? null)
        : null
    const taskProfile = session?.taskProfile ?? 'work'
    const requestToolSnapshot = withRequestExtensionToolDefinitions(
      await createRequestToolDefinitionSnapshot({
        taskProfile,
        refreshCatalog: ensureRequestToolCatalogFresh,
        getDefinitions: () => toolRegistry.getStableDefinitions(),
        getTaskDefinition: createRequestTaskToolDefinition
      }),
      session?.projectId ?? null
    )
    // A capability the TS runtime has no Main-owned tool for leaves the run's catalog instead of
    // refusing the conversation, so it must leave the system prompt too — and the assistant
    // message records what the model was not given. Derive the notice from the settings/app-plugin
    // switches as well as the snapshot: registration is asynchronous, so the snapshot alone can
    // miss a switched-on capability and drop it silently (QA 2026-11-06 P1-3).
    const pluginState = useAppPluginStore.getState()
    const droppedCapabilityNames = resolveDroppedCapabilities({
      advancedDrawEnabled: settings.advancedDrawEnabled,
      videoGenerationEnabled: settings.videoGenerationEnabled,
      codeGraphEnabled: pluginState.isCodeGraphToolAvailable(session?.projectId ?? null),
      snapshotToolNames: requestToolSnapshot.map((definition) => definition.name)
    })
    const registeredToolDefs = requestToolSnapshot.filter(
      (definition) => !droppedCapabilityNames.includes(definition.name)
    )
    const scenarioToolDefs = session?.scenarioPolicy
      ? registeredToolDefs.filter((definition) =>
          scenarioAllowsTool(session.scenarioPolicy!, definition.name)
        )
      : registeredToolDefs
    const baseChatModeToolDefs =
      mode === 'chat' &&
      !(providerResolution.modelConfig?.category === 'image' && source !== 'continue')
        ? scenarioToolDefs
        : []
    const chatModeToolDefs = filterChatModeToolDefinitions(baseChatModeToolDefs).filter(
      (definition) =>
        definition.name === 'AskUserQuestion' ||
        toolRegistry.getRegistration(definition.name)?.capability.readOnly === true
    )
    const sessionScope: SessionMemoryScope = session?.pluginId ? 'channel' : 'main'
    const sessionWorkingFolder = resolveSessionWorkingFolder(session)
    const memorySnapshot: LayeredMemorySnapshot =
      session?.scenarioPolicy === 'materials-no-tools'
        ? {
            workspaceId: session.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
            globalDailyMemory: [],
            projectDailyMemory: [],
            version: 0
          }
        : await loadLayeredMemorySnapshot(ipcClient, {
            workspaceId: session?.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
            workingFolder: sessionWorkingFolder,
            sshConnectionId: session?.sshConnectionId,
            scope: sessionScope
          })
    const sshConnection = session?.sshConnectionId
      ? useSshStore
          .getState()
          .connections.find((connection) => connection.id === session.sshConnectionId)
      : undefined
    const environmentContext = resolvePromptEnvironmentContext({
      sshConnectionId: session?.sshConnectionId,
      workingFolder: sessionWorkingFolder,
      sshConnection
    })
    const activeTeam = session?.scenarioPolicy ? null : useTeamStore.getState().activeTeam

    // This is the first tool-capable TS chat slice. The whitelist is kept
    // deliberately narrow: it consists only of Main-owned read tools whose
    // schemas match the legacy Chat catalog. Any plugin, MCP, memory or
    // Unsupported tools are rejected by the TS eligibility gate.
    const tsCompatibleChatTools =
      mode === 'chat' &&
      chatModeToolDefs.length > 0 &&
      !hasGoalContextForRun &&
      !session?.pluginId &&
      scopedActiveChannels.length === 0 &&
      !hasChatModePluginTools(chatModeToolDefs) &&
      !(chatMcpContext?.activeMcps.length ?? 0) &&
      supportsTsRuntimeReadOnlyTools({
        toolNames: chatModeToolDefs.map((tool) => tool.name),
        workingDirectory: sessionWorkingFolder
      })

    if (
      mode === 'chat' &&
      !hasGoalContextForRun &&
      (chatModeToolDefs.length === 0 || tsCompatibleChatTools)
    ) {
      // Chat mode without enabled chat-mode tools: single API call, no tools
      const cachedPromptSnapshot = session?.promptSnapshot
      const chatPromptContextCacheKey = buildChatModePromptContextCacheKey({
        taskProfile: session?.taskProfile,
        language: settings.language,
        userRules: settings.systemPrompt || undefined,
        workingFolder: sessionWorkingFolder,
        environmentContext,
        memorySnapshot,
        sessionScope,
        hasWebSearch: chatModeToolDefs.some(
          (tool) => tool.name === 'WebSearch' || tool.name === 'WebFetch'
        ),
        hasPluginTools: false,
        activeMcps: [],
        activeMcpTools: {}
      })
      const canReusePromptSnapshot =
        !!cachedPromptSnapshot &&
        cachedPromptSnapshot.mode === 'chat' &&
        (cachedPromptSnapshot.projectId ?? null) === (session?.projectId ?? null) &&
        (cachedPromptSnapshot.workingFolder ?? null) === (sessionWorkingFolder ?? null) &&
        (cachedPromptSnapshot.sshConnectionId ?? null) === (session?.sshConnectionId ?? null)

      let chatSystemPrompt = cachedPromptSnapshot?.systemPrompt ?? ''
      if (!canReusePromptSnapshot) {
        chatSystemPrompt = buildChatModeSystemPrompt({
          taskProfile: session?.taskProfile,
          language: settings.language,
          userRules: settings.systemPrompt || undefined,
          workingFolder: sessionWorkingFolder,
          environmentContext,
          memorySnapshot,
          sessionScope,
          hasWebSearch: chatModeToolDefs.some(
            (tool) => tool.name === 'WebSearch' || tool.name === 'WebFetch'
          ),
          hasPluginTools: false,
          activeMcps: [],
          activeMcpTools: {}
        })

        const promptSnapshotCacheShape = buildCacheShapeDebugInfo({
          systemPrompt: chatSystemPrompt,
          tools: [],
          messages: []
        })
        useChatStore.getState().setSessionPromptSnapshot(sessionId, {
          mode: 'chat',
          planMode: false,
          systemPrompt: chatSystemPrompt,
          toolDefs: [],
          projectId: session?.projectId,
          workingFolder: sessionWorkingFolder,
          sshConnectionId: session?.sshConnectionId ?? null,
          contextCacheKey: chatPromptContextCacheKey,
          createdAt: Date.now(),
          systemHash: promptSnapshotCacheShape.systemHash,
          toolsHash: promptSnapshotCacheShape.toolsHash,
          toolCount: promptSnapshotCacheShape.toolCount
        })
      }

      // NOTE: thinkingEnabled is handled below when building the final config
      const chatConfig = withResponsesSessionScope(
        { ...baseProviderConfig, systemPrompt: chatSystemPrompt },
        RESPONSES_SESSION_SCOPE_AGENT_MAIN
      )
      setRequestTraceInfo(assistantMsgId, {
        providerId: chatConfig.providerId,
        providerBuiltinId: chatConfig.providerBuiltinId,
        model: chatConfig.model
      })
      preflightIndicatorActive = false
      clearRequestRetryState(sessionId)
      agentStore.setSessionStatus(sessionId, 'running')
      useRuntimeProjectionStore.getState().begin(sessionId, null, assistantMsgId)
      let simpleChatStatus: 'completed' | 'failed' | 'canceled' = 'completed'
      try {
        simpleChatStatus = await runSimpleChat(
          sessionId,
          assistantMsgId,
          chatConfig,
          abortController.signal,
          {
            includeTrailingAssistantPlaceholder: !!existingAssistantMessage,
            expectedUserMessage: expectedUserRequestMessage,
            ...(options?.conversationMode ? { conversationMode: options.conversationMode } : {}),
            ...(options?.businessTaskId ? { businessTaskId: options.businessTaskId } : {}),
            ...(tsCompatibleChatTools ? { toolDefinitions: chatModeToolDefs } : {})
          }
        )
      } finally {
        clearRequestRetryState(sessionId)
        if (abortController.signal.aborted) simpleChatStatus = 'canceled'
        agentStore.setSessionStatus(sessionId, simpleChatStatus)
        useRuntimeProjectionStore.getState().finish(sessionId, simpleChatStatus)
        clearSessionAbortController(sessionId, abortController)
        stopAfterCurrentRequestSessions.delete(sessionId)
        if (
          sessionScope === 'main' &&
          !session?.scenarioPolicy &&
          !abortController.signal.aborted
        ) {
          void runMemoryAutomationForSession({
            sessionId,
            assistantMessageId: assistantMsgId,
            memorySnapshot,
            source,
            aborted: abortController.signal.aborted
          }).catch((error) => {
            console.warn('[MemoryAutomation] Session run failed:', error)
          })
        }
        if (!isSessionForeground(sessionId)) {
          const sessionTitle =
            useChatStore.getState().sessions.find((item) => item.id === sessionId)?.title ??
            'Background session'
          toast.success('Background session completed', { description: sessionTitle })
        }
        dispatchNextQueuedMessage(sessionId)
      }
    } else {
      // Tool-capable modes: full agent loop
      // Plugin tool registration is resolved before chat-mode tool filtering.
      // Plugin-bound sessions (auto-reply from DingTalk/Feishu/WeChat etc.) must
      // always have plugin tools available, regardless of the per-project "active
      // channels" toggle — otherwise the agent sees `Available channel tools: …`
      // in its user_rules but cannot actually call them. See issue #73.
      const { activeMcps, activeMcpTools } = session?.scenarioPolicy
        ? { activeMcps: [], activeMcpTools: {} }
        : (chatMcpContext ?? resolveActiveMcpContext(session?.projectId ?? null))

      // Filter out team tools when the feature is disabled. Capture after registration changes.
      const allToolDefs = registeredToolDefs
      const finalToolDefs = filterTeamToolDefinitions(
        session?.scenarioPolicy
          ? allToolDefs.filter((definition) =>
              scenarioAllowsTool(session.scenarioPolicy!, definition.name)
            )
          : allToolDefs,
        settings.teamToolsEnabled
      )
      let promptCandidateToolDefs = finalToolDefs

      const isPlanMode = useUIStore.getState().isPlanModeEnabled(sessionId)

      // Image models: disable all tools (image generation doesn't use tools)
      // Exception: allow tools when continuing an existing agent run
      const resolvedModelConfig = healthyProvider.modelConfig
      if (resolvedModelConfig?.category === 'image' && source !== 'continue') {
        promptCandidateToolDefs = []
      }

      promptCandidateToolDefs = sortToolDefinitionsForTaskProfile(
        promptCandidateToolDefs,
        session?.taskProfile ?? 'work'
      )

      const effectiveConversationMode: ConversationMode | undefined =
        options?.conversationMode ?? (isPlanMode ? 'plan' : undefined)

      let acpCatalog: AcpOrchestratorCatalogContext | null = null
      let acpCatalogDigest: string | null = null
      if (effectiveConversationMode === 'acp') {
        const [catalogPayload, subAgentsPayload] = await Promise.all([
          ipcClient.invoke(IPC.ACP_CATALOG_LIST).catch(() => null),
          ipcClient.invoke('agents:list').catch(() => null)
        ])
        const { defaultDelegationBackend, externalAgents } =
          resolveAvailableExternalAcpAgents(catalogPayload)
        const subAgents = Array.isArray(subAgentsPayload)
          ? (subAgentsPayload as Array<{ name?: unknown; description?: unknown }>)
              .filter(
                (item): item is { name: string; description?: string } =>
                  typeof item?.name === 'string'
              )
              .map((item) => ({
                name: item.name,
                ...(typeof item.description === 'string' ? { description: item.description } : {})
              }))
          : []
        acpCatalog = {
          defaultDelegationBackend,
          externalAgents,
          subAgents
        }
        acpCatalogDigest = JSON.stringify({
          defaultDelegationBackend,
          externalAgentIds: externalAgents.map((a) => `${a.id}:${a.permissionMode ?? ''}`).sort(),
          subAgentNames: subAgents.map((s) => s.name).sort()
        })
      }

      const requestCandidateToolDefs = isPlanMode
        ? promptCandidateToolDefs.filter((t) => PLAN_MODE_ALLOWED_TOOLS.has(t.name))
        : promptCandidateToolDefs

      const autoSelectedFastWithoutTools =
        mode !== 'clarify' &&
        providerResolution.autoSelection?.target === 'fast' &&
        providerResolution.autoSelection.toolsAllowed === false &&
        source !== 'continue'
      const promptToolDefs = autoSelectedFastWithoutTools
        ? []
        : effectiveConversationMode === 'acp'
          ? filterAcpCoordinatorToolDefinitions(promptCandidateToolDefs)
          : promptCandidateToolDefs
      const promptAllowsToolContext = !autoSelectedFastWithoutTools
      const requestToolDefs = autoSelectedFastWithoutTools ? [] : requestCandidateToolDefs

      const effectiveToolDefs = requestToolDefs
      const { agentSystemPrompt, imagePluginConfig } = resolveAgentPromptContext({
        sessionId,
        session,
        mode,
        conversationMode: effectiveConversationMode,
        acpCatalog,
        acpCatalogDigest,
        isPlanMode,
        language: settings.language,
        baseSystemPrompt: settings.systemPrompt || '',
        sessionWorkingFolder,
        environmentContext,
        memorySnapshot,
        sessionScope,
        activeTeam,
        scopedActiveChannels,
        activeMcps,
        activeMcpTools,
        promptToolDefs,
        effectiveToolDefs,
        promptAllowsToolContext
      })

      const agentProviderConfig = withResponsesSessionScope(
        {
          ...baseProviderConfig,
          systemPrompt: agentSystemPrompt
        },
        RESPONSES_SESSION_SCOPE_AGENT_MAIN
      )
      setRequestTraceInfo(assistantMsgId, {
        providerId: agentProviderConfig.providerId,
        providerBuiltinId: agentProviderConfig.providerBuiltinId,
        model: agentProviderConfig.model
      })
      let compressionContextLength = resolvedModelConfig?.contextLength
        ? resolveCompressionContextLength(resolvedModelConfig)
        : 0

      agentStore.setRunning(true)
      preflightIndicatorActive = false
      clearRequestRetryState(sessionId)
      agentStore.setSessionStatus(sessionId, 'running')
      useRuntimeProjectionStore.getState().begin(sessionId, null, assistantMsgId)
      agentStore.resetLiveSessionExecution(sessionId)

      // Accumulate usage across all iterations + SubAgent runs
      const accumulatedUsage: TokenUsage = existingAssistantMessage?.usage
        ? { ...existingAssistantMessage.usage }
        : { inputTokens: 0, outputTokens: 0 }
      const loopStartedAt = Date.now()

      // Subscribe to SubAgent events during agent loop
      const subAgentEventBuffer = createSubAgentEventBuffer(sessionId!)
      const unsubSubAgent = subAgentEvents.on(sessionId, (event) => {
        subAgentEventBuffer.handleEvent(event)
        // Accumulate SubAgent token usage into the parent message
        if (event.type === 'sub_agent_end' && event.result?.usage) {
          mergeUsage(accumulatedUsage, event.result.usage)
          updateRuntimeMessage(sessionId!, assistantMsgId, {
            usage: { ...accumulatedUsage }
          })
        }
      })

      // NOTE: Team events are handled by a persistent global subscription
      // in register.ts — not scoped here, because teammate loops outlive the lead's loop.

      // Request notification permission on first agent run
      if (Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {})
      }

      const preRunTaskSnapshot = getTaskProgressSnapshot(sessionId)
      let shouldAutoContinueLongRunning = false
      let loopEndReason: LoopEndReason | null = null
      let runErrorMessage: string | null = null

      try {
        let messagesToSend = await useChatStore.getState().getSessionMessagesForRequest(sessionId, {
          includeTrailingAssistantPlaceholder: !!existingAssistantMessage,
          requestContextMaxMessages: RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES
        })
        messagesToSend = ensureRequestContainsExpectedUserMessage(
          messagesToSend,
          expectedUserRequestMessage
        )
        messagesToSend = await applyRecentVisualContext(messagesToSend, {
          ipc: ipcClient,
          supportsVision: modelSupportsVision(resolvedModelConfig, baseProviderConfig.type)
        })

        if (compressionContextLength <= 0) {
          compressionContextLength = findPersistedContextLength(messagesToSend)
        }
        // Build and inject a runtime reminder into the last user message
        const sessionSnapshot = useChatStore.getState().sessions.find((s) => s.id === sessionId)
        const sessionMode = sessionSnapshot?.mode ?? uiStore.mode
        const shouldInjectContext = sessionMode === 'clarify' || sessionMode === 'execute'

        if (source !== 'continue' && shouldInjectContext && messagesToSend.length > 0) {
          const { buildRuntimeReminder } = await import('@renderer/lib/agent/dynamic-context')
          const runtimeReminder = await buildRuntimeReminder({
            sessionId,
            modelConfig: resolvedModelConfig
          })

          if (runtimeReminder) {
            // Find the last user message and prepend the runtime reminder to its content
            const lastUserIndex = messagesToSend.findLastIndex((m) => m.role === 'user')
            if (lastUserIndex >= 0) {
              const lastUserMsg = messagesToSend[lastUserIndex]
              const contextBlock = { type: 'text' as const, text: runtimeReminder }

              let newContent: ContentBlock[]
              if (typeof lastUserMsg.content === 'string') {
                newContent = [contextBlock, { type: 'text' as const, text: lastUserMsg.content }]
              } else {
                newContent = [contextBlock, ...lastUserMsg.content]
              }

              log.info('[Runtime Reminder] Injecting context into last user message:', {
                messageId: lastUserMsg.id,
                originalContentType: typeof lastUserMsg.content,
                newContentLength: newContent.length,
                contextPreview: runtimeReminder.substring(0, 100)
              })

              messagesToSend = [
                ...messagesToSend.slice(0, lastUserIndex),
                { ...lastUserMsg, content: newContent },
                ...messagesToSend.slice(lastUserIndex + 1)
              ]
            }
          }
        }

        if (pendingPlanRevisionContext && source !== 'continue' && messagesToSend.length > 0) {
          const lastUserIndex = messagesToSend.findLastIndex((message) => message.role === 'user')
          if (lastUserIndex >= 0) {
            const lastUserMsg = messagesToSend[lastUserIndex]
            const revisionPrompt = buildPlanRevisionPrompt(
              pendingPlanRevisionContext.title,
              pendingPlanRevisionContext.filePath,
              effectiveResolvedCommand.userText || text
            )
            const revisionBlock = { type: 'text' as const, text: revisionPrompt }
            const newContent =
              typeof lastUserMsg.content === 'string'
                ? [revisionBlock, { type: 'text' as const, text: lastUserMsg.content }]
                : [revisionBlock, ...lastUserMsg.content]

            messagesToSend = [
              ...messagesToSend.slice(0, lastUserIndex),
              { ...lastUserMsg, content: newContent },
              ...messagesToSend.slice(lastUserIndex + 1)
            ]
          }
        }

        messagesToSend = prependTurnContextToLastUserMessage(messagesToSend, {
          planMode: isPlanMode
        })
        const agentRequestCacheShape = buildCacheShapeDebugInfo({
          systemPrompt: agentSystemPrompt,
          tools: effectiveToolDefs,
          messages: messagesToSend
        })

        const tsAgentModelSource = explicitTsRuntimeModelSource({
          sessionModelSource: session?.modelSource,
          providerId: agentProviderConfig.providerId,
          modelId: agentProviderConfig.model
        })
        const tsAgentWorkspaceId =
          session?.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId
        const imageWorkspaceId = imagePluginConfig?.providerId?.startsWith('ola-managed:')
          ? imagePluginConfig.providerId.slice('ola-managed:'.length)
          : undefined
        const imageWorkspace = imageWorkspaceId
          ? useWorkspaceStore
              .getState()
              .getWorkspaces()
              .find((workspace) => workspace.id === imageWorkspaceId)
          : undefined
        const imageModelSource = imagePluginConfig
          ? explicitTsRuntimeModelSource({
              providerId: imagePluginConfig.providerId,
              modelId: imagePluginConfig.model,
              managedWorkspaceKind:
                imageWorkspace?.kind === 'ola-personal' || imageWorkspace?.kind === 'ola-team'
                  ? imageWorkspace.kind
                  : undefined
            })
          : null
        // Capture the project activation at submit time. The Main-owned
        // runtime resolves extension configuration itself, so neither
        // extension secrets nor mutable Renderer state enter the run.
        const tsAgentExtensionIds = useExtensionStore
          .getState()
          .getActiveExtensionIds(session?.projectId ?? null)
        // Only declarative HTTP extension names are equivalent to the
        // Main-owned runtime adapter. JS extensions deliberately retain
        // JS extensions remain unavailable until the TS isolation contract is complete.
        const tsAgentExtensionToolNames = new Set(
          useExtensionStore
            .getState()
            .extensions.filter(
              (extension) => extension.enabled && tsAgentExtensionIds.includes(extension.id)
            )
            .flatMap((extension) =>
              extension.manifest.tools
                .filter((tool) => tool.kind === 'http')
                .map((tool) => `extension__${extension.id}__${tool.name}`)
            )
        )
        const tsAgentEligibility = assessTsRuntimeAgentEligibility({
          mode,
          messages: messagesToSend,
          provider: agentProviderConfig,
          modelSource: tsAgentModelSource,
          workspaceId: tsAgentWorkspaceId,
          workingDirectory: sessionWorkingFolder,
          toolNames: effectiveToolDefs.map((tool) => tool.name),
          hasPlan: isPlanMode || Boolean(pendingPlanRevisionContext),
          hasGoal: hasGoalContextForRun,
          hasSsh: Boolean(session?.sshConnectionId),
          sshConnectionId: session?.sshConnectionId,
          hasPlugin: Boolean(session?.pluginId),
          hasChannels: scopedActiveChannels.length > 0,
          hasTeam: Boolean(activeTeam),
          hasImages: messagesToSend.some(messageContainsImage),
          extensionToolNames: [...tsAgentExtensionToolNames],
          ...(session?.pluginId && session.externalChatId
            ? {
                channelContext: {
                  pluginId: session.pluginId,
                  chatId: extractPluginChatId(session.externalChatId) ?? session.externalChatId
                }
              }
            : {})
        })
        const useTsAgent =
          !!tsAgentEligibility?.eligible && (await isTsRuntimeAvailable().catch(() => false))

        // The TS eligibility gate is authoritative; unsupported runs fail
        // explicitly instead of entering a removed runtime route.
        const eligibilityReason =
          tsAgentEligibility?.eligible === false
            ? tsAgentEligibility.reason
            : useTsAgent
              ? null
              : 'RUNTIME_UNAVAILABLE'
        const providerOptionIssues =
          eligibilityReason === 'PROVIDER_OPTIONS_NOT_MIGRATED'
            ? diagnoseTsRuntimeProviderOptions(agentProviderConfig)
            : []
        log.info('[ChatActions] Agent execution path', {
          sessionId,
          useTsAgent,
          executionPath: useTsAgent ? 'ts-runtime' : 'unavailable',
          eligibilityReason,
          ...(providerOptionIssues.length ? { providerOptionIssues } : {}),
          providerId: agentProviderConfig.providerId,
          providerBuiltinId: agentProviderConfig.providerBuiltinId,
          model: agentProviderConfig.model,
          providerType: agentProviderConfig.type,
          toolNames: effectiveToolDefs.map((tool) => tool.name),
          droppedCapabilities: droppedCapabilityNames,
          isPlanMode,
          sessionMode: mode,
          hasChannels: promptAllowsToolContext && scopedActiveChannels.length > 0,
          hasMcps: promptAllowsToolContext && activeMcps.length > 0
        })

        if (!useTsAgent) {
          const reason = eligibilityReason ?? 'RUNTIME_UNAVAILABLE'
          if (reason === 'PROVIDER_OPTIONS_NOT_MIGRATED' && providerOptionIssues.length > 0) {
            throw new Error(
              `TS_RUNTIME_AGENT_UNAVAILABLE: ${reason} (${providerOptionIssues.join(', ')})`
            )
          }
          throw new Error(`TS_RUNTIME_AGENT_UNAVAILABLE: ${reason}`)
        }

        setRequestTraceInfo(assistantMsgId, {
          executionPath: useTsAgent ? 'ts-runtime' : 'unavailable'
        })

        // An enabled capability this run could not use is named in the transcript, so a dropped
        // draw or CodeGraph button is not mistaken for the model choosing to ignore it.
        if (droppedCapabilityNames.length) {
          const noticeMessage = useChatStore
            .getState()
            .getSessionMessages(sessionId!)
            .find((message) => message.id === assistantMsgId)
          updateRuntimeMessage(sessionId!, assistantMsgId, {
            meta: {
              ...noticeMessage?.meta,
              capabilityNotice: { toolNames: droppedCapabilityNames }
            }
          })
          // The notice is written before the stream starts; flush it now so a later message
          // reload cannot restore a snapshot without the meta.
          flushRuntimeForegroundMutations()
        }

        if (
          effectiveConversationMode === 'acp' &&
          !effectiveToolDefs.some((tool) => tool.name === 'Task' || tool.name === 'Agent')
        ) {
          throw new Error('ACP_DELEGATION_UNAVAILABLE')
        }
        const loop: AsyncIterable<AgentEvent> | AsyncIterable<TsRuntimeProjectedEvent> =
          useTsAgent && tsAgentEligibility?.eligible && tsAgentModelSource
            ? streamTsRuntimeTextTurn({
                workspaceId: tsAgentWorkspaceId,
                sessionId,
                ...(effectiveConversationMode
                  ? { conversationMode: effectiveConversationMode }
                  : {}),
                ...(options?.businessTaskId ? { businessTaskId: options.businessTaskId } : {}),
                assistantMessageId: assistantMsgId,
                ...(activeTeam
                  ? {
                      teamContext: {
                        teamName: activeTeam.name,
                        memberName: 'lead'
                      }
                    }
                  : {}),
                modelSource: tsAgentModelSource,
                ...(imageModelSource ? { imageModelSource } : {}),
                prompt: agentMentionDispatch.dispatchInstructions
                  ? `${tsAgentEligibility.prompt}\n\n${agentMentionDispatch.dispatchInstructions}`
                  : tsAgentEligibility.prompt,
                ...(tsAgentEligibility.promptImages.length
                  ? { promptImages: tsAgentEligibility.promptImages }
                  : {}),
                ...(tsAgentEligibility.history.length
                  ? { history: tsAgentEligibility.history }
                  : {}),
                modelOptions: tsAgentEligibility.modelOptions,
                ...(sessionWorkingFolder ? { workingDirectory: sessionWorkingFolder } : {}),
                ...(session?.sshConnectionId ? { sshConnectionId: session.sshConnectionId } : {}),
                ...(tsAgentExtensionIds.length ? { extensionIds: tsAgentExtensionIds } : {}),
                toolNames: effectiveToolDefs.map((tool) => tool.name),
                ...(DEFAULT_AGENT_MAX_ITERATIONS > 0
                  ? { maxTurns: DEFAULT_AGENT_MAX_ITERATIONS }
                  : {}),
                onRunIdAssigned: (runId) =>
                  useRuntimeProjectionStore.getState().begin(sessionId, runId, assistantMsgId),
                signal: abortController.signal
              })
            : (() => {
                throw new Error('TS_RUNTIME_AGENT_UNAVAILABLE')
              })()

        const streamResult = await runAgentStreamLoop({
          sessionId,
          session,
          assistantMsgId,
          mode,
          goalText: effectiveResolvedCommand.userText || text,
          sessionWorkingFolder,
          useTsAgent,
          loop,
          abortController,
          agentProviderConfig,
          effectiveToolDefs,
          agentRequestCacheShape,
          compressionContextLength,
          autoSelection: providerResolution.autoSelection,
          accumulatedUsage,
          loopStartedAt,
          preRunTaskSnapshot
        })
        loopEndReason = streamResult.loopEndReason
        runErrorMessage = streamResult.runErrorMessage
        shouldAutoContinueLongRunning = streamResult.shouldAutoContinueLongRunning
      } catch (err) {
        const reported = reportAgentLoopException({
          sessionId,
          assistantMsgId,
          abortController,
          err
        })
        loopEndReason = reported.loopEndReason
        runErrorMessage = reported.runErrorMessage
      } finally {
        finalizeAgentTurn({
          sessionId,
          session,
          assistantMsgId,
          abortController,
          unsubSubAgent,
          subAgentEventBuffer,
          loopEndReason,
          runErrorMessage,
          shouldAutoContinueLongRunning,
          sessionScope,
          memorySnapshot,
          source,
          onAutoContinue: () => {
            void sendChatMessage('', undefined, 'continue', sessionId, null, assistantMsgId)
          }
        })
      }
    }
  } catch (error) {
    clearPreflightIndicator()
    throw error
  }
}

function mergeUsage(target: TokenUsage, incoming: TokenUsage): void {
  mergeTokenUsage(target, incoming, calculateCacheReadRatio)
}
