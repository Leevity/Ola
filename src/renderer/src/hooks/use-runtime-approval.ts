import { useAgentStore } from '@renderer/stores/agent-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import type { ToolCallState } from '@renderer/lib/agent/types'
import { respondTsRuntimeInteraction } from '@renderer/lib/ipc/ts-runtime-bridge'
import type { TsRuntimeInteractionEvent } from '@renderer/lib/ipc/ts-runtime-projection'
import { normalizeRuntimeApprovalRequest } from '@renderer/lib/ipc/runtime-approval-protocol'
import { resolveTsRuntimeBrowserInteraction } from '@renderer/lib/ipc/browser-runtime-interaction'
import { handleNativeAskUserRequest } from '@renderer/lib/tools/ask-user-tool'
import { requestRemoteAutoApproval } from '@renderer/lib/remote/remote-auto-approval'
import {
  extractCommandInput,
  isCommandRuleTool,
  suggestBashRulePattern
} from '../../../shared/permission-policy'

export function approvalRememberKey(toolCall: ToolCallState): string {
  if (isCommandRuleTool(toolCall.name)) {
    const command = extractCommandInput(toolCall.input as Record<string, unknown> | undefined)
    if (command?.trim()) {
      const pattern = suggestBashRulePattern(command)
      if (pattern) return `${toolCall.name}:${pattern}`
    }
  }
  return toolCall.name
}

export function isToolCallRememberedApproved(
  toolCall: ToolCallState,
  approvedToolNames: readonly string[]
): boolean {
  if (approvedToolNames.includes(toolCall.name)) return true
  const key = approvalRememberKey(toolCall)
  return key !== toolCall.name && approvedToolNames.includes(key)
}

export interface RuntimeInteractionContext {
  sessionId: string
  /**
   * Called before an approval dialog can appear. The caller uses this to project
   * the run into `waiting_user` and mark the run as having used tools.
   */
  onApprovalPending?: (toolCall: ToolCallState) => void
}

function interactionPayload(event: TsRuntimeInteractionEvent): Record<string, unknown> {
  const payload = event.interaction.payload
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {}
}

/**
 * Answers a runtime `AskUserQuestion`. The runtime persists the interaction
 * before emitting it, so the response is scoped by run id and interaction id.
 */
export async function resolveTsRuntimeQuestion(
  event: TsRuntimeInteractionEvent,
  sessionId: string
): Promise<void> {
  const payload = interactionPayload(event)
  const toolUseId =
    typeof payload.toolUseId === 'string' && payload.toolUseId.trim()
      ? payload.toolUseId.trim()
      : event.interaction.interactionId
  const resolved = await handleNativeAskUserRequest({
    questions: payload.questions,
    toolUseId,
    sessionId
  })
  await respondTsRuntimeInteraction({
    workspaceId: event.interaction.workspaceId,
    runId: event.interaction.runId,
    interactionId: event.interaction.interactionId,
    response: resolved
  })
}

/**
 * Resolves one runtime interaction. Every branch responds to the runtime —
 * an unanswered interaction leaves the run stranded in `waiting_interaction`,
 * so malformed or unsupported kinds are denied rather than ignored.
 *
 * Approval decision order: settings auto-approve / an already-approved tool name
 * short-circuit the dialog; otherwise the user decides through the normal
 * approval UI and an approve also remembers the tool for the rest of the session.
 */
export async function resolveRuntimeInteraction(
  event: TsRuntimeInteractionEvent,
  context: RuntimeInteractionContext
): Promise<void> {
  const { sessionId } = context

  if (event.interaction.kind === 'question') {
    await resolveTsRuntimeQuestion(event, sessionId)
    return
  }
  if (event.interaction.kind === 'browser-tool') {
    await resolveTsRuntimeBrowserInteraction(event.interaction, sessionId)
    return
  }
  if (event.interaction.kind !== 'tool-approval') {
    await respondTsRuntimeInteraction({
      workspaceId: event.interaction.workspaceId,
      runId: event.interaction.runId,
      interactionId: event.interaction.interactionId,
      response: {
        approved: false,
        reason: `Unsupported TS runtime interaction: ${event.interaction.kind}`
      }
    })
    return
  }

  const request = normalizeRuntimeApprovalRequest({
    runId: event.interaction.runId,
    sessionId,
    toolCall: event.interaction.payload
  })
  if (!request) {
    await respondTsRuntimeInteraction({
      workspaceId: event.interaction.workspaceId,
      runId: event.interaction.runId,
      interactionId: event.interaction.interactionId,
      response: { approved: false, reason: 'Invalid TS runtime tool approval request' }
    })
    return
  }

  // High-risk desktop rules (Level 2) penetrate autoApprove and remote auto-approval.
  const penetratesAutoApprove = request.penetratesAutoApprove === true

  // A live unattended session may answer this approval on behalf of the absent
  // user. The main process refuses unless the run was submitted while that
  // session was already open, so a local run in the same window is never
  // auto-approved. Nothing is added to the local allowlist: when the session
  // ends the next approval asks a human again.
  if (
    !penetratesAutoApprove &&
    (await requestRemoteAutoApproval(event.interaction.runId, request.toolCall.name))
  ) {
    await respondTsRuntimeInteraction({
      workspaceId: event.interaction.workspaceId,
      runId: event.interaction.runId,
      interactionId: event.interaction.interactionId,
      response: { approved: true }
    })
    return
  }

  context.onApprovalPending?.(request.toolCall)
  const agentStore = useAgentStore.getState()
  const autoApprove =
    !penetratesAutoApprove &&
    (useSettingsStore.getState().autoApprove ||
      isToolCallRememberedApproved(request.toolCall, agentStore.approvedToolNames))
  // Always enqueue the pending tool call into the session bucket (foreground or background)
  // so background sessions never deadlock on an invisible approval request.
  if (!autoApprove) {
    agentStore.addToolCall(request.toolCall, sessionId)
  }
  const approved = autoApprove ? true : await agentStore.requestApproval(request.toolCall.id)

  await respondTsRuntimeInteraction({
    workspaceId: event.interaction.workspaceId,
    runId: event.interaction.runId,
    interactionId: event.interaction.interactionId,
    response: approved ? { approved: true } : { approved: false, reason: 'User denied permission' }
  })
}
