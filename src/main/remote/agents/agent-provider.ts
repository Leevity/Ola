import type {
  RemoteAgentApprovalItem,
  RemoteAgentProfileSummary,
  RemoteAgentProvider,
  RemoteAgentSessionSummary
} from '../../../shared/remote-agent-protocol'
import type {
  AgentCreateSessionInput,
  AgentProviderAttachment,
  AgentProviderContext,
  AgentResolveApprovalInput
} from './agent-session-types'

export interface AgentProvider {
  readonly kind: RemoteAgentProvider
  listProfiles(
    ctx: AgentProviderContext,
    workspaceId?: string
  ): Promise<RemoteAgentProfileSummary[]> | RemoteAgentProfileSummary[]
  listSessions(
    ctx: AgentProviderContext,
    filter?: { workspaceId?: string }
  ): Promise<RemoteAgentSessionSummary[]> | RemoteAgentSessionSummary[]
  getSession(
    ctx: AgentProviderContext,
    providerSessionId: string
  ): Promise<RemoteAgentSessionSummary | undefined> | RemoteAgentSessionSummary | undefined
  createSession?(
    ctx: AgentProviderContext,
    input: AgentCreateSessionInput
  ): Promise<RemoteAgentSessionSummary>
  attach(ctx: AgentProviderContext, providerSessionId: string): Promise<AgentProviderAttachment>
  prompt?(
    ctx: AgentProviderContext,
    providerSessionId: string,
    text: string,
    options?: { requestId?: string }
  ): Promise<{ runId?: string }>
  cancel?(ctx: AgentProviderContext, providerSessionId: string, runId?: string): Promise<void>
  listApprovals?(
    ctx: AgentProviderContext,
    providerSessionId?: string
  ): Promise<RemoteAgentApprovalItem[]> | RemoteAgentApprovalItem[]
  resolveApproval?(
    ctx: AgentProviderContext,
    input: AgentResolveApprovalInput
  ): Promise<{ resolvedAt: string }>
  terminalInput?(
    ctx: AgentProviderContext,
    providerSessionId: string,
    data: string
  ): Promise<{ acceptedBytes: number }>
  terminalResize?(
    ctx: AgentProviderContext,
    providerSessionId: string,
    cols: number,
    rows: number
  ): Promise<void>
}
