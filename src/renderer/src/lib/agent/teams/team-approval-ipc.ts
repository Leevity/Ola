import type { TeamRuntimePlanApprovalResponsePayload } from '../../../../../shared/team-runtime-types'
import { useTeamStore } from '../../../stores/team-store'
import { appendTeamRuntimeMessage } from './runtime-client'

export const approvalRequestToToolCallId = new Map<string, string>()

export async function sendApprovalResponse(params: {
  requestId: string
  approved: boolean
  to: string
  summary?: string
}): Promise<void> {
  const team = useTeamStore.getState().activeTeam
  if (!team) return

  approvalRequestToToolCallId.delete(params.requestId)

  await appendTeamRuntimeMessage({
    teamName: team.name,
    message: {
      id: `perm-res-${params.requestId}-${Date.now()}`,
      from: 'lead',
      to: params.to,
      type: 'permission_response',
      content: JSON.stringify({ approved: params.approved, requestId: params.requestId }),
      summary: params.summary,
      timestamp: Date.now()
    }
  })
}

export async function sendPlanApprovalResponse(params: {
  requestId: string
  approved: boolean
  to: string
  feedback?: string
}): Promise<void> {
  const team = useTeamStore.getState().activeTeam
  if (!team) return

  const payload: TeamRuntimePlanApprovalResponsePayload = {
    requestId: params.requestId,
    approved: params.approved,
    ...(params.feedback ? { feedback: params.feedback } : {})
  }

  await appendTeamRuntimeMessage({
    teamName: team.name,
    message: {
      id: `plan-res-${params.requestId}-${Date.now()}`,
      from: 'lead',
      to: params.to,
      type: 'plan_approval_response',
      content: JSON.stringify(payload),
      summary: params.approved ? 'Leader approved plan' : 'Leader rejected plan',
      timestamp: Date.now()
    }
  })
}
