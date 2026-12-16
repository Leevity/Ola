import { toast } from 'sonner'
import i18n from '@renderer/locales'
import { useChatStore } from '@renderer/stores/chat-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { useTeamStore } from '@renderer/stores/team-store'
import { usePlanStore } from '@renderer/stores/plan-store'
import { useAgentStore } from '@renderer/stores/agent-store'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import {
  buildPlanExecutionPrompt,
  buildPlanRevisionPrompt
} from '../../../../shared/runtime/turn/turn-helpers'
import {
  confirmPlanExecution,
  ensurePlanAwaitingReview,
  getSendMessageHandler
} from './chat-turn-control'

/**
 * Trigger plan implementation by sending a message to the agent.
 * Called from PlanPanel "Implement" button — bypasses the input box.
 */
export async function sendImplementPlan(planId: string): Promise<void> {
  const sendMessageHandler = getSendMessageHandler()
  if (!sendMessageHandler) return

  const plan = ensurePlanAwaitingReview(planId)
  if (!plan) return

  const confirmed = await confirmPlanExecution()
  if (!confirmed) return

  const latestPlan = ensurePlanAwaitingReview(planId)
  if (!latestPlan) return

  const chatStore = useChatStore.getState()
  const uiStore = useUIStore.getState()
  const session = chatStore.sessions.find((item) => item.id === latestPlan.sessionId)
  // Delegation replaces the retired architecture-control mode: an active team
  // keeps the lead agent read-only while it orchestrates implementation.
  const activeTeam = useTeamStore.getState().activeTeam
  const delegateImplementation = Boolean(
    activeTeam && (!activeTeam.sessionId || activeTeam.sessionId === latestPlan.sessionId)
  )
  const shouldSwitchToCodeMode =
    session?.mode === 'clarify' ||
    (chatStore.activeSessionId === latestPlan.sessionId && uiStore.mode === 'clarify')
  const previousMode = session?.mode ?? null
  const previousUiMode = chatStore.activeSessionId === latestPlan.sessionId ? uiStore.mode : null

  if (shouldSwitchToCodeMode) {
    chatStore.updateSessionMode(latestPlan.sessionId, 'execute')
    if (chatStore.activeSessionId === latestPlan.sessionId) {
      uiStore.setMode('execute')
    }
  }

  uiStore.exitPlanMode(latestPlan.sessionId)

  try {
    await sendMessageHandler(
      buildPlanExecutionPrompt(latestPlan, { delegate: delegateImplementation }),
      undefined,
      undefined,
      latestPlan.sessionId,
      undefined,
      undefined,
      { skipPendingPlanRevision: true }
    )

    usePlanStore.getState().beginImplementation(planId)
  } catch (error) {
    useAgentStore.getState().setSessionStatus(latestPlan.sessionId, null)
    if (shouldSwitchToCodeMode && previousMode) {
      chatStore.updateSessionMode(latestPlan.sessionId, previousMode)
      if (chatStore.activeSessionId === latestPlan.sessionId && previousUiMode) {
        uiStore.setMode(previousUiMode)
      }
    }
    toast.error(
      i18n.t('plan.executeFailed', {
        ns: 'cowork',
        defaultValue: 'Failed to start plan execution.'
      }),
      {
        description: error instanceof Error ? error.message : String(error)
      }
    )
  }
}

export async function sendImplementPlanInNewSession(planId: string): Promise<void> {
  const sendMessageHandler = getSendMessageHandler()
  if (!sendMessageHandler) return

  const plan = ensurePlanAwaitingReview(planId)
  if (!plan) return
  if (!plan.filePath) {
    toast.error(
      i18n.t('plan.missingPlanFile', {
        ns: 'cowork',
        defaultValue: 'The approved plan file is missing.'
      })
    )
    return
  }

  const confirmed = await confirmPlanExecution({ newSession: true })
  if (!confirmed) return

  const latestPlan = ensurePlanAwaitingReview(planId)
  if (!latestPlan?.filePath) return

  const chatStore = useChatStore.getState()
  const uiStore = useUIStore.getState()
  const sourceSession = chatStore.sessions.find((item) => item.id === latestPlan.sessionId)
  if (!sourceSession) return
  const sourceProject = sourceSession.projectId
    ? chatStore.projects.find((item) => item.id === sourceSession.projectId)
    : undefined
  const sourceSshConnectionId = sourceSession.sshConnectionId ?? sourceProject?.sshConnectionId

  const newSessionId = chatStore.createSession('execute', sourceSession.projectId, { planId })
  chatStore.updateSessionTitle(newSessionId, latestPlan.title)

  if (sourceSession.workingFolder) {
    chatStore.setWorkingFolder(newSessionId, sourceSession.workingFolder)
  }
  chatStore.setSshConnectionId(newSessionId, sourceSshConnectionId ?? null)

  if (sourceSession.modelSelectionMode === 'auto') {
    chatStore.setSessionModelAuto(newSessionId)
  } else if (sourceSession.providerId && sourceSession.modelId) {
    chatStore.setSessionModelManual(newSessionId, sourceSession.providerId, sourceSession.modelId)
  } else if (sourceSession.modelSelectionMode === 'inherit') {
    chatStore.setSessionModelInherit(newSessionId)
  }

  try {
    const result = await ipcClient.invoke(
      sourceSshConnectionId ? IPC.SSH_FS_READ_FILE : IPC.FS_READ_FILE,
      sourceSshConnectionId
        ? { connectionId: sourceSshConnectionId, path: latestPlan.filePath }
        : { path: latestPlan.filePath }
    )
    if (typeof result !== 'string' || !result.trim()) {
      throw new Error(
        i18n.t('plan.missingPlanFile', {
          ns: 'cowork',
          defaultValue: 'The approved plan file is missing.'
        })
      )
    }

    await sendMessageHandler(
      buildPlanExecutionPrompt(latestPlan),
      undefined,
      undefined,
      newSessionId,
      undefined,
      undefined,
      { skipPendingPlanRevision: true }
    )

    usePlanStore.getState().beginImplementation(planId)
    uiStore.exitPlanMode(latestPlan.sessionId)
    uiStore.navigateToSession(newSessionId)
  } catch (error) {
    useAgentStore.getState().setSessionStatus(newSessionId, null)
    toast.error(
      i18n.t('plan.executeFailed', {
        ns: 'cowork',
        defaultValue: 'Failed to start plan execution.'
      }),
      {
        description: error instanceof Error ? error.message : latestPlan.filePath
      }
    )
    await useChatStore.getState().deleteSession(newSessionId)
  }
}

/**
 * Trigger plan revision by sending feedback to the agent.
 * Called from PlanPanel when the user rejects a plan.
 */
export function sendPlanRevision(planId: string, feedback: string): void {
  const sendMessageHandler = getSendMessageHandler()
  if (!sendMessageHandler) return

  const plan = usePlanStore.getState().plans[planId]
  if (!plan) return

  // 1. Mark plan as rejected
  usePlanStore.getState().rejectPlan(planId)
  usePlanStore.getState().setActivePlan(planId)

  // 2. Enter plan mode
  useUIStore.getState().enterPlanMode(plan.sessionId)

  // 3. Build revision prompt and send directly
  const prompt = buildPlanRevisionPrompt(plan.title, plan.filePath, feedback)

  void sendMessageHandler(prompt, undefined, undefined, plan.sessionId, undefined, undefined, {
    conversationMode: 'plan'
  })
}
