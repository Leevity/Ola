import { describe, expect, it } from 'vitest'
import type { AcpSessionEvent } from '../../src/shared/acp/contracts'
import { ExternalAcpAgentProvider } from '../../src/main/remote/agents/external-acp-provider'
import { OlaRuntimeAgentProvider } from '../../src/main/remote/agents/ola-runtime-provider'
import type { AgentProviderContext } from '../../src/main/remote/agents/agent-session-types'

const ctx: AgentProviderContext = {
  accountId: 'acc-1',
  sourceNodeId: 'node-m1',
  targetNodeId: 'node-d1',
  connectionId: 'conn-1',
  grantId: 'grant-1',
  allowedActions: new Set(['session.read', 'session.prompt', 'session.cancel', 'approval.resolve'])
}

describe('Built-in OlaRuntime & ExternalAcp providers (T05)', () => {
  it('keeps ola-runtime and external-acp clearly separated and routes approvals to the real session', async () => {
    const resolvedDecisions: Array<{ id: string; req: string; decision: string }> = []
    const observers = new Set<(sessionId: string, event: AcpSessionEvent) => void>()

    const externalProvider = new ExternalAcpAgentProvider({
      nodeId: 'node-d1',
      listRegisteredProfiles: () => [{ id: 'claude-code', name: 'Claude Code' }],
      manager: {
        listShareableSessions: () => [
          {
            id: 'ext-1',
            agentId: 'claude-code',
            workspaceId: 'ws-1',
            cwd: '/tmp/ws-1',
            status: 'ready',
            lastActivityAt: Date.now(),
            pendingPermissionCount: 0,
            hibernated: false
          }
        ],
        onSessionEvent: (cb) => {
          observers.add(cb)
          return () => observers.delete(cb)
        },
        prompt: async () => ({ success: true }),
        cancel: async () => ({ success: true }),
        respond: (id, req, decision) => {
          resolvedDecisions.push({ id, req, decision })
          return { success: true }
        }
      }
    })

    const extSessions = externalProvider.listSessions(ctx)
    expect(extSessions).toHaveLength(1)
    expect(extSessions[0].provider).toBe('external-acp')
    expect(extSessions[0].stateSource).toBe('acp')

    const attachment = await externalProvider.attach(ctx, 'ext-1')
    const received: string[] = []
    attachment.subscribe((ev) => received.push(ev.eventType))
    observers.forEach((cb) =>
      cb('ext-1', {
        type: 'acp:delta',
        sessionId: 'ext-1',
        messageId: 'm1',
        channel: 'text',
        text: 'hi'
      })
    )
    expect(received).toEqual(['message.delta'])

    await externalProvider.resolveApproval(ctx, {
      sessionId: 'ext-1',
      approvalId: 'perm-1',
      runId: 'acp-run-ext-1',
      decision: 'approve',
      revision: 1
    })
    expect(resolvedDecisions).toEqual([{ id: 'ext-1', req: 'perm-1', decision: 'allow_once' }])
    attachment.detach()

    // Built-in provider
    const runtimeProvider = new OlaRuntimeAgentProvider({
      nodeId: 'node-d1',
      acpAdapter: {
        listSessions: async () => [
          {
            sessionId: 'ola-1',
            title: 'Built-in Chat',
            status: 'idle',
            updatedAt: Date.now(),
            messageCount: 2
          }
        ],
        getSnapshot: async () => ({
          sessionId: 'ola-1',
          title: 'Built-in Chat',
          status: 'idle',
          seq: 2,
          entries: []
        }),
        prompt: async () => ({ sessionId: 'ola-1' }),
        cancel: async () => undefined,
        respond: async () => undefined,
        onUpdate: () => () => undefined
      }
    })

    const builtInSessions = await runtimeProvider.listSessions(ctx)
    expect(builtInSessions).toHaveLength(1)
    expect(builtInSessions[0].provider).toBe('ola-runtime')
    expect(builtInSessions[0].conversationMode).toBe('acp')
    expect(builtInSessions[0].stateSource).toBe('runtime')
  })
})
