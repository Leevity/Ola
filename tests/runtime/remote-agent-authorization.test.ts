import { describe, expect, it } from 'vitest'
import { AgentAuthorizationService } from '../../src/main/remote/agents/agent-authorization'
import { AgentSubscriptionRegistry } from '../../src/main/remote/agents/agent-subscriptions'

describe('AgentAuthorizationService & AgentSubscriptionRegistry (T07)', () => {
  it('enforces per-resource scope, feature flags, write pause, and immediate revocation', () => {
    let remoteAllowed = true
    let terminalWrite = false

    const auth = new AgentAuthorizationService({
      isRemoteAllowed: () => remoteAllowed,
      getFlags: () => ({
        agentHubEnabled: true,
        externalAcpSharingEnabled: false,
        terminalWriteEnabled: terminalWrite
      }),
      verifier: (ticket) => {
        if (ticket === 'expired') {
          return {
            ticketId: 't-exp',
            accountId: 'acc-1',
            subjectNodeId: 'm1',
            targetNodeId: 'd1',
            sessionId: 'rs-1',
            capabilities: ['acp.attach'],
            scope: { workspaceId: 'ws-1', sessionId: 'ola-runtime:s1', actions: ['session.read'] },
            issuedAt: 1,
            expiresAt: 1
          }
        }
        return {
          ticketId: 't-1',
          accountId: 'acc-1',
          subjectNodeId: 'm1',
          targetNodeId: 'd1',
          sessionId: 'rs-1',
          capabilities: ['acp.attach', 'terminal.attach'],
          scope: {
            workspaceId: 'ws-1',
            sessionId: 'ola-runtime:s1',
            actions: ['session.read', 'session.prompt', 'terminal.input']
          },
          issuedAt: Math.floor(Date.now() / 1000),
          expiresAt: Math.floor(Date.now() / 1000) + 90
        }
      }
    })

    const grant = auth.bindTicket('conn-A', 'valid')
    expect(grant.connectionId).toBe('conn-A')

    // Connection B cannot use Connection A's grant
    expect(() => auth.authorize('conn-B', grant.grantId, 'session.read')).toThrow(/Unknown or unbound/)

    // Cross-workspace rejected
    expect(() =>
      auth.authorize('conn-A', grant.grantId, 'session.prompt', {
        workspaceId: 'ws-other',
        sessionId: 'ola-runtime:s1'
      })
    ).toThrow(/outside grant scope/)

    // External ACP blocked by flag
    expect(() =>
      auth.authorize('conn-A', grant.grantId, 'session.read', {
        workspaceId: 'ws-1',
        sessionId: 'ola-runtime:s1',
        provider: 'external-acp'
      })
    ).toThrow(/External ACP sharing is disabled/)

    // Terminal write blocked by default flag
    expect(() =>
      auth.authorize('conn-A', grant.grantId, 'terminal.input', {
        workspaceId: 'ws-1',
        sessionId: 'ola-runtime:s1'
      })
    ).toThrow(/terminal write is disabled/)

    terminalWrite = true
    expect(
      auth.authorize('conn-A', grant.grantId, 'terminal.input', {
        workspaceId: 'ws-1',
        sessionId: 'ola-runtime:s1'
      }).grantId
    ).toBe(grant.grantId)

    // Write pause blocks writes while keeping read
    auth.setWriteDisabled('conn-A', true)
    expect(() =>
      auth.authorize('conn-A', grant.grantId, 'session.prompt', {
        workspaceId: 'ws-1',
        sessionId: 'ola-runtime:s1'
      })
    ).toThrow(/paused/)
    expect(auth.authorize('conn-A', grant.grantId, 'session.read').grantId).toBe(grant.grantId)

    // Revoke immediately kills grant
    auth.revokeConnection('conn-A')
    expect(() => auth.authorize('conn-A', grant.grantId, 'session.read')).toThrow()

    remoteAllowed = false
    expect(() => auth.bindTicket('conn-C', 'valid')).toThrow(/disabled/)
  })

  it('isolates subscriptions per connection and enforces exclusive PTY write lease', () => {
    const subs = new AgentSubscriptionRegistry(2)
    let cleanedA = false
    const subA = subs.add({
      connectionId: 'conn-A',
      grantId: 'g-A',
      sessionId: 'local-pty:p1',
      streamId: 'stdout',
      epoch: 'ep-1',
      requestTerminalLease: true,
      cleanup: () => {
        cleanedA = true
      }
    })
    expect(subA.leaseId).toBeTruthy()

    // Connection B attaching same PTY does NOT steal lease
    const subB = subs.add({
      connectionId: 'conn-B',
      grantId: 'g-B',
      sessionId: 'local-pty:p1',
      streamId: 'stdout',
      epoch: 'ep-1',
      requestTerminalLease: true,
      cleanup: () => undefined
    })
    expect(subB.leaseId).toBeUndefined()
    expect(() => subs.assertTerminalLease('conn-B', 'local-pty:p1', subA.leaseId!)).toThrow(/lease/i)
    expect(() => subs.assertTerminalLease('conn-A', 'local-pty:p1', subA.leaseId!)).not.toThrow()

    // Disconnecting A cleans up subscription and releases lease
    subs.removeConnection('conn-A')
    expect(cleanedA).toBe(true)
    expect(() => subs.assertTerminalLease('conn-A', 'local-pty:p1', subA.leaseId!)).toThrow(/lease/i)
  })
})
