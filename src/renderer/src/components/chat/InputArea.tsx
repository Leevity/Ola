import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { workspaceModelProviders } from '@renderer/lib/workspace-models'
import * as React from 'react'
import { toast } from 'sonner'
import { FileUp, Sparkles, X } from 'lucide-react'
import { Spinner } from '@renderer/components/ui/spinner'
import {
  modelExplicitlyRejectsVision,
  modelSupportsVision,
  useProviderStore
} from '@renderer/stores/provider-store'
import type { AIModelConfig, MessageRequestModelMeta } from '@renderer/lib/api/types'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import { usePromptRecommendation } from '@renderer/hooks/use-prompt-recommendation'

const PromptTemplatesModal = React.lazy(async () => {
  const mod = await import('./PromptTemplateDialog')
  return { default: mod.PromptTemplatesModal }
})
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useChannelStore } from '@renderer/stores/channel-store'
import {
  getHomeInputDraftKey,
  getProjectInputDraftKey,
  getSessionInputDraftKey,
  type InputDraftValue,
  useInputDraftStore
} from '@renderer/stores/input-draft-store'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import {
  ACCEPTED_IMAGE_TYPES,
  cloneImageAttachments,
  isVisionInputUnsupportedError,
  type ImageAttachment
} from '@renderer/lib/image-attachments'
import {
  deserializeEditorState,
  documentHasFileReferences,
  editorDocumentToPlainText,
  mergeSelectedFiles,
  removeReferenceNode,
  replaceEditorRange,
  serializeEditorDocument,
  type EditorDocumentNode,
  type SelectedFileItem
} from '@renderer/lib/select-file-editor'
import { PendingQueue } from './PendingQueue'
import { FileAwareEditor, type FileAwareEditorHandle } from './FileAwareEditor'
import { usePlanStore } from '@renderer/stores/plan-store'
import { resolveSessionModelSelection } from '@renderer/lib/session-model-resolution'
import { validateGoalObjective } from '@renderer/lib/agent/goal-context'
import {
  clearPendingSessionMessages,
  type SendMessageOptions,
  type ManualCompressionResult
} from '@renderer/hooks/use-chat-actions'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { cn } from '@renderer/lib/utils'
import { resolveProjectMemoryTextFile } from '@renderer/lib/agent/memory-files'
import { isProjectSession, workspaceContextAvailable } from '@renderer/lib/session-scope'
import { GoalSessionBar } from '@renderer/components/goal/GoalSessionControls'
import {
  canRestoreSubmittedDraft,
  defaultRecommendationKeys,
  makePendingComposerModeScope,
  placeholderKeys,
  selectedFileItemToReference,
  summarizeQueuedMessage,
  type ContextCompressionStatus
} from './input-area/input-area-helpers'
import {
  PromptOptimizationDialog,
  usePromptOptimization
} from './input-area/PromptOptimizationDialog'
import {
  AttachedImagesStrip,
  FileMentionPopover,
  FullAccessConfirmDialog,
  ImagePreviewDialog,
  SlashSuggestionPopover
} from './input-area/InputAreaPopovers'
import { InputAreaBanners } from './input-area/InputAreaBanners'
import { InputAreaToolbar } from './input-area/InputAreaToolbar'
import { useInputAreaResize } from './input-area/useInputAreaResize'
import { useInputAreaQueuedMessages } from './input-area/useInputAreaQueuedMessages'
import { useInputAreaSlashAndFiles } from './input-area/useInputAreaSlashAndFiles'
import { useInputAreaAttachments } from './input-area/useInputAreaAttachments'
import { useInputAreaDraftSync } from './input-area/useInputAreaDraftSync'
import { useInputAreaModeControls } from './input-area/useInputAreaModeControls'
import { useInputAreaKeyDown } from './input-area/useInputAreaKeyDown'

interface InputAreaProps {
  sessionId?: string | null
  onSend: (
    text: string,
    images?: ImageAttachment[],
    options?: SendMessageOptions
  ) => void | Promise<void>
  onStop?: () => void
  onSelectFolder?: () => void
  isStreaming?: boolean
  workingFolder?: string
  hideWorkingFolderIndicator?: boolean
  hideWorkingFolderPicker?: boolean
  onCompressContext?: () => ManualCompressionResult | void | Promise<ManualCompressionResult | void>
  disabled?: boolean
  draftKeyOverride?: string | null
  modeProjectId?: string | null
  suppressPendingQueue?: boolean
  hideGoalSessionBar?: boolean
  hideModeSwitch?: boolean
  modelRoute?: 'main' | 'fast'
  readOnlyModel?: MessageRequestModelMeta | null
  attachedFooter?: boolean
  fullWidth?: boolean
}

export function InputArea({
  sessionId,
  onSend,
  onStop,
  onSelectFolder,
  isStreaming = false,
  workingFolder,
  hideWorkingFolderIndicator = false,
  hideWorkingFolderPicker = false,
  onCompressContext,
  disabled = false,
  draftKeyOverride,
  modeProjectId,
  suppressPendingQueue = false,
  hideGoalSessionBar = false,
  hideModeSwitch = false,
  modelRoute = 'main',
  readOnlyModel,
  attachedFooter = false,
  fullWidth = false
}: InputAreaProps): React.JSX.Element {
  const { t } = useTranslation('chat')
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const chatView = useUIStore((s) => s.chatView)
  const isSessionComposer = chatView === 'session' || Boolean(sessionId)
  const isHomeComposer = chatView === 'home' || chatView === 'project'
  const [documentNodes, setDocumentNodes] = React.useState<EditorDocumentNode[]>([])
  const [selectedFiles, setSelectedFiles] = React.useState<SelectedFileItem[]>([])
  const [highlightedFileId, setHighlightedFileId] = React.useState<string | null>(null)
  const [editorSelection, setEditorSelection] = React.useState({ start: 0, end: 0 })
  const text = React.useMemo(
    () => editorDocumentToPlainText(documentNodes, selectedFiles),
    [documentNodes, selectedFiles]
  )
  const finalSerializedText = React.useMemo(
    () => serializeEditorDocument(documentNodes, selectedFiles),
    [documentNodes, selectedFiles]
  )
  const [selectedSkill, setSelectedSkill] = React.useState<string | null>(null)
  const [attachedImages, setAttachedImages] = React.useState<ImageAttachment[]>([])
  const latestDraftRef = React.useRef<InputDraftValue>({
    text: '',
    images: [],
    skill: null,
    selectedFiles: []
  })
  const [previewImage, setPreviewImage] = React.useState<ImageAttachment | null>(null)
  const [pendingImageReads, setPendingImageReads] = React.useState(0)
  const [contextCompressionStatus, setContextCompressionStatus] =
    React.useState<ContextCompressionStatus>('idle')
  const currentLanguage = useSettingsStore((state) => state.language)
  const permissionPolicy = useSettingsStore((state) => state.permissionPolicy)
  const autoApprove = useSettingsStore((state) => state.autoApprove)
  const mainModelSelectionMode = useSettingsStore((state) => state.mainModelSelectionMode)
  const clarifyAutoAcceptRecommended = useSettingsStore(
    (state) => state.clarifyAutoAcceptRecommended
  )
  const editorRef = React.useRef<FileAwareEditorHandle | null>(null)
  const queueFileInputRef = React.useRef<HTMLInputElement>(null)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const draftSaveTimerRef = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const contextCompressionStatusTimerRef = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const contextCompressionPendingRef = React.useRef(false)
  const containerRef = React.useRef<HTMLDivElement>(null)
  const imagePreviewRef = React.useRef<HTMLDivElement>(null)
  const bottomToolbarRef = React.useRef<HTMLDivElement>(null)
  const textRef = React.useRef(text)
  const documentRef = React.useRef(documentNodes)
  const selectedFilesRef = React.useRef(selectedFiles)
  const compositionEndedAtRef = React.useRef(0)
  const isContextCompressing = contextCompressionStatus === 'compressing'

  latestDraftRef.current = {
    text: finalSerializedText,
    images: cloneImageAttachments(attachedImages),
    skill: selectedSkill,
    selectedFiles: selectedFiles.map((file) => ({ ...file }))
  }

  const composerWidthClass = fullWidth
    ? 'mx-auto w-full max-w-none'
    : 'mx-auto w-full max-w-[760px]'

  React.useEffect(() => {
    return () => clearTimeout(contextCompressionStatusTimerRef.current)
  }, [])

  const { inputHeight, autoInputHeight, autoMaxInputHeight, handleDragStart } = useInputAreaResize({
    isSessionComposer,
    rootRef,
    containerRef,
    editorRef,
    imagePreviewRef,
    bottomToolbarRef,
    documentNodes,
    selectedFiles,
    attachedImagesCount: attachedImages.length,
    selectedSkill
  })

  const targetSession = useChatStore(
    useShallow((s) => {
      const targetSessionId = sessionId ?? s.activeSessionId
      const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
      const session = idx !== undefined ? s.sessions[idx] : undefined
      if (!session) return undefined
      return {
        id: session.id,
        projectId: session.projectId,
        pluginId: session.pluginId,
        providerId: session.providerId,
        modelId: session.modelId,
        modelSelectionMode: session.modelSelectionMode
      } as Pick<
        import('@renderer/stores/chat-store').Session,
        'id' | 'projectId' | 'pluginId' | 'providerId' | 'modelId' | 'modelSelectionMode'
      >
    })
  )
  const channels = useChannelStore((s) => s.channels)
  const autoSelection = useUIStore((s) =>
    targetSession ? (s.autoModelSelectionsBySession[targetSession.id] ?? null) : null
  )
  const workspaceDirectory = useWorkspaceStore(
    useShallow((state) => ({
      activeWorkspaceId: state.activeWorkspaceId,
      olaWorkspaces: state.olaWorkspaces,
      resourcesByWorkspace: state.resourcesByWorkspace
    }))
  )
  const workspaceProviders = React.useMemo(
    () => workspaceModelProviders({ ...useWorkspaceStore.getState(), ...workspaceDirectory }),
    [workspaceDirectory]
  )
  const activeProvider = useProviderStore(
    useShallow((s) => {
      const { providers, activeProviderId, activeModelId } = s
      const fastConfig = modelRoute === 'fast' ? s.getFastProviderConfig() : null
      const session = isSessionComposer ? targetSession : null
      const channel = session?.pluginId
        ? (channels.find((item) => item.id === session.pluginId) ?? null)
        : null
      const selection = session
        ? resolveSessionModelSelection({
            session,
            providers,
            activeProviderId,
            activeModelId,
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
          : activeProviderId)
      const modelId =
        fastConfig?.model ??
        (selection
          ? selection.isAutoModeActive && autoSelection?.modelId
            ? autoSelection.modelId
            : selection.modelId
          : activeModelId)
      if (!providerId || !modelId) return null
      const provider = [...providers, ...workspaceProviders].find((item) => item.id === providerId)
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
  const supportsVision = React.useMemo(() => {
    if (!activeProvider) return false
    const model = activeProvider.models.find((m) => m.id === activeProvider.modelId)
    return modelSupportsVision(model, activeProvider.type)
  }, [activeProvider])
  const composerModelCfg = React.useMemo<AIModelConfig | null>(() => {
    if (!activeProvider) return null
    return activeProvider.models.find((m) => m.id === activeProvider.modelId) ?? null
  }, [activeProvider])
  const shouldRejectSelectedModelVisionInput = React.useMemo(() => {
    if (!activeProvider || modelRoute !== 'main') return false
    const inheritsAutoRouting =
      targetSession?.modelSelectionMode !== 'manual' && mainModelSelectionMode === 'auto'
    if (targetSession?.modelSelectionMode === 'auto' || inheritsAutoRouting) return false
    const model = activeProvider.models.find((item) => item.id === activeProvider.modelId)
    return modelExplicitlyRejectsVision(model, activeProvider.type)
  }, [activeProvider, mainModelSelectionMode, modelRoute, targetSession?.modelSelectionMode])
  const webSearchEnabled = useSettingsStore((s) => s.webSearchEnabled)
  const webSearchProvider = useSettingsStore((s) => s.webSearchProvider)
  const [webSearchSecretConfigured, setWebSearchSecretConfigured] = React.useState(false)
  React.useEffect(() => {
    let disposed = false
    const refresh = (): void => {
      void ipcClient
        .invoke(IPC.WEB_SEARCH_SECRET_STATUS)
        .then((status) => {
          if (disposed || !status || typeof status !== 'object') return
          setWebSearchSecretConfigured((status as { configured?: unknown }).configured === true)
        })
        .catch(() => {
          if (!disposed) setWebSearchSecretConfigured(false)
        })
    }
    refresh()
    window.addEventListener('ola:web-search-secret-updated', refresh)
    return () => {
      disposed = true
      window.removeEventListener('ola:web-search-secret-updated', refresh)
    }
  }, [])
  const webSearchRequiresApiKey = [
    'tavily',
    'searxng',
    'exa',
    'exa-mcp',
    'bocha',
    'zhipu'
  ].includes(webSearchProvider)
  const canToggleWebSearch = !webSearchRequiresApiKey || webSearchSecretConfigured
  const toggleWebSearch = React.useCallback(() => {
    const store = useSettingsStore.getState()
    const newEnabled = !store.webSearchEnabled
    useSettingsStore.getState().updateSettings({ webSearchEnabled: newEnabled })
    void import('@renderer/lib/tools').then(({ updateWebSearchToolRegistration }) => {
      updateWebSearchToolRegistration(newEnabled)
    })
  }, [])
  const openSettingsPage = useUIStore((s) => s.openSettingsPage)
  const openFilePreview = useUIStore((s) => s.openFilePreview)
  const mode = useUIStore((s) => s.mode)
  const activeProjectId = useChatStore((s) => {
    const targetSessionId = sessionId ?? s.activeSessionId
    const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
    const targetSession = idx !== undefined ? s.sessions[idx] : undefined
    return targetSession?.projectId ?? s.activeProjectId
  })
  const activeSshConnectionId = useChatStore((s) => {
    const targetSessionId = sessionId ?? s.activeSessionId
    const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
    const targetSession = idx !== undefined ? s.sessions[idx] : undefined
    const projectId = targetSession?.projectId ?? s.activeProjectId
    const activeProject = projectId
      ? s.projects.find((project) => project.id === projectId)
      : undefined
    return targetSession?.sshConnectionId ?? activeProject?.sshConnectionId ?? null
  })
  const showInlineClearConversation = false
  const { activeSessionId, hasMessages, clearSessionMessages } = useChatStore(
    useShallow((s) => {
      const targetSessionId = sessionId ?? s.activeSessionId
      const idx = targetSessionId ? s.sessionsById[targetSessionId] : undefined
      const targetSession = idx !== undefined ? s.sessions[idx] : undefined
      return {
        activeSessionId: targetSessionId,
        hasMessages: (targetSession?.messageCount ?? 0) > 0,
        clearSessionMessages: s.clearSessionMessages
      }
    })
  )
  const getSessionMessages = React.useCallback(
    () => useChatStore.getState().getSessionMessages(activeSessionId ?? ''),
    [activeSessionId]
  )
  const draftSessionId = sessionId ?? (chatView === 'session' ? activeSessionId : null)
  const activeSessionIdRef = React.useRef(activeSessionId)
  React.useEffect(() => {
    activeSessionIdRef.current = activeSessionId
  }, [activeSessionId])
  const projectScoped = isProjectSession({
    chatView,
    session: targetSession,
    activeProjectId,
    workingFolder
  })
  const workspaceReady = workspaceContextAvailable({
    chatView,
    session: targetSession,
    activeProjectId,
    workingFolder
  })
  const permissionMode = autoApprove
    ? 'full-access'
    : permissionPolicy.enabled
      ? 'whitelist'
      : 'default'
  const showPermissionModeControl = true
  const [fullAccessConfirmOpen, setFullAccessConfirmOpen] = React.useState(false)
  const activeDraftKey = React.useMemo(
    () =>
      draftKeyOverride ??
      (draftSessionId
        ? getSessionInputDraftKey(draftSessionId)
        : activeProjectId && mode !== 'chat'
          ? getProjectInputDraftKey(activeProjectId)
          : getHomeInputDraftKey(mode)),
    [activeProjectId, draftKeyOverride, draftSessionId, mode]
  )
  const composerMountedRef = React.useRef(true)
  React.useEffect(() => {
    composerMountedRef.current = true
    return () => {
      composerMountedRef.current = false
    }
  }, [])
  const inputDraftHydrated = useInputDraftStore((s) =>
    activeDraftKey ? Boolean(s.hydratedKeys[activeDraftKey]) : true
  )
  const persistedDraft = useInputDraftStore(
    React.useCallback(
      (state) => (activeDraftKey ? (state.draftsByKey[activeDraftKey] ?? null) : null),
      [activeDraftKey]
    )
  )
  const setPersistedDraft = useInputDraftStore((s) => s.setDraft)
  const removePersistedDraft = useInputDraftStore((s) => s.removeDraft)
  const hydratePersistedDraft = useInputDraftStore((s) => s.hydrateDraft)
  const draftReadyKeyRef = React.useRef<string | null>(null)
  const draftAppliedKeyRef = React.useRef<string | null>(null)
  const restoredDraftNoticeKeysRef = React.useRef(new Set<string>())

  const {
    queuedMessages,
    isQueueDispatchPaused,
    editingQueueItemId,
    editingQueueText,
    setEditingQueueText,
    editingQueueImages,
    queueClearConfirmOpen,
    setQueueClearConfirmOpen,
    startEditQueuedMessage,
    cancelEditQueuedMessage,
    removeQueuedMessage,
    addQueuedImages,
    getPastedImageFiles,
    removeQueuedImage,
    saveQueuedMessage,
    clearQueuedMessagesForActiveSession,
    handleClearQueuedMessages,
    resumeQueuedMessages,
    promoteQueuedMessage,
    quoteQueuedMessage,
    handleQueueEditPaste
  } = useInputAreaQueuedMessages({
    activeSessionId,
    targetSessionId: targetSession?.id,
    suppressPendingQueue,
    isStreaming,
    composerMountedRef,
    activeSessionIdRef,
    setPreviewImage
  })

  const [autoAcceptCountdown, setAutoAcceptCountdown] = React.useState<number | null>(null)
  const [isWorkspaceAgentsMissing, setIsWorkspaceAgentsMissing] = React.useState(false)
  const pendingModeScope = makePendingComposerModeScope(
    activeWorkspaceId,
    activeDraftKey,
    modeProjectId === undefined ? activeProjectId : modeProjectId,
    workingFolder,
    chatView
  )
  const composerScope = JSON.stringify([pendingModeScope, draftSessionId])
  const composerScopeRef = React.useRef({ scope: composerScope, generation: 0 })
  if (composerScopeRef.current.scope !== composerScope) {
    composerScopeRef.current = {
      scope: composerScope,
      generation: composerScopeRef.current.generation + 1
    }
  }
  const draftSnapshotsRef = React.useRef<Record<string, InputDraftValue>>({})
  const pendingSendDraftsRef = React.useRef(new Map<string, object>())

  React.useEffect(() => {
    textRef.current = text
  }, [text])
  React.useEffect(() => {
    documentRef.current = documentNodes
  }, [documentNodes])
  React.useEffect(() => {
    selectedFilesRef.current = selectedFiles
  }, [selectedFiles])

  React.useEffect(() => {
    if (!highlightedFileId) return
    const timer = window.setTimeout(() => {
      setHighlightedFileId((current) => (current === highlightedFileId ? null : current))
    }, 1600)
    return () => window.clearTimeout(timer)
  }, [highlightedFileId])

  const applyEditorStateFromSerializedText = React.useCallback(
    (nextText: string, baseFiles: SelectedFileItem[] = selectedFilesRef.current) => {
      const nextState = deserializeEditorState(nextText, workingFolder, baseFiles)
      setDocumentNodes(nextState.document)
      setSelectedFiles(nextState.selectedFiles)
    },
    [workingFolder]
  )

  const setText = React.useCallback(
    (value: string | ((prev: string) => string)) => {
      const previousText = textRef.current
      const nextText = typeof value === 'function' ? value(previousText) : value
      applyEditorStateFromSerializedText(nextText, selectedFilesRef.current)
    },
    [applyEditorStateFromSerializedText]
  )

  const focusInputAtEnd = React.useCallback(() => {
    editorRef.current?.focusAtEnd()
  }, [])

  const {
    isOptimizing,
    optimizationOptions,
    showOptimizationDialog,
    setShowOptimizationDialog,
    selectedOptionIndex,
    setSelectedOptionIndex,
    contentScrollRef,
    handleOptimizePrompt,
    handleSelectOption,
    handleCancelOptimization
  } = usePromptOptimization({
    text,
    currentLanguage,
    setText,
    focusInputAtEnd
  })

  const hasFileReferences = React.useMemo(() => selectedFiles.length > 0, [selectedFiles])

  const replaceSelectionWithText = React.useCallback(
    (
      replacement: string,
      selection: { start: number; end: number } = editorSelection,
      cursorOffset = 0,
      nextSelectedFiles?: SelectedFileItem[]
    ) => {
      const replacementState = deserializeEditorState(
        replacement,
        workingFolder,
        nextSelectedFiles ?? selectedFilesRef.current
      )
      const candidateFiles = mergeSelectedFiles(
        nextSelectedFiles ?? selectedFilesRef.current,
        replacementState.selectedFiles
      )
      const nextDocument = replaceEditorRange(
        documentRef.current,
        selectedFilesRef.current,
        selection.start,
        selection.end,
        replacementState.document
      )
      const referencedFileIds = new Set(
        nextDocument
          .filter(
            (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
          )
          .map((node) => node.fileId)
      )
      const nextFiles = candidateFiles.filter((file) => referencedFileIds.has(file.id))
      const nextCursor =
        selection.start +
        editorDocumentToPlainText(replacementState.document, candidateFiles).length +
        cursorOffset

      setDocumentNodes(nextDocument)
      setSelectedFiles(nextFiles)
      requestAnimationFrame(() => {
        editorRef.current?.focus()
        editorRef.current?.setSelectionOffsets(nextCursor, nextCursor)
        setEditorSelection({ start: nextCursor, end: nextCursor })
      })
    },
    [editorSelection, workingFolder]
  )

  const shouldRecommendInit = workspaceReady && !activeSshConnectionId && isWorkspaceAgentsMissing
  const recommendationFallback = shouldRecommendInit
    ? t('input.recommendationInitWorkspace')
    : t(defaultRecommendationKeys[mode])
  const shouldAutoAcceptRecommendation =
    mode === 'clarify' && clarifyAutoAcceptRecommended && !disabled && !isOptimizing && !isStreaming
  const getCaretAtEnd = React.useCallback(() => {
    return editorSelection.start === editorSelection.end && editorSelection.end === text.length
  }, [editorSelection.end, editorSelection.start, text.length])
  const hasPendingApproval = useAgentStore((s) => {
    const targetId = draftSessionId ?? activeSessionId
    return targetId ? selectSessionPendingApproval(s, targetId).pendingApprovalCount > 0 : false
  })
  const {
    suggestionText,
    effectivePlaceholder,
    hintKind,
    hintRef,
    acceptSuggestion,
    suppressNextAutoSuggest,
    dismissHint,
    cancelPendingRequest: cancelPromptRecommendation,
    handleFocus: handleRecommendationFocus,
    handleBlur: handleRecommendationBlur,
    handleSelectionChange: handleRecommendationSelectionChange,
    handleCompositionStart: handleRecommendationCompositionStart,
    handleCompositionEnd: handleRecommendationCompositionEnd
  } = usePromptRecommendation({
    mode,
    workspaceId: activeWorkspaceId,
    sessionId: activeSessionId,
    text,
    getRecentMessages: getSessionMessages,
    selectedSkill,
    images: attachedImages,
    hasFileAttachments: selectedFiles.length > 0,
    hasPendingApproval,
    disabled: disabled || isOptimizing,
    isStreaming,
    fallbackSuggestion: recommendationFallback,
    getCaretAtEnd
  })

  const [templateModalOpen, setTemplateModalOpen] = React.useState(false)

  React.useEffect(() => {
    setTemplateModalOpen(false)
  }, [activeWorkspaceId])

  const insertRenderedTemplate = React.useCallback(
    (renderedText: string, insertMode: 'replace' | 'append') => {
      if (!renderedText) return
      const currentPlain = textRef.current
      const prefix =
        insertMode === 'append' && currentPlain.length > 0 && !/\s$/.test(currentPlain) ? '\n' : ''
      const inserted = `${prefix}${renderedText}`
      const nextFullText =
        insertMode === 'append' || currentPlain.length > 0
          ? `${currentPlain}${inserted}`
          : renderedText

      suppressNextAutoSuggest(nextFullText)

      const rangeStart =
        insertMode === 'append' || currentPlain.length > 0 ? currentPlain.length : 0
      const rangeEnd = currentPlain.length
      const nextDocument = replaceEditorRange(
        documentRef.current,
        selectedFilesRef.current,
        rangeStart,
        rangeEnd,
        [
          {
            id: `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            type: 'text',
            text: inserted
          }
        ]
      )
      setDocumentNodes(nextDocument)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [focusInputAtEnd, suppressNextAutoSuggest]
  )

  const {
    activeFileMention,
    fileQuery,
    fileMenuOpen,
    fileSearchResults,
    fileSearchLoading,
    selectedFileSearchIndex,
    setSelectedFileSearchIndex,
    slashQuery,
    slashMenuOpen,
    slashSuggestionsLoading,
    filteredSlashSuggestions,
    selectedSlashIndex,
    setSelectedSlashIndex,
    hotFileHint,
    insertSelectedFile,
    insertSlashCommand,
    insertPluginPrompt,
    applySlashSuggestion
  } = useInputAreaSlashAndFiles({
    rootRef,
    editorRef,
    documentRef,
    selectedFilesRef,
    text,
    editorSelection,
    selectedFiles,
    activeWorkspaceId,
    activeProjectId,
    workingFolder,
    projectScoped,
    disabled,
    isOptimizing,
    setSelectedSkill,
    setDocumentNodes,
    setSelectedFiles,
    applyEditorStateFromSerializedText,
    focusInputAtEnd,
    replaceSelectionWithText
  })

  const hasApiKey = !!activeProvider?.apiKey || activeProvider?.requiresApiKey === false
  const needsWorkingFolder = projectScoped && !workingFolder

  const {
    planMode,
    acpAvailable,
    defaultConversationMode,
    resolvedConversationMode,
    draftConversationMode,
    hasPendingGoalMode,
    goalModeEnabled,
    setPendingGoalMode,
    handlePermissionModeChange,
    handlePlanModeChange,
    handleConversationModeChange,
    handleSetDefaultConversationMode,
    handleGoalModeChange
  } = useInputAreaModeControls({
    activeWorkspaceId,
    draftSessionId,
    pendingModeScope,
    projectScoped,
    persistedDraft,
    disabled,
    isStreaming,
    isOptimizing,
    pendingImageReads,
    hasPendingApproval,
    autoApprove,
    openSettingsPage,
    setFullAccessConfirmOpen,
    focusInputAtEnd
  })

  if (draftConversationMode) latestDraftRef.current.conversationMode = draftConversationMode
  if (activeDraftKey && draftReadyKeyRef.current === activeDraftKey) {
    draftSnapshotsRef.current[activeDraftKey] = latestDraftRef.current
  }

  const pendingReviewPlanId = usePlanStore((s) =>
    draftSessionId ? (s.getPendingReviewPlan(draftSessionId)?.id ?? null) : null
  )

  React.useEffect(() => {
    let cancelled = false

    if (!workspaceReady || activeSshConnectionId) {
      setIsWorkspaceAgentsMissing(false)
      return
    }

    setIsWorkspaceAgentsMissing(false)

    void resolveProjectMemoryTextFile(ipcClient, workingFolder ?? '', 'AGENTS.md').then(
      ({ missingFile }) => {
        if (cancelled) return
        setIsWorkspaceAgentsMissing(missingFile)
      }
    )

    return () => {
      cancelled = true
    }
  }, [activeSshConnectionId, workspaceReady, workingFolder])

  React.useEffect(() => {
    if (
      !shouldAutoAcceptRecommendation ||
      hintKind !== 'inline' ||
      !suggestionText ||
      !text.trim()
    ) {
      setAutoAcceptCountdown(null)
      return
    }

    setAutoAcceptCountdown(8)

    const intervalId = window.setInterval(() => {
      setAutoAcceptCountdown((prev) => {
        if (prev === null) return null
        return prev > 1 ? prev - 1 : 0
      })
    }, 1000)

    const timeoutId = window.setTimeout(() => {
      const acceptedSuggestion = acceptSuggestion()
      if (!acceptedSuggestion) return
      applyEditorStateFromSerializedText(acceptedSuggestion, selectedFiles)
      setAutoAcceptCountdown(null)
      requestAnimationFrame(() => {
        focusInputAtEnd()
        handleRecommendationSelectionChange()
      })
    }, 8000)

    return () => {
      window.clearInterval(intervalId)
      window.clearTimeout(timeoutId)
    }
  }, [
    acceptSuggestion,
    applyEditorStateFromSerializedText,
    focusInputAtEnd,
    handleRecommendationSelectionChange,
    hintKind,
    selectedFiles,
    shouldAutoAcceptRecommendation,
    suggestionText,
    text
  ])

  useInputAreaDraftSync({
    activeDraftKey,
    inputDraftHydrated,
    persistedDraft,
    isHomeComposer,
    isStreaming,
    disabled,
    workingFolder,
    text,
    finalSerializedText,
    attachedImages,
    selectedSkill,
    selectedFiles,
    draftConversationMode,
    rootRef,
    editorRef,
    draftSaveTimerRef,
    draftReadyKeyRef,
    draftAppliedKeyRef,
    restoredDraftNoticeKeysRef,
    draftSnapshotsRef,
    pendingSendDraftsRef,
    hydratePersistedDraft,
    setPersistedDraft,
    removePersistedDraft,
    applyEditorStateFromSerializedText,
    replaceSelectionWithText,
    setAttachedImages,
    setPreviewImage,
    setSelectedSkill,
    setHighlightedFileId,
    setEditorSelection
  })

  const {
    dragging,
    removeImage,
    handleAttachMedia,
    handlePreviewFile,
    handleLocateFileReference,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDropWrapped
  } = useInputAreaAttachments({
    inputDraftHydrated,
    composerMountedRef,
    composerScopeRef,
    editorRef,
    selectedFilesRef,
    editorSelection,
    workingFolder,
    openFilePreview,
    getPastedImageFiles,
    replaceSelectionWithText,
    setAttachedImages,
    setPreviewImage,
    setPendingImageReads,
    setHighlightedFileId
  })

  const handleEditorSelectionChange = React.useCallback(
    (selection: { start: number; end: number }) => {
      setEditorSelection((current) =>
        current.start === selection.start && current.end === selection.end ? current : selection
      )
      handleRecommendationSelectionChange()
    },
    [handleRecommendationSelectionChange]
  )

  const handleRemoveFileReference = React.useCallback((nodeId: string) => {
    const currentDocument = documentRef.current
    const targetNode = currentDocument.find((node) => node.type !== 'text' && node.id === nodeId)
    if (!targetNode) return

    const nextDocument = removeReferenceNode(currentDocument, nodeId, selectedFilesRef.current)
    const nextFiles =
      targetNode.type === 'file' && !documentHasFileReferences(nextDocument, targetNode.fileId)
        ? selectedFilesRef.current.filter((file) => file.id !== targetNode.fileId)
        : selectedFilesRef.current

    setDocumentNodes(nextDocument)
    setSelectedFiles(nextFiles)
  }, [])

  const handleEditorDocumentChange = React.useCallback((nextDocument: EditorDocumentNode[]) => {
    const referencedFileIds = new Set(
      nextDocument
        .filter(
          (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
        )
        .map((node) => node.fileId)
    )
    setDocumentNodes(nextDocument)
    setSelectedFiles((currentFiles) =>
      currentFiles.filter((file) => referencedFileIds.has(file.id))
    )
  }, [])

  const getLiveEditorState = React.useCallback(() => {
    const liveDocument = editorRef.current?.getDocumentSnapshot() ?? documentRef.current
    const referencedFileIds = new Set(
      liveDocument
        .filter(
          (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
        )
        .map((node) => node.fileId)
    )
    const liveSelectedFiles = selectedFilesRef.current.filter((file) =>
      referencedFileIds.has(file.id)
    )

    return {
      plainText: editorDocumentToPlainText(liveDocument, liveSelectedFiles),
      serializedText: serializeEditorDocument(liveDocument, liveSelectedFiles),
      promptText: serializeEditorDocument(liveDocument, liveSelectedFiles, {
        expandPluginPrompts: true
      }),
      selectedFiles: liveSelectedFiles
    }
  }, [])

  const resetComposer = React.useCallback((): void => {
    clearTimeout(draftSaveTimerRef.current)
    latestDraftRef.current = { text: '', images: [], skill: null, selectedFiles: [] }
    if (activeDraftKey) draftSnapshotsRef.current[activeDraftKey] = latestDraftRef.current

    setDocumentNodes([])
    setSelectedFiles([])
    setHighlightedFileId(null)
    setEditorSelection({ start: 0, end: 0 })
    setAttachedImages([])
    setPreviewImage(null)
    setSelectedSkill(null)
    requestAnimationFrame(() => {
      editorRef.current?.setSelectionOffsets(0, 0)
    })
  }, [activeDraftKey])

  const handleSend = React.useCallback((): void => {
    const liveEditorState = getLiveEditorState()
    const promptText = liveEditorState.promptText.trim()
    if (!promptText && attachedImages.length === 0) return
    if (disabled || !inputDraftHydrated || needsWorkingFolder || pendingImageReads > 0) return

    if (attachedImages.length > 0 && shouldRejectSelectedModelVisionInput) {
      const modelName = composerModelCfg?.name?.trim() || activeProvider?.modelId || 'Model'
      toast.error(t('input.visionUnsupportedTitle'), {
        description: t('input.visionUnsupportedDescription', { model: modelName }),
        action: {
          label: t('input.openModelSettings'),
          onClick: () => openSettingsPage('model')
        }
      })
      return
    }

    let goalObjective: string | undefined
    if (hasPendingGoalMode && promptText) {
      const validation = validateGoalObjective(promptText)
      if (validation) {
        toast.error(t('goal.toasts.objectiveInvalid'), { description: validation })
        return
      }
      goalObjective = promptText
    }

    cancelPromptRecommendation()

    const hasLeadingSlashCommand = liveEditorState.plainText.trimStart().startsWith('/')
    const message =
      selectedSkill && !hasLeadingSlashCommand
        ? `[Skill: ${selectedSkill}]\n${promptText}`
        : promptText
    const sendOptions: SendMessageOptions = {
      clearCompletedTasksOnTurnStart: true,
      enablePlanMode: planMode || undefined,
      conversationMode: resolvedConversationMode.mode
    }
    const selectedFileReferences = liveEditorState.selectedFiles.map(selectedFileItemToReference)
    if (selectedFileReferences.length > 0) {
      sendOptions.selectedFileReferences = selectedFileReferences
    }
    if (goalObjective) {
      sendOptions.goalObjective = goalObjective
    }

    const submittedDraft: InputDraftValue = {
      ...latestDraftRef.current,
      text: liveEditorState.serializedText,
      selectedFiles: liveEditorState.selectedFiles.map((file) => ({ ...file }))
    }
    const submittedScope = composerScopeRef.current
    let sendResult: void | Promise<void>
    try {
      sendResult = onSend(
        message,
        attachedImages.length > 0 ? attachedImages : undefined,
        sendOptions
      )
    } catch (error) {
      console.error('[InputDrafts] send failed; retaining draft:', error)
      toast.error(t('input.sendFailedDraftRetained'))
      return
    }

    const sendToken = {}
    if (activeDraftKey) {
      pendingSendDraftsRef.current.set(activeDraftKey, sendToken)
      void setPersistedDraft(activeDraftKey, submittedDraft).catch((error) => {
        console.warn('[InputDrafts] failed to preserve submitted draft:', error)
      })
    }
    resetComposer()
    if (goalObjective) {
      setPendingGoalMode(false)
    }

    void Promise.resolve(sendResult)
      .then(() => {
        if (!activeDraftKey || pendingSendDraftsRef.current.get(activeDraftKey) !== sendToken)
          return
        pendingSendDraftsRef.current.delete(activeDraftKey)
        if (
          canRestoreSubmittedDraft(
            composerMountedRef.current,
            composerScopeRef.current,
            submittedScope,
            latestDraftRef.current
          )
        ) {
          void removePersistedDraft(activeDraftKey).catch((error) => {
            console.warn('[InputDrafts] delete after send failed:', error)
          })
        }
      })
      .catch((error) => {
        console.error('[InputDrafts] send failed; restoring draft:', error)
        const isCurrentSend =
          !activeDraftKey || pendingSendDraftsRef.current.get(activeDraftKey) === sendToken
        if (activeDraftKey && isCurrentSend) pendingSendDraftsRef.current.delete(activeDraftKey)
        if (
          isCurrentSend &&
          canRestoreSubmittedDraft(
            composerMountedRef.current,
            composerScopeRef.current,
            submittedScope,
            latestDraftRef.current
          )
        ) {
          applyEditorStateFromSerializedText(submittedDraft.text, submittedDraft.selectedFiles)
          setAttachedImages(cloneImageAttachments(submittedDraft.images))
          setSelectedSkill(submittedDraft.skill)
        }
        if (!isVisionInputUnsupportedError(error)) {
          toast.error(t('input.sendFailedDraftRetained'))
        }
      })
  }, [
    activeDraftKey,
    applyEditorStateFromSerializedText,
    getLiveEditorState,
    attachedImages,
    disabled,
    inputDraftHydrated,
    needsWorkingFolder,
    pendingImageReads,
    shouldRejectSelectedModelVisionInput,
    composerModelCfg?.name,
    activeProvider?.modelId,
    openSettingsPage,
    hasPendingGoalMode,
    cancelPromptRecommendation,
    selectedSkill,
    onSend,
    planMode,
    resolvedConversationMode.mode,
    resetComposer,
    setPendingGoalMode,
    removePersistedDraft,
    setPersistedDraft,
    t
  ])

  const handleKeyDown = useInputAreaKeyDown({
    compositionEndedAtRef,
    editorRef,
    isOptimizing,
    fileMenuOpen,
    slashMenuOpen,
    hotFileHint,
    hintRef,
    fileSearchResults,
    selectedFileSearchIndex,
    setSelectedFileSearchIndex,
    filteredSlashSuggestions,
    selectedSlashIndex,
    setSelectedSlashIndex,
    activeFileMention,
    insertSelectedFile,
    applySlashSuggestion,
    dismissHint,
    acceptSuggestion,
    applyEditorStateFromSerializedText,
    selectedFiles,
    focusInputAtEnd,
    handleRecommendationSelectionChange,
    setEditorSelection,
    handleSend
  })

  const handleCompressContext = React.useCallback(() => {
    if (!onCompressContext || contextCompressionPendingRef.current) return

    contextCompressionPendingRef.current = true
    clearTimeout(contextCompressionStatusTimerRef.current)
    setContextCompressionStatus('compressing')
    void Promise.resolve()
      .then(() => onCompressContext())
      .then((result) => {
        setContextCompressionStatus(result ?? 'compressed')
      })
      .catch((error) => {
        console.error('[InputArea] Context compression failed', error)
        setContextCompressionStatus('failed')
      })
      .finally(() => {
        contextCompressionPendingRef.current = false
        contextCompressionStatusTimerRef.current = setTimeout(() => {
          setContextCompressionStatus('idle')
        }, 3200)
      })
  }, [onCompressContext])

  const composerVariant = isSessionComposer ? 'session' : 'project'
  const canSend =
    (Boolean(finalSerializedText.trim()) || attachedImages.length > 0) &&
    !disabled &&
    inputDraftHydrated &&
    !needsWorkingFolder &&
    pendingImageReads === 0 &&
    !isOptimizing

  const handleClearConversation = React.useCallback(async () => {
    if (!activeSessionId) return
    if (!(await clearSessionMessages(activeSessionId))) return
    clearPendingSessionMessages(activeSessionId)
  }, [activeSessionId, clearSessionMessages])

  const handleVoiceTranscript = React.useCallback(
    (transcript: string, autoSend: boolean) => {
      const cleaned = transcript.trim()
      if (!cleaned) return
      if (autoSend && !isStreaming && !disabled && inputDraftHydrated && !needsWorkingFolder) {
        const liveState = getLiveEditorState()
        const existing = liveState.promptText.trim()
        const combined = existing
          ? /\s$/.test(existing)
            ? `${existing}${cleaned}`
            : `${existing} ${cleaned}`
          : cleaned
        onSend(combined, undefined, {
          clearCompletedTasksOnTurnStart: true,
          enablePlanMode: planMode || undefined,
          conversationMode: resolvedConversationMode.mode
        })
        if (existing) {
          resetComposer()
        }
        return
      }
      const current = textRef.current
      const separator = current.length > 0 && !/\s$/.test(current) ? ' ' : ''
      applyEditorStateFromSerializedText(
        `${current}${separator}${cleaned}`,
        selectedFilesRef.current
      )
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [
      applyEditorStateFromSerializedText,
      disabled,
      focusInputAtEnd,
      getLiveEditorState,
      inputDraftHydrated,
      isStreaming,
      needsWorkingFolder,
      onSend,
      planMode,
      resetComposer,
      resolvedConversationMode.mode
    ]
  )

  return (
    <div
      ref={rootRef}
      data-tour="composer"
      className={cn(
        'pending-session-composer-root max-h-[50vh] shrink-0 overflow-y-auto px-4 py-3',
        attachedFooter ? 'pb-0' : 'pb-4'
      )}
    >
      <InputAreaBanners
        composerWidthClass={composerWidthClass}
        hasApiKey={hasApiKey}
        needsWorkingFolder={needsWorkingFolder}
        mode={mode}
        planMode={planMode}
        projectScoped={projectScoped}
        workingFolder={workingFolder}
        hideWorkingFolderIndicator={hideWorkingFolderIndicator}
        hasPendingGoalMode={hasPendingGoalMode}
        onOpenProviderSettings={() => openSettingsPage('provider')}
        onSelectFolder={onSelectFolder}
        onExitPlanMode={() => handlePlanModeChange(false)}
      />

      <PendingQueue
        items={queuedMessages}
        isDispatchPaused={isQueueDispatchPaused}
        isStreaming={isStreaming}
        composerWidthClass={composerWidthClass}
        editingQueueItemId={editingQueueItemId}
        editingQueueText={editingQueueText}
        editingQueueImages={editingQueueImages}
        supportsVision={supportsVision}
        clearConfirmOpen={queueClearConfirmOpen}
        onClearConfirmOpenChange={setQueueClearConfirmOpen}
        onStartEdit={startEditQueuedMessage}
        onChangeEditText={setEditingQueueText}
        onSaveEdit={saveQueuedMessage}
        onCancelEdit={cancelEditQueuedMessage}
        onPasteEditImages={handleQueueEditPaste}
        onOpenAttachImages={() => queueFileInputRef.current?.click()}
        onPreviewImage={setPreviewImage}
        onRemoveEditImage={removeQueuedImage}
        onPromote={promoteQueuedMessage}
        onQuote={quoteQueuedMessage}
        onRemove={removeQueuedMessage}
        onResume={resumeQueuedMessages}
        onRequestClearAll={handleClearQueuedMessages}
        onConfirmClearAll={clearQueuedMessagesForActiveSession}
        summarizeText={summarizeQueuedMessage}
      />

      {!hideGoalSessionBar && draftSessionId && (
        <GoalSessionBar
          sessionId={draftSessionId}
          className={cn('mb-2', fullWidth && 'max-w-none')}
        />
      )}

      <div className={composerWidthClass}>
        <div
          ref={containerRef}
          className={cn(
            'composer-shell relative flex flex-col transition-[box-shadow,border-color] duration-200',
            fileMenuOpen || slashMenuOpen ? 'overflow-visible' : 'overflow-hidden',
            attachedFooter && 'composer-shell--attached-footer',
            dragging && 'ring-2 ring-primary/50'
          )}
          data-composer-variant={composerVariant}
          style={
            inputHeight !== null
              ? { height: inputHeight }
              : { height: autoInputHeight, maxHeight: autoMaxInputHeight }
          }
        >
          {isSessionComposer && (
            <div
              className="composer-drag-handle flex h-3 cursor-row-resize items-center justify-center"
              onMouseDown={handleDragStart}
            >
              <div className="composer-drag-grip h-1 w-11 rounded-full" />
            </div>
          )}
          {selectedSkill && (
            <div className="shrink-0 px-3 pt-3 pb-0">
              <span className="composer-skill-tag inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                <Sparkles className="size-3" />
                {selectedSkill}
                <button
                  type="button"
                  className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-black/5 dark:hover:bg-white/10"
                  onClick={() => setSelectedSkill(null)}
                >
                  <X className="size-3" />
                </button>
              </span>
            </div>
          )}

          <AttachedImagesStrip
            images={attachedImages}
            imagePreviewRef={imagePreviewRef}
            onPreviewImage={setPreviewImage}
            onRemoveImage={removeImage}
          />

          <ImagePreviewDialog previewImage={previewImage} onClose={() => setPreviewImage(null)} />

          {isOptimizing && (
            <div className="shrink-0 px-3 pt-3 pb-1">
              <div className="composer-panel rounded-[14px] px-3 py-2">
                <div className="flex items-center gap-2 text-[var(--composer-chip-text)]">
                  <Spinner className="size-3.5" />
                  <span className="text-xs font-semibold">
                    {t('input.optimizing', { defaultValue: 'Optimizing your prompt...' })}
                  </span>
                </div>
              </div>
            </div>
          )}

          <PromptOptimizationDialog
            open={showOptimizationDialog}
            onOpenChange={setShowOptimizationDialog}
            options={optimizationOptions}
            selectedOptionIndex={selectedOptionIndex}
            onSelectOptionIndex={setSelectedOptionIndex}
            contentScrollRef={contentScrollRef}
            onCancel={handleCancelOptimization}
            onConfirm={handleSelectOption}
          />

          <div
            className={cn(
              'composer-editor-region relative flex min-h-0 flex-1 flex-col px-3',
              selectedSkill || attachedImages.length > 0 ? 'pt-1.5' : 'pt-3'
            )}
            onDrop={handleDropWrapped}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
          >
            {dragging && (
              <div className="composer-drop-overlay absolute inset-0 z-10 flex items-center justify-center pointer-events-none">
                <span className="flex items-center gap-1.5 text-xs text-primary/70 font-medium">
                  <FileUp className="size-3.5" />
                  {supportsVision ? t('input.dropImages') : t('input.dropFiles')}
                </span>
              </div>
            )}
            <div className="relative flex-1 min-h-0 overflow-visible">
              {shouldAutoAcceptRecommendation &&
                hintKind === 'inline' &&
                autoAcceptCountdown !== null &&
                suggestionText &&
                !hasFileReferences && (
                  <div className="pointer-events-none absolute right-2 top-2 z-20 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                    {autoAcceptCountdown}s
                  </div>
                )}
              <FileAwareEditor
                ref={editorRef}
                document={documentNodes}
                files={selectedFiles}
                disabled={disabled || isOptimizing || !inputDraftHydrated}
                placeholder={
                  pendingReviewPlanId
                    ? t('input.placeholderPlanReview', {
                        defaultValue:
                          'Enter suggestions for this plan, or click the card above to implement it...'
                      })
                    : hasPendingGoalMode
                      ? t('input.placeholderPendingGoal', {
                          defaultValue: 'Describe the goal to pursue...'
                        })
                      : (effectivePlaceholder ??
                        (shouldRecommendInit
                          ? t('input.placeholderInitWorkspace')
                          : t(placeholderKeys[mode] ?? 'input.placeholder')))
                }
                suggestionText={suggestionText}
                showSuggestion={Boolean(
                  suggestionText &&
                    ((hintKind === 'next' && text.length === 0) || text.length > 0) &&
                    !hasFileReferences &&
                    !activeFileMention &&
                    !slashMenuOpen &&
                    !hotFileHint.candidate
                )}
                highlightedFileId={highlightedFileId}
                onDocumentChange={handleEditorDocumentChange}
                onSelectionChange={handleEditorSelectionChange}
                onFocus={() => {
                  hotFileHint.onFocus()
                  handleRecommendationFocus()
                }}
                onBlur={() => {
                  hotFileHint.onBlur()
                  handleRecommendationBlur()
                }}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                onCompositionStart={() => {
                  compositionEndedAtRef.current = Number.POSITIVE_INFINITY
                  hotFileHint.onCompositionStart()
                  handleRecommendationCompositionStart()
                }}
                onCompositionEnd={() => {
                  compositionEndedAtRef.current = performance.now()
                  hotFileHint.onCompositionEnd()
                  handleRecommendationCompositionEnd()
                }}
                onReferencePreview={handlePreviewFile}
                onReferenceLocate={handleLocateFileReference}
                onReferenceDelete={handleRemoveFileReference}
                className="h-full w-full"
              />
              {hotFileHint.candidate ? (
                <div
                  data-hot-file-hint="true"
                  className="pointer-events-none mt-1 flex items-center gap-1.5 text-[12px] leading-[18px] text-(--desk-muted)"
                >
                  <span className="rounded-[4px] border border-(--desk-line) bg-(--desk-shell) px-1.5 py-0.5 text-[11px] font-medium text-(--desk-ink)">
                    {t('hotFile.localSource', { ns: 'layout', defaultValue: 'Local file' })}
                  </span>
                  <span className="truncate font-mono text-[11px]">
                    {hotFileHint.candidate.file.relativePath}
                  </span>
                  <span className="ml-auto shrink-0 text-[11px]">
                    {t('hotFile.tabHint', { ns: 'layout', defaultValue: 'Tab to reference' })}
                  </span>
                </div>
              ) : null}
              {fileMenuOpen && (
                <FileMentionPopover
                  fileQuery={fileQuery}
                  workingFolder={workingFolder}
                  fileSearchLoading={fileSearchLoading}
                  fileSearchResults={fileSearchResults}
                  selectedFileSearchIndex={selectedFileSearchIndex}
                  onSelectFolder={onSelectFolder}
                  onSelectFile={insertSelectedFile}
                />
              )}
              {slashMenuOpen && (
                <SlashSuggestionPopover
                  slashQuery={slashQuery}
                  loading={slashSuggestionsLoading}
                  suggestions={filteredSlashSuggestions}
                  selectedIndex={selectedSlashIndex}
                  onSelectSuggestion={applySlashSuggestion}
                />
              )}
            </div>
          </div>

          <input
            ref={queueFileInputRef}
            type="file"
            accept={ACCEPTED_IMAGE_TYPES.join(',')}
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) {
                void addQueuedImages(Array.from(e.target.files))
              }
              e.target.value = ''
            }}
          />

          {templateModalOpen ? (
            <React.Suspense fallback={null}>
              <PromptTemplatesModal
                open={templateModalOpen}
                onOpenChange={setTemplateModalOpen}
                workspaceId={activeWorkspaceId}
                hasExistingDraft={text.trim().length > 0 || hasFileReferences}
                onInsertTemplate={insertRenderedTemplate}
              />
            </React.Suspense>
          ) : null}

          <FullAccessConfirmDialog
            open={fullAccessConfirmOpen}
            onOpenChange={setFullAccessConfirmOpen}
          />

          <InputAreaToolbar
            bottomToolbarRef={bottomToolbarRef}
            composerVariant={composerVariant}
            hideModeSwitch={hideModeSwitch}
            resolvedConversationMode={resolvedConversationMode}
            isStreaming={isStreaming}
            hasPendingApproval={hasPendingApproval}
            acpAvailable={acpAvailable}
            defaultConversationMode={defaultConversationMode}
            onSelectConversationMode={handleConversationModeChange}
            onSetDefaultConversationMode={handleSetDefaultConversationMode}
            showPermissionModeControl={showPermissionModeControl}
            permissionMode={permissionMode}
            onPermissionModeChange={handlePermissionModeChange}
            onOpenPermissionSettings={() => openSettingsPage('permission')}
            onSelectSkill={(name) => {
              setSelectedSkill(name)
              editorRef.current?.focus()
            }}
            onSelectCommand={insertSlashCommand}
            onSelectPlugin={insertPluginPrompt}
            onAttachMedia={() => void handleAttachMedia()}
            disabled={disabled}
            inputDraftHydrated={inputDraftHydrated}
            activeProjectId={activeProjectId}
            planMode={planMode}
            goalModeEnabled={goalModeEnabled}
            projectScoped={projectScoped}
            workingFolder={workingFolder}
            isOptimizing={isOptimizing}
            pendingImageReads={pendingImageReads}
            onPlanModeChange={handlePlanModeChange}
            onGoalModeChange={handleGoalModeChange}
            canToggleWebSearch={canToggleWebSearch}
            webSearchEnabled={webSearchEnabled}
            onToggleWebSearch={toggleWebSearch}
            onSelectFolder={onSelectFolder}
            hideWorkingFolderPicker={hideWorkingFolderPicker}
            onOpenTemplates={() => setTemplateModalOpen(true)}
            readOnlyModel={readOnlyModel}
            modelRoute={modelRoute}
            draftSessionId={draftSessionId}
            onCompressContext={onCompressContext ? handleCompressContext : undefined}
            isContextCompressing={isContextCompressing}
            showInlineClearConversation={showInlineClearConversation}
            hasMessages={hasMessages}
            queuedMessagesCount={queuedMessages.length}
            onClearConversation={handleClearConversation}
            text={text}
            onOptimizePrompt={handleOptimizePrompt}
            canSend={canSend}
            onSend={handleSend}
            onStop={onStop}
            onVoiceTranscript={handleVoiceTranscript}
          />
        </div>
      </div>
    </div>
  )
}
