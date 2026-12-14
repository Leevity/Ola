import type {
  RemoteAgentAction,
  RemoteAgentApprovalDecision,
  RemoteAgentApprovalItem,
  RemoteAgentErrorCode,
  RemoteAgentEventType,
  RemoteAgentProfileSummary,
  RemoteAgentProvider,
  RemoteAgentSessionSummary,
  RemoteAgentSnapshotEntry
} from '../../../shared/remote-agent-protocol'

export class RemoteAgentError extends Error {
  readonly code: RemoteAgentErrorCode
  readonly retryable: boolean

  constructor(code: RemoteAgentErrorCode, message: string, retryable = false) {
    super(message)
    this.name = 'RemoteAgentError'
    this.code = code
    this.retryable = retryable
  }
}

export interface AgentProviderContext {
  accountId: string
  sourceNodeId: string
  targetNodeId: string
  connectionId: string
  grantId: string
  workspaceId?: string
  sessionId?: string
  allowedActions: ReadonlySet<RemoteAgentAction>
  canReadWorkspace?: (workspaceId: string) => boolean
  canReadSession?: (session: RemoteAgentSessionSummary) => boolean
}

export interface AgentCreateSessionInput {
  workspaceId: string
  workspaceRootPath: string
  profileId: string
  title?: string
  initialPrompt?: string
}

export interface AgentProviderStreamEvent {
  streamId: string
  epoch: string
  seq?: number
  timestamp: string
  eventType: RemoteAgentEventType
  payload: Record<string, unknown>
}

export interface AgentProviderSnapshot {
  streamId: string
  epoch: string
  highWaterSeq: number
  firstAvailableSeq: number
  summary: RemoteAgentSessionSummary
  entries: RemoteAgentSnapshotEntry[]
  pendingApprovals: RemoteAgentApprovalItem[]
}

export interface AgentProviderAttachment {
  sessionId: string
  streamId: string
  epoch: string
  getSnapshot: () => Promise<AgentProviderSnapshot> | AgentProviderSnapshot
  getEventsAfter?: (
    afterSeq: number
  ) =>
    | Promise<{
        events: AgentProviderStreamEvent[]
        firstAvailableSeq: number
        highWaterSeq: number
      }>
    | { events: AgentProviderStreamEvent[]; firstAvailableSeq: number; highWaterSeq: number }
  subscribe: (listener: (event: AgentProviderStreamEvent) => void) => () => void
  detach: () => Promise<void> | void
}

export interface AgentResolveApprovalInput {
  sessionId: string
  approvalId: string
  runId: string
  decision: RemoteAgentApprovalDecision
  revision: number
}

export interface AgentProviderSessionMapping {
  publicSessionId: string
  provider: RemoteAgentProvider
  providerSessionId: string
  workspaceId: string
  epoch: string
}

export interface AgentListResult<T> {
  items: T[]
  degradedProviders: RemoteAgentProvider[]
}

export type AgentProfileListItem = RemoteAgentProfileSummary
