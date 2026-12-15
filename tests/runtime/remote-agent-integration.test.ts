import { describe, expect, it } from 'vitest'
import { AgentAuthorizationService } from '../../src/main/remote/agents/agent-authorization'
import { AgentRpcGateway } from '../../src/main/remote/agents/agent-rpc-gateway'
import { AgentSessionRegistry } from '../../src/main/remote/agents/agent-session-registry'
import { ExternalAcpAgentProvider } from '../../src/main/remote/agents/external-acp-provider'
import {
  LocalPtyAgentProvider,
  type MonotonicTerminalRecord
} from '../../src/main/remote/agents/local-pty-provider'
import { OlaRuntimeAgentProvider } from '../../src/main/remote/agents/ola-runtime-provider'
import { RemoteRpcDispatcher, type AcpAdapter } from '../../src/main/remote/rpc-dispatcher'
import {
  OLA_REMOTE_RPC_VERSION,
  type RemoteAgentRpcMessage
} from '../../src/shared/remote-agent-protocol'

describe('T15 cross-provider Remote Agent P0 integration gate', () => {
  it('runs built-in Ola Agent, External ACP, and 2 local PTYs concurrently with isolation, idempotency, approval conflict, and revoke', async () => {
    let promptCount = 0
    let cancelCount = 0
    let approvalResolveCount = 0

    // 1. Built-in Ola Runtime Provider (mode=acp, distinct from external-acp)
    const acpAdapter: AcpAdapter = {
      listSessions: () => [
        {
          sessionId: 'conv-builtin-1',
          title: 'Built-in ACP Delegation',
          status: 'idle',
          updatedAt: Date.now(),
          messageCount: 1,
          preview: 'Ready'
        }
      ],
      getSnapshot: () => ({
        sessionId: 'conv-builtin-1',
        title: 'Built-in ACP Delegation',
        status: 'idle',
        seq: 1,
        entries: [{ id: 'e1', role: 'assistant', text: 'Ready', timestamp: Date.now() }],
        pendingApproval: {
          requestId: 'run-1::apr-1',
          toolName: 'bash',
          summary: 'npm test'
        }
      }),
      prompt: async () => {
        promptCount += 1
        return { sessionId: 'conv-builtin-1' }
      },
      cancel: async () => {
        cancelCount += 1
      },
      respond: async () => {
        approvalResolveCount += 1
      },
      onUpdate: () => () => undefined
    }
    const olaProvider = new OlaRuntimeAgentProvider({
      nodeId: 'desktop-node-1',
      acpAdapter
    })

    // 2. External ACP Provider (external CLI process)
    const externalAcpProvider = new ExternalAcpAgentProvider({
      nodeId: 'desktop-node-1',
      manager: {
        listShareableSessions: () => [
          {
            id: 'ext-codex-1',
            agentId: 'codex',
            workspaceId: 'local-personal',
            cwd: '/tmp/repo',
            status: 'ready',
            hibernated: false,
            pendingPermissionCount: 0,
            lastActivityAt: Date.now()
          }
        ],
        onSessionEvent: () => () => undefined,
        prompt: async () => ({ success: true }),
        cancel: async () => ({ success: true }),
        respond: () => ({ success: true })
      }
    })

    // 3. Local PTY Provider with 2 concurrent terminals
    const ptyWrites: Array<{ id: string; data: string }> = []
    const terminals: MonotonicTerminalRecord[] = [
      {
        id: 't1',
        workspaceId: 'local-personal',
        title: 'zsh #1',
        shell: '/bin/zsh',
        cwd: '/tmp/repo',
        cols: 80,
        rows: 24,
        createdAt: Date.now(),
        nextSeq: 2,
        firstAvailableSeq: 1,
        buffer: [{ seq: 1, data: 'welcome t1\n' }]
      },
      {
        id: 't2',
        workspaceId: 'local-personal',
        title: 'zsh #2',
        shell: '/bin/zsh',
        cwd: '/tmp/repo',
        cols: 80,
        rows: 24,
        createdAt: Date.now(),
        nextSeq: 2,
        firstAvailableSeq: 1,
        buffer: [{ seq: 1, data: 'welcome t2\n' }]
      }
    ]
    const ptyProvider = new LocalPtyAgentProvider({
      nodeId: 'desktop-node-1',
      isTerminalShared: () => true,
      isWriteEnabled: () => true,
      manager: {
        list: () => terminals,
        get: (id) => terminals.find((t) => t.id === id),
        input: (id, data) => {
          ptyWrites.push({ id, data })
          return { success: true }
        },
        resize: () => ({ success: true }),
        onOutput: () => () => undefined,
        onExit: () => () => undefined
      }
    })

    const registry = new AgentSessionRegistry()
    registry.register(olaProvider)
    registry.register(externalAcpProvider)
    registry.register(ptyProvider)
    const auth = new AgentAuthorizationService({
      isRemoteAllowed: () => true,
      getFlags: () => ({
        agentHubEnabled: true,
        externalAcpSharingEnabled: true,
        terminalWriteEnabled: true
      }),
      verifier: () => ({
        ticketId: 't-int-1',
        accountId: 'acct-1',
        subjectNodeId: 'mobile-1',
        targetNodeId: 'desktop-node-1',
        sessionId: 'rs-int-1',
        capabilities: ['agent.discovery', 'acp.attach', 'terminal.attach'],
        scope: {
          workspaceId: 'local-personal',
          actions: [
            'session.read',
            'session.prompt',
            'session.cancel',
            'approval.resolve',
            'terminal.read',
            'terminal.input',
            'terminal.resize'
          ]
        },
        issuedAt: Math.floor(Date.now() / 1000) - 5,
        expiresAt: Math.floor(Date.now() / 1000) + 90
      })
    })

    const sentByConn = new Map<string, RemoteAgentRpcMessage[]>()
    const send = (connId: string, msg: RemoteAgentRpcMessage): void => {
      const list = sentByConn.get(connId) ?? []
      list.push(msg)
      sentByConn.set(connId, list)
    }

    const gateway = new AgentRpcGateway({
      registry,
      authorization: auth,
      workspaces: {
        listAuthorizedWorkspaces: () => [
          {
            workspaceId: 'local-personal',
            label: 'Ola',
            capabilities: ['session.read', 'session.prompt', 'terminal.read', 'terminal.input']
          }
        ],
        resolveWorkspaceRoot: (_g, id) => (id === 'local-personal' ? '/tmp/repo' : undefined)
      },
      send
    })

    const dispatcher = new RemoteRpcDispatcher({
      terminal: {
        list: () => [],
        getSnapshot: () => undefined,
        input: () => ({ success: true }),
        resize: () => ({ success: true }),
        onOutput: () => () => undefined,
        onExit: () => () => undefined
      },
      acp: acpAdapter,
      workspace: {
        listProjects: () => [],
        readFiles: async () => ({ path: '/', kindType: 'dir', entries: [] }),
        gitStatus: async () => ({ branch: 'main', dirty: false, summary: 'clean', files: [] })
      },
      agentGateway: gateway,
      send: (sid, msg) => send(sid, msg as unknown as RemoteAgentRpcMessage)
    })

    // 1. Handshake
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.hello',
      requestId: 'req-hello',
      ticket: 'signed-ticket',
      clientName: 'ola-mobile-test',
      clientVersion: '1.0.0',
      features: ['agent-session-v1', 'stream-replay-v1', 'approval-v1', 'request-status-v1']
    })
    const ready = sentByConn.get('conn-1')?.find((m) => m.kind === 'agent.ready')
    expect(ready?.kind).toBe('agent.ready')
    const grantId = ready && ready.kind === 'agent.ready' ? ready.grantId : ''

    // 2. Discover all 4 concurrent sessions (1 built-in, 1 external-acp, 2 local-pty)
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.list',
      requestId: 'req-list',
      grantId
    })
    const listOk = sentByConn.get('conn-1')?.find((m) => m.kind === 'agent.session.list.ok')
    expect(listOk?.kind).toBe('agent.session.list.ok')
    if (listOk?.kind !== 'agent.session.list.ok') return

    expect(listOk.items.map((i) => i.provider).sort()).toEqual([
      'external-acp',
      'local-pty',
      'local-pty',
      'ola-runtime'
    ])

    const olaSummary = listOk.items.find((i) => i.provider === 'ola-runtime')!
    const ptySummary = listOk.items.find((i) => i.provider === 'local-pty')!

    // 3. Attach built-in Ola session + local PTY session
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.attach',
      requestId: 'req-att-1',
      grantId,
      sessionId: olaSummary.sessionId
    })
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.attach',
      requestId: 'req-att-2',
      grantId,
      sessionId: ptySummary.sessionId
    })
    const ptyAttachOk = sentByConn
      .get('conn-1')
      ?.find((m) => m.kind === 'agent.session.attach.ok' && m.sessionId === ptySummary.sessionId)
    const leaseId =
      ptyAttachOk && ptyAttachOk.kind === 'agent.session.attach.ok'
        ? (ptyAttachOk.leaseId ?? '')
        : ''
    expect(leaseId.length).toBeGreaterThan(0)

    // 4. Prompt idempotency (same requestId + same payload executes once)
    const promptFrame = {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.prompt',
      requestId: 'req-p-1',
      grantId,
      workspaceId: 'local-personal',
      sessionId: olaSummary.sessionId,
      expectedEpoch: olaSummary.epoch,
      text: 'Summarize repo status'
    }
    await dispatcher.dispatch('conn-1', promptFrame)
    await dispatcher.dispatch('conn-1', promptFrame)
    expect(promptCount).toBe(1)

    // 5. Approval resolve once + conflicting duplicate returns CONFLICT
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.approval.resolve',
      requestId: 'req-apr-1',
      grantId,
      workspaceId: 'local-personal',
      sessionId: olaSummary.sessionId,
      expectedEpoch: olaSummary.epoch,
      approvalId: 'run-1::apr-1',
      runId: 'run-1',
      revision: 1,
      decision: 'approve'
    })
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.approval.resolve',
      requestId: 'req-apr-2',
      grantId,
      workspaceId: 'local-personal',
      sessionId: olaSummary.sessionId,
      expectedEpoch: olaSummary.epoch,
      approvalId: 'run-1::apr-1',
      runId: 'run-1',
      revision: 1,
      decision: 'deny'
    })
    expect(approvalResolveCount).toBe(1)
    expect(
      sentByConn
        .get('conn-1')
        ?.some(
          (m) =>
            m.kind === 'agent.error' &&
            m.requestId === 'req-apr-2' &&
            m.code === 'APPROVAL_ALREADY_RESOLVED'
        )
    ).toBe(true)

    // 6. Terminal input with valid lease succeeds
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.terminal.input',
      requestId: 'req-tin-1',
      grantId,
      workspaceId: 'local-personal',
      sessionId: ptySummary.sessionId,
      expectedEpoch: ptySummary.epoch,
      leaseId,
      data: 'ls -la\n'
    })
    expect(ptyWrites).toEqual([{ id: 't1', data: 'ls -la\n' }])

    // 7. Cancel works
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.cancel',
      requestId: 'req-cancel-1',
      grantId,
      workspaceId: 'local-personal',
      sessionId: olaSummary.sessionId,
      expectedEpoch: olaSummary.epoch
    })
    expect(cancelCount).toBe(1)

    // 8. Desktop immediate revoke rejects subsequent prompt
    gateway.revokeAll()
    await dispatcher.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.prompt',
      requestId: 'req-after-revoke',
      grantId,
      workspaceId: 'local-personal',
      sessionId: olaSummary.sessionId,
      expectedEpoch: olaSummary.epoch,
      text: 'Should be rejected'
    })
    expect(
      sentByConn
        .get('conn-1')
        ?.some(
          (m) =>
            m.kind === 'agent.error' &&
            m.requestId === 'req-after-revoke' &&
            m.code === 'AUTH_REQUIRED'
        )
    ).toBe(true)

    dispatcher.dispose()
  })
})
