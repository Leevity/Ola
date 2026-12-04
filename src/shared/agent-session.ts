import type { AcpSessionStatus } from './acp/contracts'
import type { RunStatus } from './runtime/contracts'

export type AgentBackend = 'runtime' | 'acp'

export type UnifiedAgentSessionStatus = RunStatus | AcpSessionStatus

/**
 * Backend-agnostic session metadata shared across Main, Renderer, Channels, Hooks, and DB layers
 * so callers do not fork separate session abstractions between built-in runtime and ACP CLIs.
 */
export interface UnifiedAgentSession {
  id: string
  backend: AgentBackend
  workspaceId: string
  projectId?: string
  cwd: string
  status: UnifiedAgentSessionStatus
  agentId?: string
  resumeSessionId?: string
  createdAt: number
  lastActivityAt: number
}
