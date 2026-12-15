import type { TaskProfile } from '@renderer/lib/task-profile'
import type { AppMode } from '@renderer/stores/ui-store'
import {
  CONVERSATION_MODES,
  isConversationMode,
  type ConversationMode
} from '../../../shared/runtime/conversation-mode'

export { CONVERSATION_MODES, isConversationMode, type ConversationMode }

export interface ModeChoice {
  workspaceId: string
  sessionId: string
  mode: ConversationMode
}

export interface ModePrefs {
  defaultConversationMode?: ConversationMode
  nextBySession: Record<string, ConversationMode>
}

export interface ResolvedConversationMode {
  mode: ConversationMode
  isLegacyClarify: boolean
  isLockedByRun: boolean
  source: 'running-snapshot' | 'active-plan' | 'session-override' | 'session-history' | 'default'
}

export function shouldPrioritizeCodeQuickPrompts(
  mode: ConversationMode,
  workingFolder?: string | null
): boolean {
  return mode === 'code' && Boolean(workingFolder?.trim())
}

export function shouldShowCodeQuickPrompt(
  label: string,
  query: string,
  prioritized: boolean
): boolean {
  const needle = query.trim().toLowerCase()
  return needle ? label.toLowerCase().includes(needle) : prioritized
}

export function makeSessionModeKey(workspaceId: string, sessionId: string): string {
  return JSON.stringify([workspaceId, sessionId])
}

export function pruneSessionModeOverride(
  nextBySession: Readonly<Record<string, ConversationMode>>,
  workspaceId: string,
  sessionId: string
): Record<string, ConversationMode> {
  const key = makeSessionModeKey(workspaceId, sessionId)
  if (!(key in nextBySession)) return { ...nextBySession }
  const copy = { ...nextBySession }
  delete copy[key]
  return copy
}

export function deriveModeFromLegacySession(params: {
  appMode?: AppMode | string | null
  taskProfile?: TaskProfile | null
  enablePlanMode?: boolean
}): { mode: ConversationMode; isLegacyClarify: boolean } {
  if (params.enablePlanMode) {
    return { mode: 'plan', isLegacyClarify: false }
  }
  if (params.appMode === 'clarify') {
    return { mode: 'chat', isLegacyClarify: true }
  }
  if (params.appMode === 'chat') {
    return { mode: 'chat', isLegacyClarify: false }
  }
  // Never silently upgrade `execute` + `work` to `code` just because a working folder is attached.
  if (params.taskProfile === 'code') {
    return { mode: 'code', isLegacyClarify: false }
  }
  return { mode: 'execute', isLegacyClarify: false }
}

export function resolveEffectiveConversationMode(params: {
  workspaceId: string
  sessionId: string | null
  isRunning?: boolean
  runningSnapshotMode?: ConversationMode | null
  hasActivePlanOrApproval?: boolean
  sessionAppMode?: AppMode | string | null
  sessionTaskProfile?: TaskProfile | null
  sessionEnablePlanMode?: boolean
  prefs?: ModePrefs | null
  legacyDefaultProfile?: TaskProfile | null
}): ResolvedConversationMode {
  if (params.isRunning && params.runningSnapshotMode) {
    return {
      mode: params.runningSnapshotMode,
      isLegacyClarify: false,
      isLockedByRun: true,
      source: 'running-snapshot'
    }
  }

  if (params.hasActivePlanOrApproval) {
    return {
      mode: 'plan',
      isLegacyClarify: false,
      isLockedByRun: false,
      source: 'active-plan'
    }
  }

  if (params.sessionId && params.prefs?.nextBySession) {
    const key = makeSessionModeKey(params.workspaceId, params.sessionId)
    const override = params.prefs.nextBySession[key]
    if (isConversationMode(override)) {
      return {
        mode: override,
        isLegacyClarify: false,
        isLockedByRun: false,
        source: 'session-override'
      }
    }
  }

  if (
    params.sessionId &&
    (params.sessionAppMode || params.sessionTaskProfile || params.sessionEnablePlanMode)
  ) {
    const derived = deriveModeFromLegacySession({
      appMode: params.sessionAppMode,
      taskProfile: params.sessionTaskProfile,
      enablePlanMode: params.sessionEnablePlanMode
    })
    return {
      mode: derived.mode,
      isLegacyClarify: derived.isLegacyClarify,
      isLockedByRun: false,
      source: 'session-history'
    }
  }

  if (isConversationMode(params.prefs?.defaultConversationMode)) {
    return {
      mode: params.prefs.defaultConversationMode,
      isLegacyClarify: false,
      isLockedByRun: false,
      source: 'default'
    }
  }

  const fallbackMode: ConversationMode = params.legacyDefaultProfile === 'code' ? 'code' : 'execute'
  return {
    mode: fallbackMode,
    isLegacyClarify: false,
    isLockedByRun: false,
    source: 'default'
  }
}

export function canSwitchConversationMode(params: {
  isRunning?: boolean
  hasPendingApproval?: boolean
}): { allowed: boolean; reason?: 'running' | 'pending-approval' } {
  if (params.isRunning) {
    return { allowed: false, reason: 'running' }
  }
  if (params.hasPendingApproval) {
    return { allowed: false, reason: 'pending-approval' }
  }
  return { allowed: true }
}

export function isPlanAwaitingDecision(status: string | null | undefined): boolean {
  return status === 'drafting' || status === 'awaiting_review'
}

export function getPaletteModeBlockReason(params: {
  mode: ConversationMode
  hasActiveSession: boolean
  isRunning: boolean
  hasPendingApproval: boolean
  hasActivePlan: boolean
  projectScoped: boolean
  acpAvailable?: boolean
}):
  | 'no-session'
  | 'running'
  | 'pending-approval'
  | 'active-plan'
  | 'project-required'
  | 'acp-unavailable'
  | undefined {
  if (!params.hasActiveSession) return 'no-session'
  const switchState = canSwitchConversationMode(params)
  if (!switchState.allowed) return switchState.reason
  if (params.hasActivePlan && params.mode !== 'plan') return 'active-plan'
  if (params.mode === 'plan' && !params.projectScoped) return 'project-required'
  if (params.mode === 'acp' && params.acpAvailable === false) return 'acp-unavailable'
  return undefined
}

export interface AcpAvailabilityState {
  available: boolean
  reason?: 'scenario-policy' | 'runtime-unavailable' | 'delegation-unavailable'
}

export function resolveAcpAvailability(params: {
  scenarioPolicy?: string | null
  tsRuntimeAvailable?: boolean
  hasDelegationTool?: boolean
}): AcpAvailabilityState {
  if (params.scenarioPolicy) {
    return { available: false, reason: 'scenario-policy' }
  }
  if (params.tsRuntimeAvailable === false) {
    return { available: false, reason: 'runtime-unavailable' }
  }
  if (params.hasDelegationTool === false) {
    return { available: false, reason: 'delegation-unavailable' }
  }
  return { available: true }
}

export function mapConversationModeToSendParams(mode: ConversationMode): {
  appMode: AppMode
  taskProfile?: TaskProfile
  enablePlanMode: boolean
} {
  switch (mode) {
    case 'chat':
      return { appMode: 'chat', enablePlanMode: false }
    case 'execute':
      return { appMode: 'execute', taskProfile: 'work', enablePlanMode: false }
    case 'code':
      return { appMode: 'execute', taskProfile: 'code', enablePlanMode: false }
    case 'plan':
      return { appMode: 'execute', enablePlanMode: true }
    case 'acp':
      return { appMode: 'execute', taskProfile: 'code', enablePlanMode: false }
  }
}
