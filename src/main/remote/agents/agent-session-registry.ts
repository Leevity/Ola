import type {
  RemoteAgentApprovalItem,
  RemoteAgentProfileSummary,
  RemoteAgentProvider,
  RemoteAgentSessionSummary
} from '../../../shared/remote-agent-protocol'
import type { AgentProvider } from './agent-provider'
import {
  RemoteAgentError,
  type AgentCreateSessionInput,
  type AgentListResult,
  type AgentProviderAttachment,
  type AgentProviderContext,
  type AgentProviderSessionMapping,
  type AgentResolveApprovalInput
} from './agent-session-types'

export function buildPublicSessionId(
  provider: RemoteAgentProvider,
  providerSessionId: string
): string {
  const prefix = `${provider}:`
  return providerSessionId.startsWith(prefix) ? providerSessionId : `${prefix}${providerSessionId}`
}

export class AgentSessionRegistry {
  private readonly providers = new Map<RemoteAgentProvider, AgentProvider>()
  private readonly sessionMappings = new Map<string, AgentProviderSessionMapping>()
  private readonly profileProviders = new Map<string, RemoteAgentProvider>()

  register(provider: AgentProvider): void {
    this.providers.set(provider.kind, provider)
  }

  unregister(kind: RemoteAgentProvider): void {
    this.providers.delete(kind)
  }

  getProvider(kind: RemoteAgentProvider): AgentProvider | undefined {
    return this.providers.get(kind)
  }

  resolveMapping(publicSessionId: string): AgentProviderSessionMapping | undefined {
    return this.sessionMappings.get(publicSessionId)
  }

  async listProfiles(
    ctx: AgentProviderContext,
    workspaceId?: string
  ): Promise<AgentListResult<RemoteAgentProfileSummary>> {
    const items: RemoteAgentProfileSummary[] = []
    const degradedProviders: RemoteAgentProvider[] = []

    for (const provider of this.providers.values()) {
      try {
        const list = await provider.listProfiles(ctx, workspaceId)
        for (const profile of list) {
          this.profileProviders.set(profile.profileId, provider.kind)
          items.push(profile)
        }
      } catch {
        degradedProviders.push(provider.kind)
      }
    }

    return { items, degradedProviders }
  }

  async listSessions(
    ctx: AgentProviderContext,
    filter?: { workspaceId?: string }
  ): Promise<AgentListResult<RemoteAgentSessionSummary>> {
    const items: RemoteAgentSessionSummary[] = []
    const degradedProviders: RemoteAgentProvider[] = []

    for (const provider of this.providers.values()) {
      try {
        const rawList = await provider.listSessions(ctx, filter)
        for (const raw of rawList) {
          const publicSessionId = buildPublicSessionId(provider.kind, raw.sessionId)
          const normalized: RemoteAgentSessionSummary = {
            ...raw,
            sessionId: publicSessionId,
            provider: provider.kind
          }
          if (!this.isVisibleToContext(ctx, normalized, filter?.workspaceId)) {
            continue
          }
          this.sessionMappings.set(publicSessionId, {
            publicSessionId,
            provider: provider.kind,
            providerSessionId: raw.sessionId,
            workspaceId: normalized.workspaceId,
            epoch: normalized.epoch
          })
          items.push(normalized)
        }
      } catch {
        degradedProviders.push(provider.kind)
      }
    }

    items.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    return { items, degradedProviders }
  }

  async getSession(
    ctx: AgentProviderContext,
    publicSessionId: string
  ): Promise<RemoteAgentSessionSummary | undefined> {
    const mapping = this.sessionMappings.get(publicSessionId)
    if (mapping) {
      const provider = this.providers.get(mapping.provider)
      if (!provider) return undefined
      const raw = await provider.getSession(ctx, mapping.providerSessionId)
      if (!raw) {
        this.sessionMappings.delete(publicSessionId)
        return undefined
      }
      const normalized: RemoteAgentSessionSummary = {
        ...raw,
        sessionId: publicSessionId,
        provider: provider.kind
      }
      if (!this.isVisibleToContext(ctx, normalized)) return undefined
      mapping.epoch = normalized.epoch
      mapping.workspaceId = normalized.workspaceId
      return normalized
    }

    // Fallback: refresh from providers once in case session was just opened on desktop
    const { items } = await this.listSessions(ctx)
    return items.find((item) => item.sessionId === publicSessionId)
  }

  async createSession(
    ctx: AgentProviderContext,
    input: AgentCreateSessionInput
  ): Promise<RemoteAgentSessionSummary> {
    let providerKind = this.profileProviders.get(input.profileId)
    if (!providerKind) {
      await this.listProfiles(ctx, input.workspaceId)
      providerKind = this.profileProviders.get(input.profileId)
    }
    if (!providerKind) {
      throw new RemoteAgentError(
        'INVALID_REQUEST',
        `Unknown or unregistered agent profile: ${input.profileId}`
      )
    }
    const provider = this.providers.get(providerKind)
    if (!provider?.createSession) {
      throw new RemoteAgentError(
        'PROVIDER_UNAVAILABLE',
        `Provider ${providerKind} does not support session creation`
      )
    }
    const raw = await provider.createSession(ctx, input)
    const publicSessionId = buildPublicSessionId(provider.kind, raw.sessionId)
    const normalized: RemoteAgentSessionSummary = {
      ...raw,
      sessionId: publicSessionId,
      provider: provider.kind
    }
    this.sessionMappings.set(publicSessionId, {
      publicSessionId,
      provider: provider.kind,
      providerSessionId: raw.sessionId,
      workspaceId: normalized.workspaceId,
      epoch: normalized.epoch
    })
    return normalized
  }

  async attach(
    ctx: AgentProviderContext,
    publicSessionId: string
  ): Promise<AgentProviderAttachment> {
    const { provider, mapping } = await this.requireAuthorizedProvider(ctx, publicSessionId)
    const attachment = await provider.attach(ctx, mapping.providerSessionId)
    return {
      ...attachment,
      sessionId: publicSessionId,
      getSnapshot: async () => {
        const snap = await attachment.getSnapshot()
        return {
          ...snap,
          summary: {
            ...snap.summary,
            sessionId: publicSessionId,
            provider: provider.kind
          },
          pendingApprovals: snap.pendingApprovals.map((a) => ({ ...a, sessionId: publicSessionId }))
        }
      }
    }
  }

  async prompt(
    ctx: AgentProviderContext,
    publicSessionId: string,
    text: string,
    options?: { requestId?: string }
  ): Promise<{ runId?: string }> {
    const { provider, mapping } = await this.requireAuthorizedProvider(ctx, publicSessionId)
    if (!provider.prompt) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        `Provider ${provider.kind} does not support prompt`
      )
    }
    return provider.prompt(ctx, mapping.providerSessionId, text, options)
  }

  async cancel(ctx: AgentProviderContext, publicSessionId: string, runId?: string): Promise<void> {
    const { provider, mapping } = await this.requireAuthorizedProvider(ctx, publicSessionId)
    if (!provider.cancel) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        `Provider ${provider.kind} does not support cancel`
      )
    }
    await provider.cancel(ctx, mapping.providerSessionId, runId)
  }

  async listApprovals(
    ctx: AgentProviderContext,
    publicSessionId?: string
  ): Promise<RemoteAgentApprovalItem[]> {
    if (publicSessionId) {
      const { provider, mapping } = await this.requireAuthorizedProvider(ctx, publicSessionId)
      if (!provider.listApprovals) return []
      const items = await provider.listApprovals(ctx, mapping.providerSessionId)
      return items.map((item) => ({ ...item, sessionId: publicSessionId }))
    }

    const { items: visibleSessions } = await this.listSessions(ctx)
    const visibleByKey = new Map<string, string>()
    for (const s of visibleSessions) {
      const mapping = this.sessionMappings.get(s.sessionId)
      if (mapping) {
        visibleByKey.set(`${mapping.provider}::${mapping.providerSessionId}`, s.sessionId)
      }
    }

    const out: RemoteAgentApprovalItem[] = []
    for (const provider of this.providers.values()) {
      if (!provider.listApprovals) continue
      try {
        const items = await provider.listApprovals(ctx)
        for (const item of items) {
          const publicId = visibleByKey.get(`${provider.kind}::${item.sessionId}`)
          if (publicId) {
            out.push({ ...item, sessionId: publicId })
          }
        }
      } catch {
        // Degrade locally
      }
    }
    return out
  }

  async resolveApproval(
    ctx: AgentProviderContext,
    input: AgentResolveApprovalInput
  ): Promise<{ resolvedAt: string }> {
    const { provider, mapping } = await this.requireAuthorizedProvider(ctx, input.sessionId)
    if (!provider.resolveApproval) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        `Provider ${provider.kind} does not support approval resolution`
      )
    }
    return provider.resolveApproval(ctx, {
      ...input,
      sessionId: mapping.providerSessionId
    })
  }

  async terminalInput(
    ctx: AgentProviderContext,
    publicSessionId: string,
    data: string
  ): Promise<{ acceptedBytes: number }> {
    const { provider, mapping } = await this.requireAuthorizedProvider(ctx, publicSessionId)
    if (!provider.terminalInput) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        `Provider ${provider.kind} does not support terminal input`
      )
    }
    return provider.terminalInput(ctx, mapping.providerSessionId, data)
  }

  async terminalResize(
    ctx: AgentProviderContext,
    publicSessionId: string,
    cols: number,
    rows: number
  ): Promise<void> {
    const { provider, mapping } = await this.requireAuthorizedProvider(ctx, publicSessionId)
    if (!provider.terminalResize) {
      throw new RemoteAgentError(
        'CAPABILITY_DENIED',
        `Provider ${provider.kind} does not support terminal resize`
      )
    }
    await provider.terminalResize(ctx, mapping.providerSessionId, cols, rows)
  }

  private isVisibleToContext(
    ctx: AgentProviderContext,
    session: RemoteAgentSessionSummary,
    requestedWorkspaceId?: string
  ): boolean {
    if (requestedWorkspaceId && session.workspaceId !== requestedWorkspaceId) return false
    if (ctx.workspaceId && session.workspaceId !== ctx.workspaceId) return false
    if (ctx.sessionId && session.sessionId !== ctx.sessionId) return false
    if (ctx.canReadWorkspace && !ctx.canReadWorkspace(session.workspaceId)) return false
    if (ctx.canReadSession && !ctx.canReadSession(session)) return false
    return true
  }

  private async requireAuthorizedProvider(
    ctx: AgentProviderContext,
    publicSessionId: string
  ): Promise<{ provider: AgentProvider; mapping: AgentProviderSessionMapping }> {
    const summary = await this.getSession(ctx, publicSessionId)
    const mapping = this.sessionMappings.get(publicSessionId)
    if (!summary || !mapping) {
      throw new RemoteAgentError('SESSION_NOT_FOUND', `Session not found: ${publicSessionId}`)
    }
    const provider = this.providers.get(mapping.provider)
    if (!provider) {
      throw new RemoteAgentError(
        'PROVIDER_UNAVAILABLE',
        `Provider ${mapping.provider} is not available`
      )
    }
    return { provider, mapping }
  }
}
