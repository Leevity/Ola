import type {
  RemoteAgentHistoryItem,
  RemoteAgentProvider,
  RemoteAgentSessionSummary
} from '../../../shared/remote-agent-protocol'
import type { AgentSessionRegistry } from './agent-session-registry'
import { RemoteAgentError, type AgentProviderContext } from './agent-session-types'

export type AgentHistorySource = 'sqlite' | 'acp' | 'pty-window'

export interface AgentHistoryPageResult {
  sessionId: string
  items: RemoteAgentHistoryItem[]
  nextCursor?: string
  hasMore: boolean
  truncated: boolean
  source: AgentHistorySource
}

export interface AgentHistoryBackend {
  loadSqliteHistory?: (
    providerSessionId: string,
    beforeCursor: string | undefined,
    limit: number
  ) => Promise<{
    items: RemoteAgentHistoryItem[]
    nextCursor?: string
    hasMore: boolean
    truncated?: boolean
  }>
  loadAcpHistory?: (
    providerSessionId: string,
    beforeCursor: string | undefined,
    limit: number
  ) => Promise<{
    items: RemoteAgentHistoryItem[]
    nextCursor?: string
    hasMore: boolean
    truncated?: boolean
  }>
  loadPtyWindow?: (
    providerSessionId: string,
    beforeCursor: string | undefined,
    limit: number
  ) => Promise<{
    items: RemoteAgentHistoryItem[]
    nextCursor?: string
    hasMore: boolean
    truncated?: boolean
  }>
  resumeSession?: (
    provider: RemoteAgentProvider,
    providerSessionId: string,
    workspaceId: string
  ) => Promise<boolean>
}

export function sourceForProvider(provider: RemoteAgentProvider): AgentHistorySource {
  switch (provider) {
    case 'ola-runtime':
      return 'sqlite'
    case 'external-acp':
      return 'acp'
    case 'local-pty':
    case 'ssh-pty':
      return 'pty-window'
  }
}

export class AgentHistoryProvider {
  constructor(
    private readonly registry: AgentSessionRegistry,
    private readonly backend: AgentHistoryBackend = {}
  ) {}

  async getHistoryPage(
    ctx: AgentProviderContext,
    publicSessionId: string,
    options?: { beforeCursor?: string; limit?: number }
  ): Promise<AgentHistoryPageResult> {
    const summary = await this.registry.getSession(ctx, publicSessionId)
    const mapping = this.registry.resolveMapping(publicSessionId)
    if (!summary || !mapping) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${publicSessionId}`)
    }

    const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
    const source = sourceForProvider(mapping.provider)

    if (source === 'sqlite' && this.backend.loadSqliteHistory) {
      const page = await this.backend.loadSqliteHistory(
        mapping.providerSessionId,
        options?.beforeCursor,
        limit
      )
      return {
        sessionId: publicSessionId,
        items: page.items,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        hasMore: page.hasMore,
        truncated: page.truncated ?? false,
        source
      }
    }

    if (source === 'acp' && this.backend.loadAcpHistory) {
      const page = await this.backend.loadAcpHistory(
        mapping.providerSessionId,
        options?.beforeCursor,
        limit
      )
      return {
        sessionId: publicSessionId,
        items: page.items,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        hasMore: page.hasMore,
        truncated: page.truncated ?? false,
        source
      }
    }

    if (source === 'pty-window' && this.backend.loadPtyWindow) {
      const page = await this.backend.loadPtyWindow(
        mapping.providerSessionId,
        options?.beforeCursor,
        limit
      )
      return {
        sessionId: publicSessionId,
        items: page.items,
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
        hasMore: page.hasMore,
        truncated: page.truncated ?? true,
        source
      }
    }

    // Fallback: project from provider attachment snapshot when backend reader is not bound
    const attachment = await this.registry.attach(ctx, publicSessionId)
    try {
      const snapshot = await attachment.getSnapshot()
      const entries = snapshot.entries.map(
        (e): RemoteAgentHistoryItem => ({
          id: e.id,
          role: e.role,
          text: e.text,
          timestamp: e.timestamp,
          seq: e.seq,
          ...(e.toolCallId ? { toolCallId: e.toolCallId } : {}),
          ...(e.toolName ? { toolName: e.toolName } : {}),
          ...(e.toolStatus ? { toolStatus: e.toolStatus } : {})
        })
      )
      const endIndex = options?.beforeCursor
        ? entries.findIndex((item) => item.id === options.beforeCursor)
        : entries.length
      const sliceEnd = endIndex < 0 ? entries.length : endIndex
      const sliceStart = Math.max(0, sliceEnd - limit)
      const items = entries.slice(sliceStart, sliceEnd)
      return {
        sessionId: publicSessionId,
        items,
        ...(sliceStart > 0 && items[0] ? { nextCursor: items[0].id } : {}),
        hasMore: sliceStart > 0,
        truncated: source === 'pty-window',
        source
      }
    } finally {
      await attachment.detach()
    }
  }

  async resumeSession(
    ctx: AgentProviderContext,
    workspaceId: string,
    publicSessionId: string
  ): Promise<{ sessionId: string; restored: boolean; summary?: RemoteAgentSessionSummary }> {
    const existing = await this.registry.getSession(ctx, publicSessionId)
    if (existing) {
      if (existing.workspaceId !== workspaceId) {
        throw new RemoteAgentError('WORKSPACE_FORBIDDEN', 'Workspace mismatch for session resume')
      }
      return { sessionId: publicSessionId, restored: true, summary: existing }
    }

    const colonIdx = publicSessionId.indexOf(':')
    if (colonIdx > 0 && this.backend.resumeSession) {
      const provider = publicSessionId.slice(0, colonIdx) as RemoteAgentProvider
      const rawId = publicSessionId.slice(colonIdx + 1)
      const ok = await this.backend.resumeSession(provider, rawId, workspaceId)
      if (ok) {
        const refreshed = await this.registry.getSession(ctx, publicSessionId)
        return {
          sessionId: publicSessionId,
          restored: Boolean(refreshed),
          ...(refreshed ? { summary: refreshed } : {})
        }
      }
    }

    return { sessionId: publicSessionId, restored: false }
  }
}
