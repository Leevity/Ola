import { OLA_REMOTE_RPC_VERSION } from './remote-terminal-protocol'
export { OLA_REMOTE_RPC_VERSION }

export const MAX_REMOTE_AGENT_FRAME_BYTES = 65_536
export const DEFAULT_MAX_SUBSCRIPTIONS = 8

export const REMOTE_AGENT_FEATURES = [
  'agent-session-v1',
  'stream-replay-v1',
  'approval-v1',
  'request-status-v1',
  'history-v1',
  'task-queue-v1',
  'terminal-lease-v1',
  'ssh-pty-v1',
  'task-routing-v1',
  'push-notifications-v1',
  'audit-v1'
] as const
export type RemoteAgentFeature = (typeof REMOTE_AGENT_FEATURES)[number]

export const REMOTE_AGENT_PROVIDERS = [
  'ola-runtime',
  'external-acp',
  'local-pty',
  'ssh-pty'
] as const
export type RemoteAgentProvider = (typeof REMOTE_AGENT_PROVIDERS)[number]

export const REMOTE_AGENT_EXECUTION_STATES = [
  'starting',
  'idle',
  'queued',
  'running',
  'waiting_input',
  'waiting_approval',
  'cancelling',
  'completed',
  'failed',
  'exited',
  'unknown'
] as const
export type RemoteAgentExecutionState = (typeof REMOTE_AGENT_EXECUTION_STATES)[number]

export const REMOTE_AGENT_TRANSPORT_STATES = [
  'connecting',
  'authorizing',
  'syncing',
  'ready',
  'reconnecting',
  'offline',
  'revoked'
] as const
export type RemoteAgentTransportState = (typeof REMOTE_AGENT_TRANSPORT_STATES)[number]

export const REMOTE_AGENT_ACTIONS = [
  'session.read',
  'session.create',
  'session.prompt',
  'session.cancel',
  'session.resume',
  'terminal.read',
  'terminal.input',
  'terminal.resize',
  'approval.resolve',
  'history.read',
  'task.submit',
  'task.cancel',
  'task.route',
  'task.reassign',
  'audit.read',
  'notification.ack'
] as const
export type RemoteAgentAction = (typeof REMOTE_AGENT_ACTIONS)[number]

export const REMOTE_AGENT_STATE_SOURCES = ['runtime', 'acp', 'process', 'heuristic'] as const
export type RemoteAgentStateSource = (typeof REMOTE_AGENT_STATE_SOURCES)[number]

export const REMOTE_AGENT_EVENT_TYPES = [
  'session.updated',
  'message.delta',
  'message.completed',
  'tool.started',
  'tool.completed',
  'tool.failed',
  'approval.pending',
  'approval.resolved',
  'run.started',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'terminal.output',
  'terminal.raw',
  'terminal.exited'
] as const
export type RemoteAgentEventType = (typeof REMOTE_AGENT_EVENT_TYPES)[number]

export const REMOTE_AGENT_REQUEST_OUTCOMES = [
  'accepted',
  'running',
  'completed',
  'rejected',
  'failed',
  'unknown'
] as const
export type RemoteAgentRequestOutcome = (typeof REMOTE_AGENT_REQUEST_OUTCOMES)[number]

export const REMOTE_AGENT_APPROVAL_DECISIONS = ['approve', 'deny'] as const
export type RemoteAgentApprovalDecision = (typeof REMOTE_AGENT_APPROVAL_DECISIONS)[number]

export const REMOTE_AGENT_ERROR_CODES = [
  'AUTH_REQUIRED',
  'TOKEN_EXPIRED',
  'DEVICE_FORBIDDEN',
  'CAPABILITY_DENIED',
  'WORKSPACE_FORBIDDEN',
  'SESSION_NOT_FOUND',
  'SESSION_EXITED',
  'SESSION_BUSY',
  'LEASE_CONFLICT',
  'EPOCH_MISMATCH',
  'STREAM_GAP',
  'REQUEST_OUTCOME_UNKNOWN',
  'IDEMPOTENCY_CONFLICT',
  'APPROVAL_ALREADY_RESOLVED',
  'APPROVAL_EXPIRED',
  'PROTOCOL_UNSUPPORTED',
  'RATE_LIMITED',
  'NODE_OFFLINE',
  'NODE_INELIGIBLE',
  'TASK_OWNERSHIP_CONFLICT',
  'PROVIDER_UNAVAILABLE',
  'INVALID_REQUEST',
  'INTERNAL_ERROR'
] as const
export type RemoteAgentErrorCode = (typeof REMOTE_AGENT_ERROR_CODES)[number]

export interface RemoteAgentScope {
  workspaceId?: string
  sessionId?: string
  actions: RemoteAgentAction[]
}

export interface RemoteAgentGrant {
  sub: string
  sourceNodeId: string
  targetNodeId: string
  scope: RemoteAgentScope
  jti: string
  exp: number
}

export interface RemoteAgentWorkspaceSummary {
  workspaceId: string
  label: string
  capabilities: RemoteAgentAction[]
}

export interface RemoteAgentProfileSummary {
  profileId: string
  provider: RemoteAgentProvider
  name: string
  description?: string
  capabilities: RemoteAgentAction[]
  supportsConcurrentRuns?: boolean
}

export interface RemoteAgentSessionSummary {
  sessionId: string
  nodeId: string
  workspaceId: string
  workspaceLabel: string
  provider: RemoteAgentProvider
  agentName: string
  title: string
  state: RemoteAgentExecutionState
  stateSource: RemoteAgentStateSource
  capabilities: RemoteAgentAction[]
  activeRunId?: string
  pendingApprovalCount: number
  epoch: string
  revision: number
  createdAt: string
  updatedAt: string
  conversationMode?: string
}

export interface RemoteAgentCursor {
  streamId: string
  epoch: string
  seq: number
}

export interface RemoteAgentMutation {
  requestId: string
  grantId: string
  workspaceId: string
  sessionId: string
  expectedEpoch: string
}

export interface RemoteAgentApprovalItem {
  approvalId: string
  sessionId: string
  runId: string
  revision: number
  risk: 'low' | 'medium' | 'high'
  scope: string
  toolName: string
  summary: string
  expiresAt: string
  allowedActions: RemoteAgentApprovalDecision[]
  requiresLocalConfirmation?: boolean
}

export interface RemoteAgentSnapshotEntry {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'approval' | 'terminal'
  text: string
  timestamp: string
  seq: number
  toolCallId?: string
  toolName?: string
  toolStatus?: 'started' | 'completed' | 'failed'
}

export interface RemoteAgentLimits {
  maxSubscriptions: number
  maxFrameBytes: number
}

export const REMOTE_AGENT_TASK_STATES = [
  'queued',
  'running',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'unknown'
] as const
export type RemoteAgentTaskState = (typeof REMOTE_AGENT_TASK_STATES)[number]

export interface RemoteAgentTaskSummary {
  taskId: string
  nodeId: string
  workspaceId: string
  profileId: string
  promptPreview: string
  state: RemoteAgentTaskState
  priority: number
  sessionId?: string
  runId?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
}

export interface RemoteAgentHistoryItem {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'approval' | 'terminal' | 'system'
  text: string
  timestamp: string
  seq?: number
  toolCallId?: string
  toolName?: string
  toolStatus?: 'started' | 'completed' | 'failed'
}

export interface RemoteTerminalLeaseInfo {
  leaseId: string
  sessionId: string
  mode: 'read-only' | 'read-write'
  generation: number
  expiresAt: string
}

export interface RedactedAgentSessionSummary {
  nodeId: string
  sessionId: string
  workspaceId: string
  title: string
  provider: RemoteAgentProvider
  agentName: string
  state: RemoteAgentExecutionState
  pendingApprovalCount: number
  updatedAt: string
  revision: number
  stale?: boolean
}

export const REMOTE_AGENT_ROUTING_POLICIES = ['pinned', 'least_loaded'] as const
export type RemoteAgentRoutingPolicy = (typeof REMOTE_AGENT_ROUTING_POLICIES)[number]

export const REMOTE_AGENT_AUDIT_DECISIONS = ['allowed', 'denied', 'error'] as const
export type RemoteAgentAuditDecision = (typeof REMOTE_AGENT_AUDIT_DECISIONS)[number]

export interface RemoteAgentAuditEntry {
  entryId: string
  requestId: string
  actorDeviceId: string
  targetDeviceId: string
  sessionId?: string
  taskId?: string
  runId?: string
  action: string
  decision: RemoteAgentAuditDecision
  summary: string
  timestamp: string
}

export const REMOTE_AGENT_NOTIFICATION_EVENT_TYPES = [
  'approval.pending',
  'run.completed',
  'run.failed',
  'task.completed',
  'task.failed'
] as const
export type RemoteAgentNotificationEventType =
  (typeof REMOTE_AGENT_NOTIFICATION_EVENT_TYPES)[number]

export interface RemoteAgentNotificationPayload {
  notificationId: string
  nodeId: string
  sessionId?: string
  taskId?: string
  approvalId?: string
  eventType: RemoteAgentNotificationEventType
  expiresAt?: string
  createdAt: string
}

export interface RemoteAgentEventMessage extends RemoteAgentCursor {
  version: typeof OLA_REMOTE_RPC_VERSION
  kind: 'agent.event'
  subscriptionId: string
  sessionId: string
  timestamp: string
  eventType: RemoteAgentEventType
  payload: Record<string, unknown>
}

export interface RemoteAgentErrorMessage {
  version: typeof OLA_REMOTE_RPC_VERSION
  kind: 'agent.error'
  requestId?: string
  code: RemoteAgentErrorCode
  retryable: boolean
  message: string
}

export type RemoteAgentRpcRequest =
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.hello'
      requestId: string
      ticket: string
      features: RemoteAgentFeature[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.grant.bind'
      requestId: string
      ticket: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.workspace.list'
      requestId: string
      grantId: string
      workspaceId?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.profile.list'
      requestId: string
      grantId: string
      workspaceId?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.list'
      requestId: string
      grantId: string
      workspaceId?: string
      cursor?: string
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.create'
      requestId: string
      grantId: string
      workspaceId: string
      profileId: string
      title?: string
      initialPrompt?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.attach'
      requestId: string
      grantId: string
      sessionId: string
      cursors?: RemoteAgentCursor[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.detach'
      requestId: string
      grantId: string
      subscriptionId: string
    }
  | ({
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.prompt'
      text: string
    } & RemoteAgentMutation)
  | ({
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.cancel'
      runId?: string
    } & RemoteAgentMutation)
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.approval.list'
      requestId: string
      grantId: string
      sessionId?: string
    }
  | ({
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.approval.resolve'
      approvalId: string
      runId: string
      decision: RemoteAgentApprovalDecision
      revision: number
    } & RemoteAgentMutation)
  | ({
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.terminal.input'
      data: string
      leaseId: string
    } & RemoteAgentMutation)
  | ({
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.terminal.resize'
      cols: number
      rows: number
      leaseId: string
    } & RemoteAgentMutation)
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.stream.ack'
      grantId: string
      subscriptionId: string
      cursor: RemoteAgentCursor
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.request.status'
      requestId: string
      grantId: string
      originalRequestId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.resume'
      requestId: string
      grantId: string
      workspaceId: string
      sessionId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.history.page'
      requestId: string
      grantId: string
      sessionId: string
      beforeCursor?: string
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.submit'
      requestId: string
      grantId: string
      workspaceId: string
      profileId: string
      prompt: string
      priority?: number
      sessionId?: string
      assistantId?: string
      ticketId?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.ticket.list'
      requestId: string
      grantId: string
      workspaceId?: string
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.ticket.get'
      requestId: string
      grantId: string
      ticketId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.handoff.list'
      requestId: string
      grantId: string
      ticketId?: string
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.orchestrator.confirm'
      requestId: string
      grantId: string
      approvalId: string
      decision: 'approve' | 'reject'
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.artifact.list'
      requestId: string
      grantId: string
      workspaceId?: string
      ticketId?: string
      handoffId?: string
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.artifact.get'
      requestId: string
      grantId: string
      artifactId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.list'
      requestId: string
      grantId: string
      workspaceId?: string
      states?: RemoteAgentTaskState[]
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.cancel'
      requestId: string
      grantId: string
      taskId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.lease.acquire'
      requestId: string
      grantId: string
      workspaceId: string
      sessionId: string
      mode: 'read-only' | 'read-write'
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.lease.release'
      requestId: string
      grantId: string
      sessionId: string
      leaseId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.route'
      requestId: string
      grantId: string
      workspaceId: string
      profileId: string
      prompt: string
      targetNodeId?: string
      routingPolicy?: RemoteAgentRoutingPolicy
      priority?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.reassign'
      requestId: string
      grantId: string
      taskId: string
      fromNodeId: string
      toNodeId: string
      expectedOwnershipVersion: number
      confirmed: true
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.audit.query'
      requestId: string
      grantId: string
      nodeId?: string
      sessionId?: string
      action?: string
      since?: string
      limit?: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.notification.ack'
      requestId: string
      grantId: string
      notificationId: string
    }

export type RemoteAgentRpcResponse =
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.ready'
      requestId: string
      connectionEpoch: string
      grantId: string
      expiresAt: string
      features: RemoteAgentFeature[]
      permissions: RemoteAgentAction[]
      limits: RemoteAgentLimits
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.grant.bind.ok'
      requestId: string
      grantId: string
      expiresAt: string
      permissions: RemoteAgentAction[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.workspace.list.ok'
      requestId: string
      items: RemoteAgentWorkspaceSummary[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.profile.list.ok'
      requestId: string
      items: RemoteAgentProfileSummary[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.list.ok'
      requestId: string
      items: RemoteAgentSessionSummary[]
      nextCursor?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.create.ok'
      requestId: string
      summary: RemoteAgentSessionSummary
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.attach.ok'
      requestId: string
      subscriptionId: string
      sessionId: string
      epoch: string
      leaseId?: string
      summary: RemoteAgentSessionSummary
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.detach.ok'
      requestId: string
      subscriptionId: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.request.accepted'
      requestId: string
      sessionId: string
      runId?: string
      acceptedAt: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.approval.list.ok'
      requestId: string
      items: RemoteAgentApprovalItem[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.approval.resolve.ok'
      requestId: string
      approvalId: string
      runId: string
      decision: RemoteAgentApprovalDecision
      revision: number
      resolvedAt: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.terminal.input.ok'
      requestId: string
      acceptedBytes: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.terminal.resize.ok'
      requestId: string
      cols: number
      rows: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.request.status.ok'
      requestId: string
      originalRequestId: string
      status: RemoteAgentRequestOutcome
      runId?: string
      errorCode?: RemoteAgentErrorCode
      message?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.snapshot'
      subscriptionId: string
      sessionId: string
      streamId: string
      epoch: string
      highWaterSeq: number
      summary: RemoteAgentSessionSummary
      entries: RemoteAgentSnapshotEntry[]
      pendingApprovals: RemoteAgentApprovalItem[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.live'
      subscriptionId: string
      sessionId: string
      streamId: string
      epoch: string
      seq: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.stream.gap'
      subscriptionId: string
      sessionId: string
      streamId: string
      epoch: string
      requestedSeq: number
      firstAvailableSeq: number
      recoverable: boolean
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.session.resume.ok'
      requestId: string
      sessionId: string
      restored: boolean
      summary?: RemoteAgentSessionSummary
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.history.page.ok'
      requestId: string
      sessionId: string
      items: RemoteAgentHistoryItem[]
      nextCursor?: string
      hasMore: boolean
      truncated: boolean
      source: 'sqlite' | 'acp' | 'pty-window'
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.submit.ok'
      requestId: string
      task: RemoteAgentTaskSummary
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.list.ok'
      requestId: string
      items: RemoteAgentTaskSummary[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.cancel.ok'
      requestId: string
      taskId: string
      state: RemoteAgentTaskState
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.lease.acquire.ok'
      requestId: string
      lease: RemoteTerminalLeaseInfo
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.lease.release.ok'
      requestId: string
      leaseId: string
      ok: boolean
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.route.ok'
      requestId: string
      task: RemoteAgentTaskSummary
      assignedNodeId: string
      ownershipVersion: number
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.task.reassign.ok'
      requestId: string
      taskId: string
      fromNodeId: string
      toNodeId: string
      ownershipVersion: number
      reassignedAt: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.audit.query.ok'
      requestId: string
      items: RemoteAgentAuditEntry[]
      hasMore: boolean
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.notification.ack.ok'
      requestId: string
      notificationId: string
      acknowledgedAt: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.ticket.list.ok'
      requestId: string
      items: Record<string, unknown>[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.ticket.get.ok'
      requestId: string
      ticket: Record<string, unknown> | null
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.handoff.list.ok'
      requestId: string
      items: Record<string, unknown>[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.orchestrator.confirm.ok'
      requestId: string
      approvalId: string
      ok: boolean
      ticketId?: string
      stepId?: string
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.artifact.list.ok'
      requestId: string
      items: Record<string, unknown>[]
    }
  | {
      version: typeof OLA_REMOTE_RPC_VERSION
      kind: 'agent.artifact.get.ok'
      requestId: string
      artifact: Record<string, unknown> | null
      content?: string
    }
  | RemoteAgentEventMessage
  | RemoteAgentErrorMessage

export type RemoteAgentRpcMessage = RemoteAgentRpcRequest | RemoteAgentRpcResponse

export type ParseRemoteAgentRpcResult =
  | { ok: true; message: RemoteAgentRpcMessage }
  | {
      ok: false
      code: RemoteAgentErrorCode
      retryable: boolean
      message: string
      requestId?: string
    }

const FEATURE_SET = new Set<string>(REMOTE_AGENT_FEATURES)
const PROVIDER_SET = new Set<string>(REMOTE_AGENT_PROVIDERS)
const EXECUTION_SET = new Set<string>(REMOTE_AGENT_EXECUTION_STATES)
const ACTION_SET = new Set<string>(REMOTE_AGENT_ACTIONS)
const STATE_SOURCE_SET = new Set<string>(REMOTE_AGENT_STATE_SOURCES)
const EVENT_TYPE_SET = new Set<string>(REMOTE_AGENT_EVENT_TYPES)
const OUTCOME_SET = new Set<string>(REMOTE_AGENT_REQUEST_OUTCOMES)
const DECISION_SET = new Set<string>(REMOTE_AGENT_APPROVAL_DECISIONS)
const ERROR_CODE_SET = new Set<string>(REMOTE_AGENT_ERROR_CODES)
const TASK_STATE_SET = new Set<string>(REMOTE_AGENT_TASK_STATES)
const LEASE_MODE_SET = new Set<string>(['read-only', 'read-write'])
const HISTORY_SOURCE_SET = new Set<string>(['sqlite', 'acp', 'pty-window'])
const ROUTING_POLICY_SET = new Set<string>(REMOTE_AGENT_ROUTING_POLICIES)
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

const FORBIDDEN_CREATE_FIELDS = ['executable', 'args', 'env', 'cwd', 'command', 'path'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function asNonEmptyString(value: unknown, maxLen = 4096): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || value.length > maxLen) return null
  return trimmed
}

function asSafeNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null
  return value
}

function asSafePositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
  return value
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 10 || value.length > 64) return false
  return Number.isFinite(Date.parse(value))
}

function fail(
  code: RemoteAgentErrorCode,
  message: string,
  requestId?: string,
  retryable = false
): ParseRemoteAgentRpcResult {
  return {
    ok: false,
    code,
    retryable,
    message,
    ...(requestId ? { requestId } : {})
  }
}

export function isRemoteAgentRpcKind(kind: unknown): kind is RemoteAgentRpcMessage['kind'] {
  return typeof kind === 'string' && kind.startsWith('agent.')
}

export function parseRemoteAgentScope(raw: unknown): RemoteAgentScope | null {
  if (!isRecord(raw)) return null
  if (!Array.isArray(raw.actions) || raw.actions.length === 0) return null
  const actions: RemoteAgentAction[] = []
  const seen = new Set<string>()
  for (const item of raw.actions) {
    if (typeof item !== 'string' || !ACTION_SET.has(item)) return null
    if (!seen.has(item)) {
      seen.add(item)
      actions.push(item as RemoteAgentAction)
    }
  }
  let workspaceId: string | undefined
  if (raw.workspaceId !== undefined) {
    const parsed = asNonEmptyString(raw.workspaceId, 256)
    if (!parsed) return null
    workspaceId = parsed
  }
  let sessionId: string | undefined
  if (raw.sessionId !== undefined) {
    const parsed = asNonEmptyString(raw.sessionId, 256)
    if (!parsed) return null
    sessionId = parsed
  }
  return {
    ...(workspaceId ? { workspaceId } : {}),
    ...(sessionId ? { sessionId } : {}),
    actions
  }
}

export function parseRemoteAgentCursor(raw: unknown): RemoteAgentCursor | null {
  if (!isRecord(raw)) return null
  const streamId = asNonEmptyString(raw.streamId, 256)
  const epoch = asNonEmptyString(raw.epoch, 128)
  const seq = asSafeNonNegativeInt(raw.seq)
  if (!streamId || !epoch || seq === null) return null
  return { streamId, epoch, seq }
}

function parseMutationFields(raw: Record<string, unknown>): RemoteAgentMutation | null {
  const requestId = asNonEmptyString(raw.requestId, 256)
  const grantId = asNonEmptyString(raw.grantId, 256)
  const workspaceId = asNonEmptyString(raw.workspaceId, 256)
  const sessionId = asNonEmptyString(raw.sessionId, 256)
  const expectedEpoch = asNonEmptyString(raw.expectedEpoch, 128)
  if (!requestId || !grantId || !workspaceId || !sessionId || !expectedEpoch) return null
  return { requestId, grantId, workspaceId, sessionId, expectedEpoch }
}

function parseActionsArray(raw: unknown): RemoteAgentAction[] | null {
  if (!Array.isArray(raw)) return null
  const out: RemoteAgentAction[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !ACTION_SET.has(item)) return null
    out.push(item as RemoteAgentAction)
  }
  return out
}

function parseFeaturesArray(raw: unknown): RemoteAgentFeature[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null
  const out: RemoteAgentFeature[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !FEATURE_SET.has(item)) return null
    out.push(item as RemoteAgentFeature)
  }
  return out
}

export function parseRemoteAgentSessionSummary(raw: unknown): RemoteAgentSessionSummary | null {
  if (!isRecord(raw)) return null
  const sessionId = asNonEmptyString(raw.sessionId, 256)
  const nodeId = asNonEmptyString(raw.nodeId, 256)
  const workspaceId = asNonEmptyString(raw.workspaceId, 256)
  const workspaceLabel = asNonEmptyString(raw.workspaceLabel, 256)
  const agentName = asNonEmptyString(raw.agentName, 256)
  const title = asNonEmptyString(raw.title, 512)
  const epoch = asNonEmptyString(raw.epoch, 128)
  const revision = asSafeNonNegativeInt(raw.revision)
  const pendingApprovalCount = asSafeNonNegativeInt(raw.pendingApprovalCount)
  const capabilities = parseActionsArray(raw.capabilities)
  if (
    !sessionId ||
    !nodeId ||
    !workspaceId ||
    !workspaceLabel ||
    !agentName ||
    !title ||
    !epoch ||
    revision === null ||
    pendingApprovalCount === null ||
    !capabilities ||
    typeof raw.provider !== 'string' ||
    !PROVIDER_SET.has(raw.provider) ||
    typeof raw.state !== 'string' ||
    !EXECUTION_SET.has(raw.state) ||
    typeof raw.stateSource !== 'string' ||
    !STATE_SOURCE_SET.has(raw.stateSource) ||
    !isIsoTimestamp(raw.createdAt) ||
    !isIsoTimestamp(raw.updatedAt)
  ) {
    return null
  }
  const activeRunId =
    raw.activeRunId === undefined ? undefined : (asNonEmptyString(raw.activeRunId, 256) ?? null)
  if (activeRunId === null) return null
  const conversationMode =
    raw.conversationMode === undefined
      ? undefined
      : (asNonEmptyString(raw.conversationMode, 64) ?? null)
  if (conversationMode === null) return null

  return {
    sessionId,
    nodeId,
    workspaceId,
    workspaceLabel,
    provider: raw.provider as RemoteAgentProvider,
    agentName,
    title,
    state: raw.state as RemoteAgentExecutionState,
    stateSource: raw.stateSource as RemoteAgentStateSource,
    capabilities,
    ...(activeRunId ? { activeRunId } : {}),
    pendingApprovalCount,
    epoch,
    revision,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    ...(conversationMode ? { conversationMode } : {})
  }
}

export function validateRemoteAgentEventPayload(
  eventType: RemoteAgentEventType,
  payload: unknown
): payload is Record<string, unknown> {
  if (!isRecord(payload)) return false
  switch (eventType) {
    case 'session.updated':
      return parseRemoteAgentSessionSummary(payload.summary) !== null
    case 'message.delta':
    case 'message.completed':
      return asNonEmptyString(payload.messageId, 256) !== null && typeof payload.text === 'string'
    case 'tool.started':
    case 'tool.completed':
    case 'tool.failed':
      return (
        asNonEmptyString(payload.toolCallId, 256) !== null &&
        asNonEmptyString(payload.name, 256) !== null &&
        typeof payload.status === 'string'
      )
    case 'approval.pending':
      return (
        asNonEmptyString(payload.approvalId, 256) !== null &&
        asNonEmptyString(payload.runId, 256) !== null &&
        asSafeNonNegativeInt(payload.revision) !== null &&
        typeof payload.risk === 'string' &&
        typeof payload.scope === 'string' &&
        isIsoTimestamp(payload.expiresAt) &&
        Array.isArray(payload.allowedActions)
      )
    case 'approval.resolved':
      return (
        asNonEmptyString(payload.approvalId, 256) !== null &&
        asNonEmptyString(payload.runId, 256) !== null &&
        asSafeNonNegativeInt(payload.revision) !== null &&
        typeof payload.decision === 'string' &&
        DECISION_SET.has(payload.decision)
      )
    case 'run.started':
    case 'run.completed':
    case 'run.failed':
    case 'run.cancelled':
      return asNonEmptyString(payload.runId, 256) !== null
    case 'terminal.output':
      return typeof payload.data === 'string'
    case 'terminal.raw': {
      const startOffset = asSafeNonNegativeInt(payload.startOffset)
      const endOffset = asSafeNonNegativeInt(payload.endOffset)
      return (
        payload.encoding === 'base64' &&
        startOffset !== null &&
        endOffset !== null &&
        endOffset >= startOffset &&
        typeof payload.data === 'string' &&
        payload.data.length > 0 &&
        BASE64_PATTERN.test(payload.data)
      )
    }
    case 'terminal.exited':
      return asSafeNonNegativeInt(payload.exitCode) !== null
  }
}

export function parseRemoteAgentRpc(
  raw: unknown,
  options?: { maxFrameBytes?: number }
): ParseRemoteAgentRpcResult {
  const maxFrameBytes = options?.maxFrameBytes ?? MAX_REMOTE_AGENT_FRAME_BYTES

  if (!isRecord(raw)) {
    return fail('INVALID_REQUEST', 'RPC payload must be a JSON object')
  }

  const requestId =
    typeof raw.requestId === 'string' && raw.requestId.trim() ? raw.requestId.trim() : undefined

  // Validate frame size before deep parsing
  let serializedBytes: number
  try {
    serializedBytes = Buffer.byteLength(JSON.stringify(raw), 'utf8')
  } catch {
    return fail('INVALID_REQUEST', 'RPC payload is not serializable JSON', requestId)
  }
  if (serializedBytes > maxFrameBytes) {
    return fail(
      'INVALID_REQUEST',
      `RPC frame exceeds max size of ${maxFrameBytes} bytes`,
      requestId
    )
  }

  if (raw.version !== OLA_REMOTE_RPC_VERSION) {
    return fail(
      'PROTOCOL_UNSUPPORTED',
      `Unsupported RPC version: ${String(raw.version ?? '')}`,
      requestId
    )
  }

  const kind = typeof raw.kind === 'string' ? raw.kind : ''
  if (!kind.startsWith('agent.')) {
    return fail('PROTOCOL_UNSUPPORTED', `Unknown agent RPC kind: ${kind}`, requestId)
  }

  switch (kind) {
    case 'agent.hello': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const ticket = asNonEmptyString(raw.ticket, 8192)
      const features = parseFeaturesArray(raw.features)
      if (!reqId || !ticket || !features) {
        return fail(
          'INVALID_REQUEST',
          'agent.hello requires requestId, ticket, and features',
          requestId
        )
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, ticket, features }
      }
    }

    case 'agent.grant.bind': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const ticket = asNonEmptyString(raw.ticket, 8192)
      if (!reqId || !ticket) {
        return fail('INVALID_REQUEST', 'agent.grant.bind requires requestId and ticket', requestId)
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, ticket }
      }
    }

    case 'agent.workspace.list':
    case 'agent.profile.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      if (!reqId || !grantId) {
        return fail('INVALID_REQUEST', `${kind} requires requestId and grantId`, requestId)
      }
      const workspaceId =
        raw.workspaceId === undefined ? undefined : asNonEmptyString(raw.workspaceId, 256)
      if (raw.workspaceId !== undefined && !workspaceId) {
        return fail('INVALID_REQUEST', 'workspaceId must be a non-empty string', reqId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(workspaceId ? { workspaceId } : {})
        }
      }
    }

    case 'agent.session.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      if (!reqId || !grantId) {
        return fail(
          'INVALID_REQUEST',
          'agent.session.list requires requestId and grantId',
          requestId
        )
      }
      const workspaceId =
        raw.workspaceId === undefined ? undefined : asNonEmptyString(raw.workspaceId, 256)
      const cursor = raw.cursor === undefined ? undefined : asNonEmptyString(raw.cursor, 256)
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      if (
        (raw.workspaceId !== undefined && !workspaceId) ||
        (raw.cursor !== undefined && !cursor) ||
        (raw.limit !== undefined && (limit === null || limit === undefined || limit > 200))
      ) {
        return fail(
          'INVALID_REQUEST',
          'Invalid agent.session.list pagination or filter fields',
          reqId
        )
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(cursor ? { cursor } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.session.create': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId = asNonEmptyString(raw.workspaceId, 256)
      const profileId = asNonEmptyString(raw.profileId, 256)
      if (!reqId || !grantId || !workspaceId || !profileId) {
        return fail(
          'INVALID_REQUEST',
          'agent.session.create requires requestId, grantId, workspaceId, and profileId',
          requestId
        )
      }
      for (const forbidden of FORBIDDEN_CREATE_FIELDS) {
        if (forbidden in raw && raw[forbidden] !== undefined) {
          return fail(
            'INVALID_REQUEST',
            `agent.session.create forbids untrusted field: ${forbidden}`,
            reqId
          )
        }
      }
      const title = raw.title === undefined ? undefined : asNonEmptyString(raw.title, 256)
      const initialPrompt =
        raw.initialPrompt === undefined ? undefined : asNonEmptyString(raw.initialPrompt, 32_768)
      if (
        (raw.title !== undefined && !title) ||
        (raw.initialPrompt !== undefined && !initialPrompt)
      ) {
        return fail('INVALID_REQUEST', 'Invalid optional title or initialPrompt', reqId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          workspaceId,
          profileId,
          ...(title ? { title } : {}),
          ...(initialPrompt ? { initialPrompt } : {})
        }
      }
    }

    case 'agent.session.attach': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      if (!reqId || !grantId || !sessionId) {
        return fail(
          'INVALID_REQUEST',
          'agent.session.attach requires requestId, grantId, and sessionId',
          requestId
        )
      }
      let cursors: RemoteAgentCursor[] | undefined
      if (raw.cursors !== undefined) {
        if (!Array.isArray(raw.cursors) || raw.cursors.length > 16) {
          return fail('INVALID_REQUEST', 'cursors must be an array of at most 16 cursors', reqId)
        }
        cursors = []
        for (const item of raw.cursors) {
          const parsed = parseRemoteAgentCursor(item)
          if (!parsed) {
            return fail('INVALID_REQUEST', 'Invalid cursor entry in agent.session.attach', reqId)
          }
          cursors.push(parsed)
        }
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          sessionId,
          ...(cursors ? { cursors } : {})
        }
      }
    }

    case 'agent.session.detach': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const subscriptionId = asNonEmptyString(raw.subscriptionId, 256)
      if (!reqId || !grantId || !subscriptionId) {
        return fail(
          'INVALID_REQUEST',
          'agent.session.detach requires requestId, grantId, and subscriptionId',
          requestId
        )
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          subscriptionId
        }
      }
    }

    case 'agent.prompt': {
      const mutation = parseMutationFields(raw)
      const text = asNonEmptyString(raw.text, 48_000)
      if (!mutation || !text) {
        return fail(
          'INVALID_REQUEST',
          'agent.prompt requires full mutation fields and non-empty text',
          requestId
        )
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, ...mutation, text }
      }
    }

    case 'agent.cancel': {
      const mutation = parseMutationFields(raw)
      if (!mutation) {
        return fail('INVALID_REQUEST', 'agent.cancel requires full mutation fields', requestId)
      }
      const runId = raw.runId === undefined ? undefined : asNonEmptyString(raw.runId, 256)
      if (raw.runId !== undefined && !runId) {
        return fail('INVALID_REQUEST', 'runId must be a non-empty string', mutation.requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          ...mutation,
          ...(runId ? { runId } : {})
        }
      }
    }

    case 'agent.approval.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      if (!reqId || !grantId) {
        return fail(
          'INVALID_REQUEST',
          'agent.approval.list requires requestId and grantId',
          requestId
        )
      }
      const sessionId =
        raw.sessionId === undefined ? undefined : asNonEmptyString(raw.sessionId, 256)
      if (raw.sessionId !== undefined && !sessionId) {
        return fail('INVALID_REQUEST', 'sessionId must be a non-empty string', reqId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(sessionId ? { sessionId } : {})
        }
      }
    }

    case 'agent.approval.resolve': {
      const mutation = parseMutationFields(raw)
      const approvalId = asNonEmptyString(raw.approvalId, 256)
      const runId = asNonEmptyString(raw.runId, 256)
      const revision = asSafeNonNegativeInt(raw.revision)
      const decision =
        typeof raw.decision === 'string' && DECISION_SET.has(raw.decision)
          ? (raw.decision as RemoteAgentApprovalDecision)
          : null
      if (!mutation || !approvalId || !runId || revision === null || !decision) {
        return fail(
          'INVALID_REQUEST',
          'agent.approval.resolve requires full mutation fields, approvalId, runId, decision, and revision',
          requestId
        )
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          ...mutation,
          approvalId,
          runId,
          decision,
          revision
        }
      }
    }

    case 'agent.terminal.input': {
      const mutation = parseMutationFields(raw)
      const leaseId = asNonEmptyString(raw.leaseId, 256)
      if (!mutation || !leaseId || typeof raw.data !== 'string' || raw.data.length === 0) {
        return fail(
          'INVALID_REQUEST',
          'agent.terminal.input requires full mutation fields, leaseId, and non-empty data',
          requestId
        )
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, ...mutation, leaseId, data: raw.data }
      }
    }

    case 'agent.terminal.resize': {
      const mutation = parseMutationFields(raw)
      const leaseId = asNonEmptyString(raw.leaseId, 256)
      const cols = asSafePositiveInt(raw.cols)
      const rows = asSafePositiveInt(raw.rows)
      if (!mutation || !leaseId || cols === null || rows === null || cols > 500 || rows > 200) {
        return fail(
          'INVALID_REQUEST',
          'agent.terminal.resize requires full mutation fields, leaseId, and bounded cols/rows',
          requestId
        )
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, ...mutation, leaseId, cols, rows }
      }
    }

    case 'agent.stream.ack': {
      const grantId = asNonEmptyString(raw.grantId, 256)
      const subscriptionId = asNonEmptyString(raw.subscriptionId, 256)
      const cursor = parseRemoteAgentCursor(raw.cursor)
      if (!grantId || !subscriptionId || !cursor) {
        return fail(
          'INVALID_REQUEST',
          'agent.stream.ack requires grantId, subscriptionId, and cursor'
        )
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, grantId, subscriptionId, cursor }
      }
    }

    case 'agent.request.status': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const originalRequestId = asNonEmptyString(raw.originalRequestId, 256)
      if (!reqId || !grantId || !originalRequestId) {
        return fail(
          'INVALID_REQUEST',
          'agent.request.status requires requestId, grantId, and originalRequestId',
          requestId
        )
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          originalRequestId
        }
      }
    }

    case 'agent.ready': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const connectionEpoch = asNonEmptyString(raw.connectionEpoch, 128)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const features = parseFeaturesArray(raw.features)
      const permissions = parseActionsArray(raw.permissions)
      const limits = isRecord(raw.limits)
        ? {
            maxSubscriptions: asSafePositiveInt(raw.limits.maxSubscriptions),
            maxFrameBytes: asSafePositiveInt(raw.limits.maxFrameBytes)
          }
        : null
      if (
        !reqId ||
        !connectionEpoch ||
        !grantId ||
        !isIsoTimestamp(raw.expiresAt) ||
        !features ||
        !permissions ||
        !limits ||
        limits.maxSubscriptions === null ||
        limits.maxFrameBytes === null
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.ready payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          connectionEpoch,
          grantId,
          expiresAt: raw.expiresAt,
          features,
          permissions,
          limits: {
            maxSubscriptions: limits.maxSubscriptions,
            maxFrameBytes: limits.maxFrameBytes
          }
        }
      }
    }

    case 'agent.request.accepted': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const runId = raw.runId === undefined ? undefined : asNonEmptyString(raw.runId, 256)
      if (
        !reqId ||
        !sessionId ||
        !isIsoTimestamp(raw.acceptedAt) ||
        (raw.runId !== undefined && !runId)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.request.accepted payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          sessionId,
          ...(runId ? { runId } : {}),
          acceptedAt: raw.acceptedAt
        }
      }
    }

    case 'agent.request.status.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const originalRequestId = asNonEmptyString(raw.originalRequestId, 256)
      const status =
        typeof raw.status === 'string' && OUTCOME_SET.has(raw.status)
          ? (raw.status as RemoteAgentRequestOutcome)
          : null
      if (!reqId || !originalRequestId || !status) {
        return fail('INVALID_REQUEST', 'Invalid agent.request.status.ok payload', requestId)
      }
      const runId = raw.runId === undefined ? undefined : asNonEmptyString(raw.runId, 256)
      const errorCode =
        raw.errorCode === undefined
          ? undefined
          : typeof raw.errorCode === 'string' && ERROR_CODE_SET.has(raw.errorCode)
            ? (raw.errorCode as RemoteAgentErrorCode)
            : null
      if ((raw.runId !== undefined && !runId) || errorCode === null) {
        return fail('INVALID_REQUEST', 'Invalid optional status fields', reqId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          originalRequestId,
          status,
          ...(runId ? { runId } : {}),
          ...(errorCode ? { errorCode } : {}),
          ...(typeof raw.message === 'string' ? { message: raw.message } : {})
        }
      }
    }

    case 'agent.event': {
      const subscriptionId = asNonEmptyString(raw.subscriptionId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const streamId = asNonEmptyString(raw.streamId, 256)
      const epoch = asNonEmptyString(raw.epoch, 128)
      const seq = asSafePositiveInt(raw.seq)
      const eventType =
        typeof raw.eventType === 'string' && EVENT_TYPE_SET.has(raw.eventType)
          ? (raw.eventType as RemoteAgentEventType)
          : null
      if (
        !subscriptionId ||
        !sessionId ||
        !streamId ||
        !epoch ||
        seq === null ||
        !isIsoTimestamp(raw.timestamp) ||
        !eventType ||
        !validateRemoteAgentEventPayload(eventType, raw.payload)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.event frame')
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          subscriptionId,
          sessionId,
          streamId,
          epoch,
          seq,
          timestamp: raw.timestamp,
          eventType,
          payload: raw.payload
        }
      }
    }

    case 'agent.stream.gap': {
      const subscriptionId = asNonEmptyString(raw.subscriptionId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const streamId = asNonEmptyString(raw.streamId, 256)
      const epoch = asNonEmptyString(raw.epoch, 128)
      const requestedSeq = asSafeNonNegativeInt(raw.requestedSeq)
      const firstAvailableSeq = asSafePositiveInt(raw.firstAvailableSeq)
      if (
        !subscriptionId ||
        !sessionId ||
        !streamId ||
        !epoch ||
        requestedSeq === null ||
        firstAvailableSeq === null ||
        typeof raw.recoverable !== 'boolean'
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.stream.gap frame')
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          subscriptionId,
          sessionId,
          streamId,
          epoch,
          requestedSeq,
          firstAvailableSeq,
          recoverable: raw.recoverable
        }
      }
    }

    case 'agent.session.live': {
      const subscriptionId = asNonEmptyString(raw.subscriptionId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const streamId = asNonEmptyString(raw.streamId, 256)
      const epoch = asNonEmptyString(raw.epoch, 128)
      const seq = asSafeNonNegativeInt(raw.seq)
      if (!subscriptionId || !sessionId || !streamId || !epoch || seq === null) {
        return fail('INVALID_REQUEST', 'Invalid agent.session.live frame')
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          subscriptionId,
          sessionId,
          streamId,
          epoch,
          seq
        }
      }
    }

    case 'agent.error': {
      const code =
        typeof raw.code === 'string' && ERROR_CODE_SET.has(raw.code)
          ? (raw.code as RemoteAgentErrorCode)
          : null
      const msg = asNonEmptyString(raw.message, 2048)
      if (!code || !msg || typeof raw.retryable !== 'boolean') {
        return fail('INVALID_REQUEST', 'Invalid agent.error frame', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          ...(requestId ? { requestId } : {}),
          code,
          retryable: raw.retryable,
          message: msg
        }
      }
    }

    case 'agent.session.resume': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId = asNonEmptyString(raw.workspaceId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      if (!reqId || !grantId || !workspaceId || !sessionId) {
        return fail(
          'INVALID_REQUEST',
          'agent.session.resume requires requestId, grantId, workspaceId, and sessionId',
          requestId
        )
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          workspaceId,
          sessionId
        }
      }
    }

    case 'agent.session.resume.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const summary =
        raw.summary === undefined ? undefined : parseRemoteAgentSessionSummary(raw.summary)
      if (
        !reqId ||
        !sessionId ||
        typeof raw.restored !== 'boolean' ||
        (raw.summary !== undefined && !summary)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.session.resume.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          sessionId,
          restored: raw.restored,
          ...(summary ? { summary } : {})
        }
      }
    }

    case 'agent.history.page': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const beforeCursor =
        raw.beforeCursor === undefined ? undefined : asNonEmptyString(raw.beforeCursor, 256)
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      if (
        !reqId ||
        !grantId ||
        !sessionId ||
        (raw.beforeCursor !== undefined && !beforeCursor) ||
        (raw.limit !== undefined && (limit === null || limit === undefined || limit > 200))
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.history.page payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          sessionId,
          ...(beforeCursor ? { beforeCursor } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.history.page.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const nextCursor =
        raw.nextCursor === undefined ? undefined : asNonEmptyString(raw.nextCursor, 256)
      if (
        !reqId ||
        !sessionId ||
        !Array.isArray(raw.items) ||
        typeof raw.hasMore !== 'boolean' ||
        typeof raw.truncated !== 'boolean' ||
        typeof raw.source !== 'string' ||
        !HISTORY_SOURCE_SET.has(raw.source) ||
        (raw.nextCursor !== undefined && !nextCursor)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.history.page.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          sessionId,
          items: raw.items as RemoteAgentHistoryItem[],
          ...(nextCursor ? { nextCursor } : {}),
          hasMore: raw.hasMore,
          truncated: raw.truncated,
          source: raw.source as 'sqlite' | 'acp' | 'pty-window'
        }
      }
    }

    case 'agent.task.submit': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId = asNonEmptyString(raw.workspaceId, 256)
      const profileId = asNonEmptyString(raw.profileId, 256)
      const prompt = asNonEmptyString(raw.prompt, 48_000)
      const priority = raw.priority === undefined ? undefined : asSafeNonNegativeInt(raw.priority)
      const sessionId =
        raw.sessionId === undefined ? undefined : asNonEmptyString(raw.sessionId, 256)
      const assistantId =
        raw.assistantId === undefined ? undefined : asNonEmptyString(raw.assistantId, 256)
      const ticketId =
        raw.ticketId === undefined ? undefined : asNonEmptyString(raw.ticketId, 256)
      if (
        !reqId ||
        !grantId ||
        !workspaceId ||
        !profileId ||
        !prompt ||
        (raw.priority !== undefined &&
          (priority === null || priority === undefined || priority > 100)) ||
        (raw.sessionId !== undefined && !sessionId) ||
        (raw.assistantId !== undefined && !assistantId) ||
        (raw.ticketId !== undefined && !ticketId)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.submit payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          workspaceId,
          profileId,
          prompt,
          ...(priority !== undefined && priority !== null ? { priority } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(assistantId ? { assistantId } : {}),
          ...(ticketId ? { ticketId } : {})
        }
      }
    }

    case 'agent.ticket.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId =
        raw.workspaceId === undefined ? undefined : asNonEmptyString(raw.workspaceId, 256)
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      if (!reqId || !grantId || (raw.workspaceId !== undefined && !workspaceId)) {
        return fail('INVALID_REQUEST', 'Invalid agent.ticket.list payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.ticket.get': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const ticketId = asNonEmptyString(raw.ticketId, 256)
      if (!reqId || !grantId || !ticketId) {
        return fail('INVALID_REQUEST', 'Invalid agent.ticket.get payload', requestId)
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, grantId, ticketId }
      }
    }

    case 'agent.handoff.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const ticketId = raw.ticketId === undefined ? undefined : asNonEmptyString(raw.ticketId, 256)
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      if (!reqId || !grantId || (raw.ticketId !== undefined && !ticketId)) {
        return fail('INVALID_REQUEST', 'Invalid agent.handoff.list payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(ticketId ? { ticketId } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.orchestrator.confirm': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const approvalId = asNonEmptyString(raw.approvalId, 256)
      const decision =
        raw.decision === 'approve' || raw.decision === 'reject' ? raw.decision : null
      if (!reqId || !grantId || !approvalId || !decision) {
        return fail('INVALID_REQUEST', 'Invalid agent.orchestrator.confirm payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          approvalId,
          decision
        }
      }
    }

    case 'agent.artifact.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId =
        raw.workspaceId === undefined ? undefined : asNonEmptyString(raw.workspaceId, 256)
      const ticketId = raw.ticketId === undefined ? undefined : asNonEmptyString(raw.ticketId, 256)
      const handoffId =
        raw.handoffId === undefined ? undefined : asNonEmptyString(raw.handoffId, 256)
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      if (!reqId || !grantId) {
        return fail('INVALID_REQUEST', 'Invalid agent.artifact.list payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(ticketId ? { ticketId } : {}),
          ...(handoffId ? { handoffId } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.artifact.get': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const artifactId = asNonEmptyString(raw.artifactId, 256)
      if (!reqId || !grantId || !artifactId) {
        return fail('INVALID_REQUEST', 'Invalid agent.artifact.get payload', requestId)
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, grantId, artifactId }
      }
    }

    case 'agent.task.submit.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      if (!reqId || !isRecord(raw.task) || !asNonEmptyString(raw.task.taskId, 256)) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.submit.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          task: raw.task as unknown as RemoteAgentTaskSummary
        }
      }
    }

    case 'agent.task.list': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId =
        raw.workspaceId === undefined ? undefined : asNonEmptyString(raw.workspaceId, 256)
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      let states: RemoteAgentTaskState[] | undefined
      if (raw.states !== undefined) {
        if (!Array.isArray(raw.states)) {
          return fail('INVALID_REQUEST', 'states must be an array', reqId ?? requestId)
        }
        states = []
        for (const item of raw.states) {
          if (typeof item !== 'string' || !TASK_STATE_SET.has(item)) {
            return fail('INVALID_REQUEST', 'Invalid task state filter', reqId ?? requestId)
          }
          states.push(item as RemoteAgentTaskState)
        }
      }
      if (
        !reqId ||
        !grantId ||
        (raw.workspaceId !== undefined && !workspaceId) ||
        (raw.limit !== undefined && (limit === null || limit === undefined || limit > 200))
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.list payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(states ? { states } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.task.list.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      if (!reqId || !Array.isArray(raw.items)) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.list.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          items: raw.items as RemoteAgentTaskSummary[]
        }
      }
    }

    case 'agent.task.cancel': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const taskId = asNonEmptyString(raw.taskId, 256)
      if (!reqId || !grantId || !taskId) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.cancel payload', requestId)
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, grantId, taskId }
      }
    }

    case 'agent.task.cancel.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const taskId = asNonEmptyString(raw.taskId, 256)
      const state =
        typeof raw.state === 'string' && TASK_STATE_SET.has(raw.state)
          ? (raw.state as RemoteAgentTaskState)
          : null
      if (!reqId || !taskId || !state) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.cancel.ok payload', requestId)
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, taskId, state }
      }
    }

    case 'agent.lease.acquire': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId = asNonEmptyString(raw.workspaceId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const mode =
        typeof raw.mode === 'string' && LEASE_MODE_SET.has(raw.mode)
          ? (raw.mode as 'read-only' | 'read-write')
          : null
      if (!reqId || !grantId || !workspaceId || !sessionId || !mode) {
        return fail('INVALID_REQUEST', 'Invalid agent.lease.acquire payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          workspaceId,
          sessionId,
          mode
        }
      }
    }

    case 'agent.lease.acquire.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const lease = isRecord(raw.lease) ? raw.lease : null
      const leaseId = lease ? asNonEmptyString(lease.leaseId, 256) : null
      const sessionId = lease ? asNonEmptyString(lease.sessionId, 256) : null
      const generation = lease ? asSafePositiveInt(lease.generation) : null
      const mode =
        lease && typeof lease.mode === 'string' && LEASE_MODE_SET.has(lease.mode)
          ? (lease.mode as 'read-only' | 'read-write')
          : null
      if (
        !reqId ||
        !lease ||
        !leaseId ||
        !sessionId ||
        generation === null ||
        !mode ||
        !isIsoTimestamp(lease.expiresAt)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.lease.acquire.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          lease: {
            leaseId,
            sessionId,
            mode,
            generation,
            expiresAt: lease.expiresAt
          }
        }
      }
    }

    case 'agent.lease.release': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const sessionId = asNonEmptyString(raw.sessionId, 256)
      const leaseId = asNonEmptyString(raw.leaseId, 256)
      if (!reqId || !grantId || !sessionId || !leaseId) {
        return fail('INVALID_REQUEST', 'Invalid agent.lease.release payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          sessionId,
          leaseId
        }
      }
    }

    case 'agent.lease.release.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const leaseId = asNonEmptyString(raw.leaseId, 256)
      if (!reqId || !leaseId || typeof raw.ok !== 'boolean') {
        return fail('INVALID_REQUEST', 'Invalid agent.lease.release.ok payload', requestId)
      }
      return {
        ok: true,
        message: { version: OLA_REMOTE_RPC_VERSION, kind, requestId: reqId, leaseId, ok: raw.ok }
      }
    }

    case 'agent.task.route': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const workspaceId = asNonEmptyString(raw.workspaceId, 256)
      const profileId = asNonEmptyString(raw.profileId, 256)
      const prompt = asNonEmptyString(raw.prompt, 48_000)
      const targetNodeId =
        raw.targetNodeId === undefined ? undefined : asNonEmptyString(raw.targetNodeId, 256)
      const routingPolicy =
        raw.routingPolicy === undefined
          ? undefined
          : typeof raw.routingPolicy === 'string' && ROUTING_POLICY_SET.has(raw.routingPolicy)
            ? (raw.routingPolicy as RemoteAgentRoutingPolicy)
            : null
      const priority = raw.priority === undefined ? undefined : asSafeNonNegativeInt(raw.priority)
      if (
        !reqId ||
        !grantId ||
        !workspaceId ||
        !profileId ||
        !prompt ||
        (raw.targetNodeId !== undefined && !targetNodeId) ||
        routingPolicy === null ||
        (raw.priority !== undefined &&
          (priority === null || priority === undefined || priority > 100))
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.route payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          workspaceId,
          profileId,
          prompt,
          ...(targetNodeId ? { targetNodeId } : {}),
          ...(routingPolicy ? { routingPolicy } : {}),
          ...(priority !== undefined && priority !== null ? { priority } : {})
        }
      }
    }

    case 'agent.task.route.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const assignedNodeId = asNonEmptyString(raw.assignedNodeId, 256)
      const ownershipVersion = asSafePositiveInt(raw.ownershipVersion)
      if (
        !reqId ||
        !assignedNodeId ||
        ownershipVersion === null ||
        !isRecord(raw.task) ||
        !asNonEmptyString(raw.task.taskId, 256)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.route.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          task: raw.task as unknown as RemoteAgentTaskSummary,
          assignedNodeId,
          ownershipVersion
        }
      }
    }

    case 'agent.task.reassign': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const taskId = asNonEmptyString(raw.taskId, 256)
      const fromNodeId = asNonEmptyString(raw.fromNodeId, 256)
      const toNodeId = asNonEmptyString(raw.toNodeId, 256)
      const expectedOwnershipVersion = asSafePositiveInt(raw.expectedOwnershipVersion)
      if (
        !reqId ||
        !grantId ||
        !taskId ||
        !fromNodeId ||
        !toNodeId ||
        expectedOwnershipVersion === null ||
        raw.confirmed !== true
      ) {
        return fail(
          'INVALID_REQUEST',
          'agent.task.reassign requires confirmed: true and valid ownership fields',
          requestId
        )
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          taskId,
          fromNodeId,
          toNodeId,
          expectedOwnershipVersion,
          confirmed: true
        }
      }
    }

    case 'agent.task.reassign.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const taskId = asNonEmptyString(raw.taskId, 256)
      const fromNodeId = asNonEmptyString(raw.fromNodeId, 256)
      const toNodeId = asNonEmptyString(raw.toNodeId, 256)
      const ownershipVersion = asSafePositiveInt(raw.ownershipVersion)
      if (
        !reqId ||
        !taskId ||
        !fromNodeId ||
        !toNodeId ||
        ownershipVersion === null ||
        !isIsoTimestamp(raw.reassignedAt)
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.task.reassign.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          taskId,
          fromNodeId,
          toNodeId,
          ownershipVersion,
          reassignedAt: raw.reassignedAt
        }
      }
    }

    case 'agent.audit.query': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const nodeId = raw.nodeId === undefined ? undefined : asNonEmptyString(raw.nodeId, 256)
      const sessionId =
        raw.sessionId === undefined ? undefined : asNonEmptyString(raw.sessionId, 256)
      const action = raw.action === undefined ? undefined : asNonEmptyString(raw.action, 128)
      const since =
        raw.since === undefined ? undefined : isIsoTimestamp(raw.since) ? raw.since : null
      const limit = raw.limit === undefined ? undefined : asSafePositiveInt(raw.limit)
      if (
        !reqId ||
        !grantId ||
        (raw.nodeId !== undefined && !nodeId) ||
        (raw.sessionId !== undefined && !sessionId) ||
        (raw.action !== undefined && !action) ||
        since === null ||
        (raw.limit !== undefined && (limit === null || limit === undefined || limit > 200))
      ) {
        return fail('INVALID_REQUEST', 'Invalid agent.audit.query payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          ...(nodeId ? { nodeId } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(action ? { action } : {}),
          ...(since ? { since } : {}),
          ...(limit !== undefined && limit !== null ? { limit } : {})
        }
      }
    }

    case 'agent.audit.query.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      if (!reqId || !Array.isArray(raw.items) || typeof raw.hasMore !== 'boolean') {
        return fail('INVALID_REQUEST', 'Invalid agent.audit.query.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          items: raw.items as RemoteAgentAuditEntry[],
          hasMore: raw.hasMore
        }
      }
    }

    case 'agent.notification.ack': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const grantId = asNonEmptyString(raw.grantId, 256)
      const notificationId = asNonEmptyString(raw.notificationId, 256)
      if (!reqId || !grantId || !notificationId) {
        return fail('INVALID_REQUEST', 'Invalid agent.notification.ack payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          grantId,
          notificationId
        }
      }
    }

    case 'agent.notification.ack.ok': {
      const reqId = asNonEmptyString(raw.requestId, 256)
      const notificationId = asNonEmptyString(raw.notificationId, 256)
      if (!reqId || !notificationId || !isIsoTimestamp(raw.acknowledgedAt)) {
        return fail('INVALID_REQUEST', 'Invalid agent.notification.ack.ok payload', requestId)
      }
      return {
        ok: true,
        message: {
          version: OLA_REMOTE_RPC_VERSION,
          kind,
          requestId: reqId,
          notificationId,
          acknowledgedAt: raw.acknowledgedAt
        }
      }
    }

    default:
      return fail('PROTOCOL_UNSUPPORTED', `Unsupported agent RPC kind: ${kind}`, requestId)
  }
}

export function createRemoteAgentError(
  code: RemoteAgentErrorCode,
  message: string,
  options?: { requestId?: string; retryable?: boolean }
): RemoteAgentErrorMessage {
  return {
    version: OLA_REMOTE_RPC_VERSION,
    kind: 'agent.error',
    ...(options?.requestId ? { requestId: options.requestId } : {}),
    code,
    retryable: options?.retryable ?? false,
    message
  }
}
