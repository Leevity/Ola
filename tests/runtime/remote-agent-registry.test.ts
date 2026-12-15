import { describe, expect, it } from 'vitest'
import type { RemoteAgentSessionSummary } from '../../src/shared/remote-agent-protocol'
import type { AgentProvider } from '../../src/main/remote/agents/agent-provider'
import {
  AgentSessionRegistry,
  buildPublicSessionId
} from '../../src/main/remote/agents/agent-session-registry'
import {
  RemoteAgentError,
  type AgentProviderContext
} from '../../src/main/remote/agents/agent-session-types'

function makeContext(overrides?: Partial<AgentProviderContext>): AgentProviderContext {
  return {
    accountId: 'acc-1',
    sourceNodeId: 'node-mobile-1',
    targetNodeId: 'node-desktop-1',
    connectionId: 'conn-1',
    grantId: 'grant-1',
    allowedActions: new Set(['session.read', 'session.prompt', 'terminal.read']),
    ...overrides
  }
}

function makeSummary(
  provider: RemoteAgentSessionSummary['provider'],
  id: string,
  workspaceId = 'ws-1'
): RemoteAgentSessionSummary {
  return {
    sessionId: id,
    nodeId: 'node-desktop-1',
    workspaceId,
    workspaceLabel: workspaceId,
    provider,
    agentName: provider,
    title: `Title ${id}`,
    state: 'idle',
    stateSource: 'runtime',
    capabilities: ['session.read'],
    pendingApprovalCount: 0,
    epoch: 'ep-1',
    revision: 1,
    createdAt: '2026-12-14T10:00:00Z',
    updatedAt: '2026-12-14T10:01:00Z'
  }
}

describe('AgentSessionRegistry (T04)', () => {
  it('prevents ID collisions across providers and degrades gracefully when one provider fails', async () => {
    const registry = new AgentSessionRegistry()

    const healthyRuntime: AgentProvider = {
      kind: 'ola-runtime',
      listProfiles: () => [],
      listSessions: () => [makeSummary('ola-runtime', 'shared-1', 'ws-1')],
      getSession: (_ctx, id) =>
        id === 'shared-1' ? makeSummary('ola-runtime', id, 'ws-1') : undefined,
      attach: async () => {
        throw new Error('not used')
      }
    }

    const healthyPty: AgentProvider = {
      kind: 'local-pty',
      listProfiles: () => [],
      listSessions: () => [makeSummary('local-pty', 'shared-1', 'ws-1')],
      getSession: (_ctx, id) =>
        id === 'shared-1' ? makeSummary('local-pty', id, 'ws-1') : undefined,
      attach: async () => {
        throw new Error('not used')
      }
    }

    const brokenExternal: AgentProvider = {
      kind: 'external-acp',
      listProfiles: () => {
        throw new Error('CLI crashed')
      },
      listSessions: () => {
        throw new Error('CLI crashed')
      },
      getSession: () => undefined,
      attach: async () => {
        throw new Error('not used')
      }
    }

    registry.register(healthyRuntime)
    registry.register(healthyPty)
    registry.register(brokenExternal)

    const result = await registry.listSessions(makeContext())
    expect(result.degradedProviders).toEqual(['external-acp'])
    expect(result.items.map((s) => s.sessionId).sort()).toEqual([
      'local-pty:shared-1',
      'ola-runtime:shared-1'
    ])
  })

  it('filters out unauthorized workspaces and rejects unsupported provider actions explicitly', async () => {
    const registry = new AgentSessionRegistry()
    const ptyProvider: AgentProvider = {
      kind: 'local-pty',
      listProfiles: () => [],
      listSessions: () => [
        makeSummary('local-pty', 'p1', 'ws-allowed'),
        makeSummary('local-pty', 'p2', 'ws-secret')
      ],
      getSession: (_ctx, id) =>
        id === 'p1'
          ? makeSummary('local-pty', 'p1', 'ws-allowed')
          : makeSummary('local-pty', 'p2', 'ws-secret'),
      attach: async () => {
        throw new Error('not used')
      }
    }
    registry.register(ptyProvider)

    const ctx = makeContext({
      canReadWorkspace: (ws) => ws === 'ws-allowed'
    })

    const listed = await registry.listSessions(ctx)
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0].sessionId).toBe(buildPublicSessionId('local-pty', 'p1'))

    // Unauthorized workspace session must look like SESSION_NOT_FOUND (no enumeration leak)
    await expect(registry.prompt(ctx, 'local-pty:p2', 'hello')).rejects.toMatchObject({
      code: 'SESSION_NOT_FOUND'
    })

    // Supported session but provider does not implement prompt -> CAPABILITY_DENIED
    await expect(registry.prompt(ctx, 'local-pty:p1', 'hello')).rejects.toBeInstanceOf(
      RemoteAgentError
    )
    await expect(registry.prompt(ctx, 'local-pty:p1', 'hello')).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED'
    })
  })
})
