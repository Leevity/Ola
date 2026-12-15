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
    expect(() => auth.authorize('conn-B', grant.grantId, 'session.read')).toThrow(
      /Unknown or unbound/
    )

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

    // Missing workspaceId on workspace-scoped write action is rejected
    expect(() => auth.authorize('conn-A', grant.grantId, 'session.prompt', {})).toThrow(
      /requires matching workspaceId/
    )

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

  it('treats task.route, task.reassign, and notification.ack as write actions under writeDisabled', () => {
    const auth = new AgentAuthorizationService({
      verifier: () => ({
        ticketId: 't-write',
        accountId: 'acc-1',
        subjectNodeId: 'm1',
        targetNodeId: 'd1',
        sessionId: 'rs-1',
        capabilities: ['task.execute'],
        scope: {
          workspaceId: 'ws-1',
          actions: ['session.read', 'task.route', 'task.reassign', 'notification.ack']
        },
        issuedAt: Math.floor(Date.now() / 1000),
        expiresAt: Math.floor(Date.now() / 1000) + 90
      })
    })
    const grant = auth.bindTicket('conn-W', 'valid')
    auth.setWriteDisabled('conn-W', true)
    expect(() =>
      auth.authorize('conn-W', grant.grantId, 'task.route', { workspaceId: 'ws-1' })
    ).toThrow(/paused/)
    expect(() =>
      auth.authorize('conn-W', grant.grantId, 'task.reassign', { workspaceId: 'ws-1' })
    ).toThrow(/paused/)
    expect(() => auth.authorize('conn-W', grant.grantId, 'notification.ack')).toThrow(/paused/)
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
    expect(() => subs.assertTerminalLease('conn-B', 'local-pty:p1', subA.leaseId!)).toThrow(
      /lease/i
    )
    expect(() => subs.assertTerminalLease('conn-A', 'local-pty:p1', subA.leaseId!)).not.toThrow()

    // Disconnecting A cleans up subscription and releases lease
    subs.removeConnection('conn-A')
    expect(cleanedA).toBe(true)
    expect(() => subs.assertTerminalLease('conn-A', 'local-pty:p1', subA.leaseId!)).toThrow(
      /lease/i
    )
  })

  it('resolves expectedTargetNodeId dynamically after login/device registration', async () => {
    const { generateKeyPairSync, sign } = await import('node:crypto')
    const { createEd25519TicketVerifier } = await import(
      '../../src/main/remote/agents/agent-authorization'
    )
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const spkiDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
    const rawPubBase64Url = spkiDer.subarray(spkiDer.length - 32).toString('base64url')

    const signTicket = (targetNodeId: string): string => {
      const nowSec = Math.floor(Date.now() / 1000)
      const encoded = Buffer.from(
        JSON.stringify({
          ticketId: `t-${targetNodeId}`,
          accountId: 'acc-1',
          subjectNodeId: 'node-mobile-1',
          targetNodeId,
          sessionId: 'sess-1',
          capabilities: ['acp.attach'],
          scope: { workspaceId: 'ws-1', actions: ['session.read'] },
          issuedAt: nowSec,
          expiresAt: nowSec + 120
        }),
        'utf8'
      ).toString('base64url')
      const sig = sign(null, Buffer.from(encoded, 'utf8'), privateKey).toString('base64url')
      return `${encoded}.${sig}`
    }

    let currentNodeId = 'node-desktop-local'
    const verifier = createEd25519TicketVerifier(
      () => rawPubBase64Url,
      () => currentNodeId
    )

    // Before login, ticket for real device is rejected because nodeId hasn't switched yet
    expect(() => verifier(signTicket('node-dev-real'))).toThrow(/target node does not match/i)

    // After login/device registration, dynamic getter switches to real nodeId
    currentNodeId = 'node-dev-real'
    const claims = verifier(signTicket('node-dev-real'))
    expect(claims.targetNodeId).toBe('node-dev-real')

    // Foreign target node is still rejected with DEVICE_FORBIDDEN
    expect(() => verifier(signTicket('node-foreign-device'))).toThrow(/target node does not match/i)
  })
})
