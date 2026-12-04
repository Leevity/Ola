export type AcpSessionStatus =
  | 'starting'
  | 'ready'
  | 'running'
  | 'waiting_permission'
  | 'cancelling'
  | 'hibernated'
  | 'disconnected'
  | 'closed'

export type AcpPermissionDecision = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
export type AcpToolCategory = 'shell' | 'edit' | 'read' | 'search' | 'mcp' | 'other'

export interface AcpCreateSessionInput {
  workspaceId: string
  projectId?: string
  agentId: string
  cwd: string
  providerId?: string
  modelId?: string
  permissionMode?: 'standard' | 'approve-edits' | 'read-only' | 'full-access'
  resumeSessionId?: string
  mcpServerIds?: string[]
}

export interface AcpPermissionRequest {
  requestId: string
  sessionId: string
  toolName: string
  title: string
  rawInput?: Record<string, unknown>
  options: Array<{ optionId: string; label: string; kind: AcpPermissionDecision }>
}

export interface AcpNormalizedUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
}

export type AcpSessionEvent =
  | { type: 'acp:status'; sessionId: string; status: AcpSessionStatus; reason?: string }
  | {
      type: 'acp:delta'
      sessionId: string
      messageId: string
      channel: 'text' | 'thought'
      text: string
    }
  | {
      type: 'acp:tool_call'
      sessionId: string
      callId: string
      name: string
      category: AcpToolCategory
      status: 'pending' | 'running' | 'completed' | 'failed'
      inputSummary?: string
      outputSummary?: string
      diffPaths?: string[]
    }
  | { type: 'acp:permission_request'; sessionId: string; request: AcpPermissionRequest }
  | { type: 'acp:usage'; sessionId: string; usage: AcpNormalizedUsage }
  | { type: 'acp:turn_done'; sessionId: string; stopReason: string }
