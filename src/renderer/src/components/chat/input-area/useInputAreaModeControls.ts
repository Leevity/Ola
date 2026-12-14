import * as React from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useUIStore } from '@renderer/stores/ui-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { usePlanStore } from '@renderer/stores/plan-store'
import { useGoalStore } from '@renderer/stores/goal-store'
import type { InputDraftValue } from '@renderer/stores/input-draft-store'
import {
  isPlanAwaitingDecision,
  makeSessionModeKey,
  mapConversationModeToSendParams,
  type ConversationMode
} from '@renderer/lib/conversation-mode'
import {
  getPendingComposerMode,
  getRestoredComposerMode,
  resolveComposerConversationMode
} from './input-area-helpers'

export function useInputAreaModeControls({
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
}: {
  activeWorkspaceId: string
  draftSessionId: string | null | undefined
  pendingModeScope: string
  projectScoped: boolean
  persistedDraft: InputDraftValue | null
  disabled: boolean
  isStreaming: boolean
  isOptimizing: boolean
  pendingImageReads: number
  hasPendingApproval: boolean
  autoApprove: boolean
  openSettingsPage: (page: 'permission') => void
  setFullAccessConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>
  focusInputAtEnd: () => void
}) {
  const { t } = useTranslation('chat')
  const [pendingModeSelections, setPendingModeSelections] = React.useState<
    Record<string, ConversationMode>
  >({})
  const [pendingGoalMode, setPendingGoalMode] = React.useState(false)

  const selectedPendingMode = getPendingComposerMode(pendingModeSelections, pendingModeScope)
  const pendingConversationMode =
    selectedPendingMode === 'plan' && !projectScoped
      ? 'chat'
      : (selectedPendingMode ??
        getRestoredComposerMode(persistedDraft, pendingModeScope, projectScoped))
  const pendingPlanMode = pendingConversationMode === 'plan'

  const planMode = useUIStore((s) =>
    draftSessionId ? Boolean(s.planModesBySession[draftSessionId]) : pendingPlanMode
  )
  const legacyModeState = useChatStore(
    useShallow((s) => {
      const idx = draftSessionId ? s.sessionsById[draftSessionId] : undefined
      const session = idx !== undefined ? s.sessions[idx] : undefined
      return {
        appMode: session?.mode ?? null,
        taskProfile: session?.taskProfile ?? null,
        scenarioPolicy: session?.scenarioPolicy ?? null
      }
    })
  )
  const acpAvailable = !legacyModeState.scenarioPolicy
  const sessionModeOverride = useUIStore((s) =>
    draftSessionId
      ? s.conversationModeBySession[makeSessionModeKey(activeWorkspaceId, draftSessionId)]
      : undefined
  )
  const defaultConversationMode = useSettingsStore((s) => s.defaultConversationMode)
  const legacyDefaultProfile = useSettingsStore((s) => s.defaultTaskProfile)

  const resolvedConversationMode = React.useMemo(
    () =>
      resolveComposerConversationMode(
        {
          workspaceId: activeWorkspaceId,
          sessionId: draftSessionId ?? null,
          isRunning: isStreaming,
          runningSnapshotMode: undefined,
          hasActivePlanOrApproval: planMode,
          sessionAppMode: legacyModeState.appMode,
          sessionTaskProfile: legacyModeState.taskProfile,
          sessionEnablePlanMode: planMode,
          prefs: {
            defaultConversationMode,
            nextBySession: sessionModeOverride
              ? {
                  [makeSessionModeKey(activeWorkspaceId, draftSessionId ?? '')]: sessionModeOverride
                }
              : {}
          },
          legacyDefaultProfile
        },
        pendingConversationMode
      ),
    [
      activeWorkspaceId,
      defaultConversationMode,
      draftSessionId,
      isStreaming,
      legacyDefaultProfile,
      legacyModeState.appMode,
      legacyModeState.taskProfile,
      pendingConversationMode,
      planMode,
      sessionModeOverride
    ]
  )

  const draftConversationMode = !draftSessionId
    ? !selectedPendingMode &&
      persistedDraft?.conversationMode?.scope !== pendingModeScope &&
      persistedDraft?.conversationMode
      ? persistedDraft.conversationMode
      : { scope: pendingModeScope, mode: resolvedConversationMode.mode }
    : undefined

  const activeGoal = useGoalStore((s) =>
    draftSessionId ? s.goalsBySession[draftSessionId] : undefined
  )
  const hasActiveGoal = activeGoal?.status === 'active'
  const hasPendingGoalMode = pendingGoalMode && !hasActiveGoal
  const goalModeEnabled = hasActiveGoal || hasPendingGoalMode

  React.useEffect(() => {
    if (draftSessionId) {
      setPendingModeSelections({})
    }
    setPendingGoalMode(false)
  }, [draftSessionId])

  React.useEffect(() => {
    if (hasActiveGoal) {
      setPendingGoalMode(false)
    }
  }, [hasActiveGoal])

  const handlePermissionModeChange = React.useCallback(
    (nextMode: 'default' | 'whitelist' | 'full-access'): void => {
      if (nextMode === 'full-access') {
        if (!autoApprove) setFullAccessConfirmOpen(true)
        return
      }

      const settings = useSettingsStore.getState()
      if (nextMode === 'default') {
        settings.updateSettings({
          autoApprove: false,
          permissionPolicy: { ...settings.permissionPolicy, enabled: false }
        })
        return
      }

      settings.updateSettings({
        autoApprove: false,
        permissionPolicy: { ...settings.permissionPolicy, enabled: true }
      })
      openSettingsPage('permission')
    },
    [autoApprove, openSettingsPage, setFullAccessConfirmOpen]
  )

  const handlePlanModeChange = React.useCallback(
    (enabled: boolean): void => {
      if (disabled || isStreaming || hasPendingApproval) return
      const planStatus = draftSessionId
        ? usePlanStore.getState().plansBySession[draftSessionId]?.status
        : undefined
      if (!enabled && isPlanAwaitingDecision(planStatus)) {
        toast.error(t('commandPalette.modeActivePlan', { ns: 'layout' }))
        return
      }
      if (enabled && !projectScoped) {
        toast.error(
          t('input.planModeUnavailable', {
            defaultValue: 'Plan Mode needs a project working folder.'
          })
        )
        return
      }

      if (draftSessionId) {
        if (enabled) {
          useUIStore.getState().enterPlanMode(draftSessionId)
        } else {
          const ui = useUIStore.getState()
          ui.exitPlanMode(draftSessionId)
          if (
            ui.conversationModeBySession[makeSessionModeKey(activeWorkspaceId, draftSessionId)] ===
            'plan'
          ) {
            ui.clearSessionConversationMode(activeWorkspaceId, draftSessionId)
          }
        }
        return
      }

      const fallbackMode =
        defaultConversationMode === 'plan'
          ? 'execute'
          : (defaultConversationMode ?? (legacyDefaultProfile === 'code' ? 'code' : 'execute'))
      setPendingModeSelections((current) => ({
        ...current,
        [pendingModeScope]: enabled ? 'plan' : fallbackMode
      }))
    },
    [
      activeWorkspaceId,
      defaultConversationMode,
      disabled,
      draftSessionId,
      hasPendingApproval,
      isStreaming,
      legacyDefaultProfile,
      pendingModeScope,
      projectScoped,
      t
    ]
  )

  const handleConversationModeChange = React.useCallback(
    (nextMode: ConversationMode): void => {
      if (disabled || isStreaming || hasPendingApproval) return
      const planStatus = draftSessionId
        ? usePlanStore.getState().plansBySession[draftSessionId]?.status
        : undefined
      if (nextMode !== 'plan' && isPlanAwaitingDecision(planStatus)) {
        toast.error(t('commandPalette.modeActivePlan', { ns: 'layout' }))
        return
      }
      const params = mapConversationModeToSendParams(nextMode)
      if (nextMode === 'acp' && !acpAvailable) {
        toast.error(
          t('conversationMode.acp.unavailable', {
            defaultValue: 'Delegation is unavailable in this session'
          })
        )
        return
      }
      if (params.enablePlanMode && !projectScoped) {
        toast.error(
          t('input.planModeUnavailable', {
            defaultValue: 'Plan Mode needs a project working folder.'
          })
        )
        return
      }
      const ui = useUIStore.getState()
      if (draftSessionId) {
        ui.setMode(params.appMode)
        ui.setSessionConversationMode(activeWorkspaceId, draftSessionId, nextMode)
        if (params.enablePlanMode) ui.enterPlanMode(draftSessionId)
        else if (planMode) ui.exitPlanMode(draftSessionId)
        const session = useChatStore
          .getState()
          .sessions.find((item) => item.id === draftSessionId)
        if (session) {
          if (session.mode !== params.appMode) {
            useChatStore.getState().updateSessionMode(draftSessionId, params.appMode)
          }
          if (params.taskProfile && session.taskProfile !== params.taskProfile) {
            useChatStore.getState().updateSessionTaskProfile(draftSessionId, params.taskProfile)
          }
        }
        return
      }
      setPendingModeSelections((current) => ({ ...current, [pendingModeScope]: nextMode }))
    },
    [
      acpAvailable,
      activeWorkspaceId,
      disabled,
      draftSessionId,
      hasPendingApproval,
      isStreaming,
      pendingModeScope,
      planMode,
      projectScoped,
      t
    ]
  )

  const handleSetDefaultConversationMode = React.useCallback(
    (nextMode: ConversationMode): void => {
      useSettingsStore.getState().updateSettings({ defaultConversationMode: nextMode })
    },
    []
  )

  const handleGoalModeChange = React.useCallback(
    (enabled: boolean): void => {
      if (disabled || isStreaming || isOptimizing || pendingImageReads > 0) return

      if (!enabled) {
        setPendingGoalMode(false)
        if (draftSessionId && hasActiveGoal) {
          void useGoalStore
            .getState()
            .loadGoalForSession(draftSessionId, true)
            .then(() => useGoalStore.getState().updateGoal(draftSessionId, { status: 'paused' }))
            .then((result) => {
              if (!result.success) {
                toast.error(t('goal.toasts.updateFailed'), { description: result.error })
              }
            })
        }
        return
      }

      if (hasActiveGoal) return
      setPendingGoalMode(true)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [
      disabled,
      draftSessionId,
      focusInputAtEnd,
      hasActiveGoal,
      isOptimizing,
      isStreaming,
      pendingImageReads,
      t
    ]
  )

  return {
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
  }
}
