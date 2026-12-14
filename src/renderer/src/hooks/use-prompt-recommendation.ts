import * as React from 'react'
import { selectSessionPendingApproval } from '@renderer/lib/agent/session-scoped-agent-state'
import type { UnifiedMessage } from '@renderer/lib/api/types'
import type { ImageAttachment } from '@renderer/lib/image-attachments'
import {
  createIgnoreBackoffState,
  type Hint,
  recordIgnoredNextHint,
  resetIgnoreBackoff
} from '@renderer/lib/recommendation/assist-policy'
import { canRunAssist } from '@renderer/lib/recommendation/consent'
import {
  extractLastTurnPlainText,
  isCompletedRunTransition,
  suggestNext
} from '@renderer/lib/recommendation/next-step'
import {
  getRecentConversationFingerprint,
  requestPromptRecommendation
} from '@renderer/lib/recommendation/prompt-recommendation'
import { useAgentStore } from '@renderer/stores/agent-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useProviderStore } from '@renderer/stores/provider-store'
import {
  type RuntimeSessionProjection,
  useRuntimeProjectionStore
} from '@renderer/stores/runtime-projection-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import type { AppMode } from '@renderer/stores/ui-store'

const DEBOUNCE_MS = 1000

type RecommendationCacheValue = string | null
type ModelHint = Extract<NonNullable<Hint>, { kind: 'inline' | 'next' }> | null

interface StoredModelHint {
  kind: 'inline' | 'next'
  fullText: string
  suffix: string
  revision: number
  runId?: string
}

interface PendingCompletedRun {
  workspaceId: string
  sessionId: string
  runId: string
  assistantMessageId: string | null
}

interface UsePromptRecommendationParams {
  mode: AppMode
  workspaceId?: string | null
  sessionId?: string | null
  text: string
  getRecentMessages: () => UnifiedMessage[]
  selectedSkill: string | null
  images: ImageAttachment[]
  hasFileAttachments?: boolean
  hasPendingApproval?: boolean
  disabled: boolean
  isStreaming: boolean
  fallbackSuggestion: string
  getCaretAtEnd?: () => boolean
}

interface UsePromptRecommendationResult {
  suggestionText: string
  measureText: string
  effectivePlaceholder?: string
  hintKind: 'inline' | 'next' | null
  activeHint: ModelHint
  hintRef: React.RefObject<ModelHint>
  canAcceptSuggestion: boolean
  acceptSuggestion: () => string | null
  suppressNextAutoSuggest: (nextFullText: string) => void
  dismissHint: () => void
  cancelPendingRequest: () => void
  handleFocus: () => void
  handleBlur: () => void
  handleSelectionChange: () => void
  handleCompositionStart: () => void
  handleCompositionEnd: () => void
}

function buildContextKey(params: {
  kind: 'inline' | 'next'
  workspaceId: string
  sessionId: string
  mode: AppMode
  text: string
  recentFingerprint: string
  selectedSkill: string | null
  providerBindingKey: string
  epoch: number
  runId?: string
}): string {
  return JSON.stringify({
    kind: params.kind,
    workspaceId: params.workspaceId,
    sessionId: params.sessionId,
    mode: params.mode,
    text: params.text,
    recent: params.recentFingerprint,
    selectedSkill: params.selectedSkill,
    binding: params.providerBindingKey,
    epoch: params.epoch,
    runId: params.runId ?? null
  })
}

export function usePromptRecommendation({
  mode,
  workspaceId,
  sessionId,
  text,
  getRecentMessages,
  selectedSkill,
  images,
  hasFileAttachments = false,
  hasPendingApproval = false,
  disabled,
  isStreaming,
  fallbackSuggestion,
  getCaretAtEnd
}: UsePromptRecommendationParams): UsePromptRecommendationResult {
  const [hintState, setHintState] = React.useState<StoredModelHint | null>(null)
  const [isFocused, setIsFocused] = React.useState(false)
  const [isComposing, setIsComposing] = React.useState(false)
  const [caretAtEnd, setCaretAtEnd] = React.useState(true)
  const [isDocumentVisible, setIsDocumentVisible] = React.useState(
    () => document.visibilityState === 'visible'
  )
  const [isWindowFocused, setIsWindowFocused] = React.useState(() => document.hasFocus())
  const [pendingCompletedSeq, setPendingCompletedSeq] = React.useState(0)

  const isDocumentVisibleRef = React.useRef(isDocumentVisible)
  const isWindowFocusedRef = React.useRef(isWindowFocused)
  const cacheRef = React.useRef<Map<string, RecommendationCacheValue>>(new Map())
  const requestSeqRef = React.useRef(0)
  const revisionRef = React.useRef(0)
  const cacheEpochRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const previousTextRef = React.useRef(text)
  const previousContextKeyRef = React.useRef('')
  const skipNextTextRef = React.useRef<string | null>(null)
  const hintRef = React.useRef<ModelHint>(null)
  const ignoreBackoffRef = React.useRef(createIgnoreBackoffState())
  const activeNextRunIdRef = React.useRef<string | null>(null)
  const ignoredRunsRecordedRef = React.useRef<Set<string>>(new Set())
  const triggeredNextRunsRef = React.useRef<Set<string>>(new Set())
  const pendingCompletedRunRef = React.useRef<PendingCompletedRun | null>(null)
  const prevNextConsentRef = React.useRef<boolean | null>(null)
  const mountedSessionIdRef = React.useRef<string | null | undefined>(sessionId)
  const prevProjectionRef = React.useRef<RuntimeSessionProjection | undefined>(
    sessionId ? useRuntimeProjectionStore.getState().projections[sessionId] : undefined
  )

  const [settingsHydrated, setSettingsHydrated] = React.useState(
    () => useSettingsStore.persist?.hasHydrated?.() ?? false
  )
  const language = useSettingsStore((state) => state.language)
  const assistConsent = useSettingsStore((state) => state.assistConsent)
  const promptRecommendationModels = useSettingsStore((state) => state.promptRecommendationModels)
  const providers = useProviderStore((state) => state.providers)
  const activeProviderId = useProviderStore((state) => state.activeProviderId)
  const activeFastProviderId = useProviderStore((state) => state.activeFastProviderId)
  const activeFastModelId = useProviderStore((state) => state.activeFastModelId)
  const currentProjection = useRuntimeProjectionStore((state) =>
    sessionId ? state.projections[sessionId] : undefined
  )

  const providerBinding = promptRecommendationModels[mode]
  const providerAvailable = React.useMemo(() => {
    if (providerBinding === 'disabled') return false
    if (!providerBinding) {
      const targetId = activeFastProviderId ?? activeProviderId
      const p = providers.find((item) => item.id === targetId && item.enabled)
      return Boolean(p)
    }
    const p = providers.find((item) => item.id === providerBinding.providerId && item.enabled)
    const m = p?.models.find((item) => item.id === providerBinding.modelId && item.enabled)
    return Boolean(p && m)
  }, [activeFastProviderId, activeProviderId, providerBinding, providers])

  const inlineAuthorized = canRunAssist({
    kind: 'inline',
    hydrated: settingsHydrated,
    consent: assistConsent,
    binding: providerBinding,
    providerAvailable
  })
  const nextAuthorized = canRunAssist({
    kind: 'next',
    hydrated: settingsHydrated,
    consent: assistConsent,
    binding: providerBinding,
    providerAvailable
  })

  const providerBindingKey =
    providerBinding === 'disabled'
      ? '__disabled__'
      : providerBinding
        ? `${providerBinding.providerId}::${providerBinding.modelId}`
        : activeFastProviderId || activeProviderId
          ? `${activeFastProviderId ?? activeProviderId}::${activeFastModelId || '__auto__'}`
          : '__fast__'

  // Stable ref so callbacks can read the latest messages without being in their dep arrays.
  const getRecentMessagesRef = React.useRef(getRecentMessages)
  React.useLayoutEffect(() => {
    getRecentMessagesRef.current = getRecentMessages
  })

  const setHintSync = React.useCallback((next: StoredModelHint | null) => {
    hintRef.current = next
      ? { kind: next.kind, suffix: next.suffix, revision: next.revision }
      : null
    if (!next || next.kind !== 'next') {
      activeNextRunIdRef.current = next ? activeNextRunIdRef.current : null
    } else {
      activeNextRunIdRef.current = next.runId ?? null
    }
    setHintState(next)
  }, [])

  const recordNextIgnoreOnce = React.useCallback((runId: string | null) => {
    if (!runId || ignoredRunsRecordedRef.current.has(runId)) return
    ignoredRunsRecordedRef.current.add(runId)
    ignoreBackoffRef.current = recordIgnoredNextHint(ignoreBackoffRef.current)
    activeNextRunIdRef.current = null
  }, [])

  const abortPendingRequest = React.useCallback(
    (clearResolvedSuggestion = true, clearInlineOnly = false) => {
      abortRef.current?.abort()
      abortRef.current = null
      requestSeqRef.current += 1
      revisionRef.current += 1
      if (!clearResolvedSuggestion) return
      if (clearInlineOnly) {
        if (hintRef.current?.kind === 'inline') {
          setHintSync(null)
        }
        return
      }
      setHintSync(null)
    },
    [setHintSync]
  )

  const cancelPendingRequest = React.useCallback(() => {
    abortPendingRequest(true)
  }, [abortPendingRequest])

  const dismissHint = React.useCallback(() => {
    if (hintRef.current?.kind === 'next') {
      recordNextIgnoreOnce(activeNextRunIdRef.current)
    }
    cacheEpochRef.current += 1
    abortPendingRequest(true)
  }, [abortPendingRequest, recordNextIgnoreOnce])

  const updateCaretState = React.useCallback(() => {
    if (!getCaretAtEnd) {
      setCaretAtEnd(true)
      return
    }
    setCaretAtEnd(getCaretAtEnd())
  }, [getCaretAtEnd])

  const applyResolvedInlineSuggestion = React.useCallback(
    (resolvedText: string | null, requestText: string, revision: number, fromFallback = false) => {
      if (!resolvedText || !requestText.length) {
        setHintSync(null)
        return
      }

      if (!resolvedText.startsWith(requestText)) {
        setHintSync(null)
        if (!fromFallback) {
          cacheRef.current.set(
            buildContextKey({
              kind: 'inline',
              workspaceId: workspaceId ?? '',
              sessionId: sessionId ?? '',
              mode,
              text: requestText,
              recentFingerprint: getRecentConversationFingerprint(getRecentMessagesRef.current()),
              selectedSkill,
              providerBindingKey,
              epoch: cacheEpochRef.current
            }),
            null
          )
        }
        return
      }

      const suffix = resolvedText.slice(requestText.length)
      if (!suffix) {
        setHintSync(null)
        return
      }
      setHintSync({
        kind: 'inline',
        fullText: resolvedText,
        suffix,
        revision
      })
    },
    [mode, providerBindingKey, selectedSkill, sessionId, setHintSync, workspaceId]
  )

  const runInlineRequest = React.useCallback(
    async (requestText: string, allowFallback: boolean, contextKey: string): Promise<void> => {
      abortRef.current?.abort()
      abortRef.current = null
      const controller = new AbortController()
      abortRef.current = controller
      const requestSeq = ++requestSeqRef.current
      const revision = revisionRef.current

      const settingsNow = useSettingsStore.getState()
      const hydratedNow = useSettingsStore.persist?.hasHydrated?.() ?? settingsHydrated
      if (
        !canRunAssist({
          kind: 'inline',
          hydrated: hydratedNow,
          consent: settingsNow.assistConsent,
          binding: settingsNow.promptRecommendationModels[mode],
          providerAvailable
        })
      ) {
        cacheRef.current.delete(contextKey)
        setHintSync(null)
        return
      }

      const response = await requestPromptRecommendation(
        {
          mode,
          sessionId,
          draftText: requestText,
          recentMessages: getRecentMessagesRef.current(),
          selectedSkill,
          images: [],
          fallbackLanguage: language,
          assistKind: 'inline'
        },
        controller.signal
      )

      if (
        controller.signal.aborted ||
        requestSeq !== requestSeqRef.current ||
        revision !== revisionRef.current
      ) {
        return
      }

      if (response.status === 'disabled') {
        cacheRef.current.delete(contextKey)
        setHintSync(null)
        return
      }

      if (response.status === 'success' && response.text) {
        cacheRef.current.set(contextKey, response.text)
        applyResolvedInlineSuggestion(response.text, requestText, revision)
        return
      }

      if (allowFallback && fallbackSuggestion.trim()) {
        cacheRef.current.set(contextKey, fallbackSuggestion)
        applyResolvedInlineSuggestion(fallbackSuggestion, requestText, revision, true)
        return
      }

      cacheRef.current.set(contextKey, null)
      setHintSync(null)
    },
    [
      applyResolvedInlineSuggestion,
      fallbackSuggestion,
      language,
      mode,
      providerAvailable,
      selectedSkill,
      sessionId,
      setHintSync,
      settingsHydrated
    ]
  )

  // Hydrate & cross-window storage listener for settings consent
  React.useEffect(() => {
    if (useSettingsStore.persist?.hasHydrated?.()) {
      setSettingsHydrated(true)
    }
    const unsubHydrate = useSettingsStore.persist?.onFinishHydration?.(() => {
      setSettingsHydrated(true)
    })
    const handleStorage = (event: StorageEvent): void => {
      if (event.key === 'ola-settings' || event.key === null) {
        void useSettingsStore.persist?.rehydrate?.()
      }
    }
    window.addEventListener('storage', handleStorage)
    return () => {
      unsubHydrate?.()
      window.removeEventListener('storage', handleStorage)
    }
  }, [])

  // Reset next-step backoff if user explicitly re-enables next-step consent
  React.useEffect(() => {
    const enabled = assistConsent.next === true
    if (prevNextConsentRef.current === false && enabled) {
      ignoreBackoffRef.current = resetIgnoreBackoff()
    }
    prevNextConsentRef.current = enabled
  }, [assistConsent.next])

  // Clear inline cache & active hint when inline consent turns off
  React.useEffect(() => {
    if (!inlineAuthorized) {
      cacheEpochRef.current += 1
      cacheRef.current.clear()
      abortPendingRequest(true, true)
    }
  }, [abortPendingRequest, inlineAuthorized])

  // Clear next hint & pending run when next consent turns off
  React.useEffect(() => {
    if (!nextAuthorized) {
      pendingCompletedRunRef.current = null
      cacheEpochRef.current += 1
      if (hintRef.current?.kind === 'next') {
        abortPendingRequest(true)
      }
    }
  }, [abortPendingRequest, nextAuthorized])

  React.useEffect(() => {
    updateCaretState()
  }, [text, updateCaretState])

  React.useEffect(() => {
    return () => {
      abortPendingRequest(false)
    }
  }, [abortPendingRequest])

  React.useEffect(() => {
    const handleVisibilityChange = (): void => {
      const visible = document.visibilityState === 'visible'
      if (isDocumentVisibleRef.current === visible) return
      isDocumentVisibleRef.current = visible
      setIsDocumentVisible(visible)
      if (!visible) {
        abortPendingRequest(true)
      }
    }

    const handleWindowFocus = (): void => {
      if (isWindowFocusedRef.current) return
      isWindowFocusedRef.current = true
      setIsWindowFocused(true)
    }

    const handleWindowBlur = (): void => {
      if (!isWindowFocusedRef.current) return
      isWindowFocusedRef.current = false
      setIsWindowFocused(false)
      abortPendingRequest(true)
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', handleWindowFocus)
    window.addEventListener('blur', handleWindowBlur)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', handleWindowFocus)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [abortPendingRequest])

  // Isolate cache, reset ignore backoff, and prevent terminal reattach triggering on session/workspace switch
  React.useEffect(() => {
    if (mountedSessionIdRef.current !== sessionId) {
      mountedSessionIdRef.current = sessionId
      ignoreBackoffRef.current = resetIgnoreBackoff()
      activeNextRunIdRef.current = null
      pendingCompletedRunRef.current = null
      prevProjectionRef.current = sessionId
        ? useRuntimeProjectionStore.getState().projections[sessionId]
        : undefined
    }
    cacheEpochRef.current += 1
    abortPendingRequest(true)
  }, [abortPendingRequest, mode, sessionId, workspaceId])

  // Detect live run transitions into `completed` for the current foreground session
  React.useEffect(() => {
    const prev = prevProjectionRef.current
    prevProjectionRef.current = currentProjection

    if (!sessionId || !workspaceId || !currentProjection) return
    if (!isCompletedRunTransition(prev, currentProjection)) return
    if (!currentProjection.runId) return

    pendingCompletedRunRef.current = {
      workspaceId,
      sessionId,
      runId: currentProjection.runId,
      assistantMessageId: currentProjection.assistantMessageId
    }
    setPendingCompletedSeq((seq) => seq + 1)
  }, [currentProjection, sessionId, workspaceId])

  // Fire at most one next-step suggestion after streaming has fully settled and draft is empty
  React.useEffect(() => {
    const pending = pendingCompletedRunRef.current
    if (!pending || pendingCompletedSeq === 0) return

    if (pending.sessionId !== sessionId || pending.workspaceId !== workspaceId) {
      pendingCompletedRunRef.current = null
      return
    }

    // Still streaming: wait for streaming flag & streamingMessages[sessionId] to clear
    const liveStreamingMsgId = useChatStore.getState().streamingMessages[sessionId] ?? null
    if (isStreaming || liveStreamingMsgId) {
      return
    }

    // Streaming settled; consume pending transition so it cannot trigger twice
    pendingCompletedRunRef.current = null

    if (
      !nextAuthorized ||
      ignoreBackoffRef.current.paused ||
      disabled ||
      isComposing ||
      !isDocumentVisible ||
      !isWindowFocused ||
      text.length > 0 ||
      hasPendingApproval ||
      images.length > 0 ||
      hasFileAttachments ||
      selectedSkill
    ) {
      return
    }

    const activeChatSessionId = useChatStore.getState().activeSessionId
    if (activeChatSessionId && activeChatSessionId !== sessionId && !isFocused) {
      return
    }
    if (
      selectSessionPendingApproval(useAgentStore.getState(), sessionId).pendingApprovalCount > 0
    ) {
      return
    }

    const dedupKey = `${pending.workspaceId}::${pending.sessionId}::${pending.runId}`
    if (triggeredNextRunsRef.current.has(dedupKey)) {
      return
    }

    const extracted = extractLastTurnPlainText(getRecentMessagesRef.current(), liveStreamingMsgId)
    if (!extracted) {
      return
    }
    if (pending.assistantMessageId && extracted.lastAssistantId !== pending.assistantMessageId) {
      return
    }

    triggeredNextRunsRef.current.add(dedupKey)

    const contextKey = buildContextKey({
      kind: 'next',
      workspaceId: pending.workspaceId,
      sessionId: pending.sessionId,
      mode,
      text: '',
      recentFingerprint: `${extracted.lastUser}\n---\n${extracted.lastAssistant}`,
      selectedSkill: null,
      providerBindingKey,
      epoch: cacheEpochRef.current,
      runId: pending.runId
    })

    const cached = cacheRef.current.get(contextKey)
    if (cached !== undefined) {
      if (cached) {
        setHintSync({
          kind: 'next',
          fullText: cached,
          suffix: cached,
          revision: revisionRef.current,
          runId: pending.runId
        })
      }
      return
    }

    abortRef.current?.abort()
    abortRef.current = null
    const controller = new AbortController()
    abortRef.current = controller
    const requestSeq = ++requestSeqRef.current
    const revision = revisionRef.current

    void suggestNext(
      {
        workspaceId: pending.workspaceId,
        sessionId: pending.sessionId,
        runId: pending.runId,
        lastUser: extracted.lastUser,
        lastAssistant: extracted.lastAssistant
      },
      controller.signal,
      { mode, language }
    ).then((result) => {
      if (
        controller.signal.aborted ||
        requestSeq !== requestSeqRef.current ||
        revision !== revisionRef.current
      ) {
        return
      }
      cacheRef.current.set(contextKey, result)
      if (!result) return
      setHintSync({
        kind: 'next',
        fullText: result,
        suffix: result,
        revision,
        runId: pending.runId
      })
    })
  }, [
    disabled,
    hasFileAttachments,
    hasPendingApproval,
    images.length,
    isComposing,
    isDocumentVisible,
    isFocused,
    isStreaming,
    isWindowFocused,
    language,
    mode,
    nextAuthorized,
    pendingCompletedSeq,
    providerBindingKey,
    selectedSkill,
    sessionId,
    setHintSync,
    text.length,
    workspaceId
  ])

  // Schedule non-empty inline completion with debounce
  React.useEffect(() => {
    if (
      !inlineAuthorized ||
      !isFocused ||
      disabled ||
      isStreaming ||
      isComposing ||
      hasPendingApproval ||
      !caretAtEnd ||
      !isDocumentVisible ||
      !isWindowFocused
    ) {
      return
    }

    if (!text.trim()) {
      return
    }

    if (skipNextTextRef.current === text) {
      skipNextTextRef.current = null
      return
    }

    const contextKey = buildContextKey({
      kind: 'inline',
      workspaceId: workspaceId ?? '',
      sessionId: sessionId ?? '',
      mode,
      text,
      recentFingerprint: getRecentConversationFingerprint(getRecentMessagesRef.current()),
      selectedSkill,
      providerBindingKey,
      epoch: cacheEpochRef.current
    })
    const cached = cacheRef.current.get(contextKey)
    if (cached !== undefined) {
      applyResolvedInlineSuggestion(cached, text, revisionRef.current)
      return
    }

    const timer = window.setTimeout(() => {
      void runInlineRequest(text, false, contextKey)
    }, DEBOUNCE_MS)

    return () => window.clearTimeout(timer)
  }, [
    applyResolvedInlineSuggestion,
    caretAtEnd,
    disabled,
    hasPendingApproval,
    inlineAuthorized,
    isComposing,
    isDocumentVisible,
    isFocused,
    isStreaming,
    isWindowFocused,
    mode,
    providerBindingKey,
    runInlineRequest,
    selectedSkill,
    sessionId,
    text,
    workspaceId
  ])

  // Track ignore when user starts typing over a displayed next-step hint without accepting it
  React.useEffect(() => {
    const prevText = previousTextRef.current
    previousTextRef.current = text

    if (!prevText && text.length > 0) {
      pendingCompletedRunRef.current = null
      if (skipNextTextRef.current !== text && activeNextRunIdRef.current) {
        recordNextIgnoreOnce(activeNextRunIdRef.current)
      }
      if (hintRef.current?.kind === 'next') {
        setHintSync(null)
      }
    } else if (prevText && !text) {
      setHintSync(null)
    }
  }, [recordNextIgnoreOnce, setHintSync, text])

  React.useEffect(() => {
    const contextKey = buildContextKey({
      kind: text.length > 0 ? 'inline' : 'next',
      workspaceId: workspaceId ?? '',
      sessionId: sessionId ?? '',
      mode,
      text,
      recentFingerprint: getRecentConversationFingerprint(getRecentMessagesRef.current()),
      selectedSkill,
      providerBindingKey,
      epoch: cacheEpochRef.current
    })
    if (previousContextKeyRef.current && previousContextKeyRef.current !== contextKey && !text) {
      setHintSync(null)
    }
    previousContextKeyRef.current = contextKey
  }, [mode, providerBindingKey, selectedSkill, sessionId, setHintSync, text, workspaceId])

  const handleFocus = React.useCallback(() => {
    setIsFocused(true)
    updateCaretState()
  }, [updateCaretState])

  const handleBlur = React.useCallback(() => {
    setIsFocused(false)
    abortPendingRequest(true)
  }, [abortPendingRequest])

  const handleSelectionChange = React.useCallback(() => {
    updateCaretState()
  }, [updateCaretState])

  const handleCompositionStart = React.useCallback(() => {
    setIsComposing(true)
    abortPendingRequest(true)
  }, [abortPendingRequest])

  const handleCompositionEnd = React.useCallback(() => {
    setIsComposing(false)
    updateCaretState()
  }, [updateCaretState])

  const { displayedHint, suggestionText } = React.useMemo<{
    displayedHint: ModelHint
    suggestionText: string
  }>(() => {
    if (
      !hintState ||
      disabled ||
      isStreaming ||
      isComposing ||
      hasPendingApproval ||
      !isDocumentVisible ||
      !isWindowFocused
    ) {
      return { displayedHint: null, suggestionText: '' }
    }

    if (hintState.kind === 'inline') {
      if (!inlineAuthorized || !isFocused || !caretAtEnd || !text.length) {
        return { displayedHint: null, suggestionText: '' }
      }
      if (!hintState.fullText.startsWith(text)) {
        return { displayedHint: null, suggestionText: '' }
      }
      const suffix = hintState.fullText.slice(text.length)
      if (!suffix) return { displayedHint: null, suggestionText: '' }
      return {
        displayedHint: { kind: 'inline', suffix, revision: hintState.revision },
        suggestionText: suffix
      }
    }

    // kind === 'next'
    if (
      !nextAuthorized ||
      text.length > 0 ||
      images.length > 0 ||
      hasFileAttachments ||
      selectedSkill
    ) {
      return { displayedHint: null, suggestionText: '' }
    }
    const suffix = hintState.suffix
    if (!suffix) return { displayedHint: null, suggestionText: '' }
    return {
      displayedHint: { kind: 'next', suffix, revision: hintState.revision },
      suggestionText: suffix
    }
  }, [
    caretAtEnd,
    disabled,
    hasFileAttachments,
    hasPendingApproval,
    hintState,
    images.length,
    inlineAuthorized,
    isComposing,
    isDocumentVisible,
    isFocused,
    isStreaming,
    isWindowFocused,
    nextAuthorized,
    selectedSkill,
    text
  ])

  hintRef.current = displayedHint

  const canAcceptSuggestion = suggestionText.length > 0
  const effectivePlaceholder = text.length === 0 && suggestionText ? '' : undefined
  const measureText = suggestionText ? `${text}${suggestionText}` : ''

  const acceptSuggestion = React.useCallback((): string | null => {
    const active = hintRef.current
    if (!active || !hintState || active.suffix.length === 0) {
      return null
    }

    const acceptedFullText =
      hintState.kind === 'inline' ? hintState.fullText : `${text}${active.suffix}`

    if (hintState.kind === 'next') {
      ignoreBackoffRef.current = resetIgnoreBackoff()
      activeNextRunIdRef.current = null
    }

    skipNextTextRef.current = acceptedFullText
    revisionRef.current += 1
    setHintSync(null)
    return acceptedFullText
  }, [hintState, setHintSync, text])

  const suppressNextAutoSuggest = React.useCallback(
    (nextFullText: string) => {
      skipNextTextRef.current = nextFullText
      revisionRef.current += 1
      abortPendingRequest(true)
    },
    [abortPendingRequest]
  )

  return {
    suggestionText,
    measureText,
    effectivePlaceholder,
    hintKind: displayedHint ? displayedHint.kind : null,
    activeHint: displayedHint,
    hintRef,
    canAcceptSuggestion,
    acceptSuggestion,
    suppressNextAutoSuggest,
    dismissHint,
    cancelPendingRequest,
    handleFocus,
    handleBlur,
    handleSelectionChange,
    handleCompositionStart,
    handleCompositionEnd
  }
}
