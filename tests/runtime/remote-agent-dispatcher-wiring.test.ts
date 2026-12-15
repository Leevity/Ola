import { describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { OLA_REMOTE_RPC_VERSION } from '../../src/shared/remote-agent-protocol'
import {
  RemoteRpcDispatcher,
  createLocalWorkspaceAdapter,
  type AcpAdapter,
  type TerminalAdapter
} from '../../src/main/remote/rpc-dispatcher'
import { createDesktopAgentGateway } from '../../src/main/remote/agents/create-desktop-agent-gateway'

function signTestTicket(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  payload: Record<string, unknown>
): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = sign(null, Buffer.from(encoded, 'utf8'), privateKey).toString('base64url')
  return `${encoded}.${sig}`
}

describe('RemoteRpcDispatcher <-> createDesktopAgentGateway wiring (P0-2)', () => {
  it('dispatches agent.hello -> agent.ready and agent.session.list end-to-end and revokes on dispose', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const spkiDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
    const rawPubBase64Url = spkiDer.subarray(spkiDer.length - 32).toString('base64url')

    const outbound: Array<{ sessionId: string; message: Record<string, unknown> }> = []
    const send = (sessionId: string, message: unknown): void => {
      outbound.push({ sessionId, message: message as Record<string, unknown> })
    }

    const acpAdapter: AcpAdapter = {
      listSessions: () => [
        {
          sessionId: 'sess-1',
          title: 'Main Agent Session',
          status: 'idle',
          messageCount: 2,
          updatedAt: Date.now()
        }
      ],
      getSnapshot: () => ({
        sessionId: 'sess-1',
        title: 'Main Agent Session',
        status: 'idle',
        seq: 2,
        entries: [],
        pendingApproval: null
      }),
      prompt: vi.fn(async () => ({ sessionId: 'sess-1' })),
      cancel: vi.fn(async () => undefined),
      respond: vi.fn(async () => undefined),
      onUpdate: () => () => undefined
    }

    const terminalAdapter: TerminalAdapter = {
      list: () => [],
      getSnapshot: () => undefined,
      input: () => ({ success: true }),
      resize: () => ({ success: true }),
      onOutput: () => () => undefined,
      onExit: () => () => undefined
    }

    const projects = [{ id: 'local-personal', name: 'Personal', rootPath: process.cwd() }]

    const bundle = createDesktopAgentGateway({
      nodeId: 'node-desktop-1',
      acpAdapter,
      getProjects: () => projects,
      send,
      getControlPlanePublicKey: () => rawPubBase64Url,
      isRemoteAllowed: () => true
    })

    const dispatcher = new RemoteRpcDispatcher({
      terminal: terminalAdapter,
      acp: acpAdapter,
      workspace: createLocalWorkspaceAdapter(() => projects),
      agentGateway: bundle.gateway,
      send
    })

    const nowSec = Math.floor(Date.now() / 1000)
    const ticket = signTestTicket(privateKey, {
      ticketId: 't-wire-1',
      accountId: 'acc-1',
      subjectNodeId: 'node-mobile-1',
      targetNodeId: 'node-desktop-1',
      sessionId: 'rpc-conn-1',
      capabilities: ['acp.attach', 'agent.discovery'],
      scope: {
        workspaceId: 'local-personal',
        actions: ['session.read', 'session.prompt', 'audit.read']
      },
      issuedAt: nowSec,
      expiresAt: nowSec + 120
    })

    await dispatcher.dispatch('rpc-conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.hello',
      requestId: 'req-hello-1',
      features: ['agent-session-v1', 'approval-v1'],
      ticket
    })

    const ready = outbound.find((o) => o.message.kind === 'agent.ready')
    expect(ready).toBeDefined()
    expect(ready?.message.requestId).toBe('req-hello-1')
    const grantId = String(ready?.message.grantId)
    expect(grantId).toMatch(/^grant-/)

    await dispatcher.dispatch('rpc-conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.list',
      requestId: 'req-list-1',
      grantId
    })

    const listOk = outbound.find((o) => o.message.kind === 'agent.session.list.ok')
    expect(listOk).toBeDefined()
    expect(Array.isArray(listOk?.message.items)).toBe(true)
    expect((listOk?.message.items as Array<{ sessionId: string }>)[0]?.sessionId).toBe(
      'ola-runtime:sess-1'
    )

    // Revoking via dispose invalidates the grant immediately
    bundle.dispose()
    await dispatcher.dispatch('rpc-conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.list',
      requestId: 'req-list-after-revoke',
      grantId
    })
    const errAfterRevoke = outbound.find(
      (o) => o.message.kind === 'agent.error' && o.message.requestId === 'req-list-after-revoke'
    )
    expect(errAfterRevoke).toBeDefined()
    expect(errAfterRevoke?.message.code).toBe('AUTH_REQUIRED')

    dispatcher.dispose()
  })

  it('warms up missing control-plane public key on demand via ensureVerificationKey and switches nodeId dynamically (P0-A)', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const spkiDer = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
    const rawPubBase64Url = spkiDer.subarray(spkiDer.length - 32).toString('base64url')

    let cachedKey: string | null = null
    let activeNodeId = 'node-desktop-local'
    let ensureCalled = 0

    const outbound: Array<{ sessionId: string; message: Record<string, unknown> }> = []
    const send = (sessionId: string, message: unknown): void => {
      outbound.push({ sessionId, message: message as Record<string, unknown> })
    }

    const acpAdapter: AcpAdapter = {
      listSessions: () => [],
      getSnapshot: () => ({
        sessionId: 'sess-1',
        title: 'Main',
        status: 'idle',
        seq: 0,
        entries: [],
        pendingApproval: null
      }),
      prompt: vi.fn(async () => ({ sessionId: 'sess-1' })),
      cancel: vi.fn(async () => undefined),
      respond: vi.fn(async () => undefined),
      onUpdate: () => () => undefined
    }

    const terminalAdapter: TerminalAdapter = {
      list: () => [],
      getSnapshot: () => undefined,
      input: () => ({ success: true }),
      resize: () => ({ success: true }),
      onOutput: () => () => undefined,
      onExit: () => () => undefined
    }

    const projects = [{ id: 'local-personal', name: 'Personal', rootPath: process.cwd() }]
    const bundle = createDesktopAgentGateway({
      getNodeId: () => activeNodeId,
      acpAdapter,
      getProjects: () => projects,
      send,
      getControlPlanePublicKey: () => cachedKey,
      ensureVerificationKey: async () => {
        ensureCalled += 1
        cachedKey = rawPubBase64Url
      },
      isRemoteAllowed: () => true
    })

    const dispatcher = new RemoteRpcDispatcher({
      terminal: terminalAdapter,
      acp: acpAdapter,
      workspace: createLocalWorkspaceAdapter(() => projects),
      agentGateway: bundle.gateway,
      send
    })

    // Simulate post-login nodeId update while cachedKey is still null
    activeNodeId = 'node-dev-postlogin'
    const nowSec = Math.floor(Date.now() / 1000)
    const ticket = signTestTicket(privateKey, {
      ticketId: 't-warmup-1',
      accountId: 'acc-1',
      subjectNodeId: 'node-mobile-1',
      targetNodeId: 'node-dev-postlogin',
      sessionId: 'rpc-conn-2',
      capabilities: ['acp.attach'],
      scope: { workspaceId: 'local-personal', actions: ['session.read'] },
      issuedAt: nowSec,
      expiresAt: nowSec + 120
    })

    await dispatcher.dispatch('rpc-conn-2', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.hello',
      requestId: 'req-hello-warmup',
      features: ['agent-session-v1'],
      ticket
    })

    expect(ensureCalled).toBe(1)
    const ready = outbound.find(
      (o) => o.message.kind === 'agent.ready' && o.message.requestId === 'req-hello-warmup'
    )
    expect(ready).toBeDefined()

    bundle.dispose()
    dispatcher.dispose()
  })

  it('converges RunTrace status on agent.cancel and stream terminal events (P1-B) and wires cli-daemon (P1-A)', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const { getGlobalRunTraceStore } = await import('../../src/runtime/core/run-trace')
    const { AgentRpcGateway } = await import('../../src/main/remote/agents/agent-rpc-gateway')
    const { AgentSessionRegistry } = await import(
      '../../src/main/remote/agents/agent-session-registry'
    )
    const { AgentAuthorizationService } = await import(
      '../../src/main/remote/agents/agent-authorization'
    )

    // Verify P1-A headless cli-daemon wiring
    const cliSource = readFileSync(
      resolve(__dirname, '../../src/runtime/host/cli-daemon.ts'),
      'utf8'
    )
    expect(cliSource).toContain('createDesktopAgentGateway')
    expect(cliSource).toContain('agentGateway: agentGatewayBundle.gateway')
    expect(cliSource).toContain('agentGatewayBundle.dispose()')

    // Verify P1-B RunTrace convergence across cancel and stream run.completed
    const traceStore = getGlobalRunTraceStore()
    traceStore.clear()

    const listeners = new Set<(ev: Record<string, unknown>) => void>()
    let nextRunSeq = 0
    const registry = new AgentSessionRegistry()
    registry.register({
      kind: 'ola-runtime',
      listProfiles: () => [],
      listSessions: async () => [
        {
          sessionId: 's1',
          nodeId: 'node-cli-1',
          workspaceId: 'ws-1',
          workspaceLabel: 'WS',
          provider: 'ola-runtime',
          agentName: 'Ola',
          title: 'Trace Session',
          state: 'idle',
          stateSource: 'runtime',
          capabilities: ['session.read', 'session.prompt', 'session.cancel'],
          pendingApprovalCount: 0,
          epoch: 'ep-1',
          revision: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      ],
      getSession: async (_ctx, id) =>
        id === 's1'
          ? {
              sessionId: 's1',
              nodeId: 'node-cli-1',
              workspaceId: 'ws-1',
              workspaceLabel: 'WS',
              provider: 'ola-runtime',
              agentName: 'Ola',
              title: 'Trace Session',
              state: 'idle',
              stateSource: 'runtime',
              capabilities: ['session.read', 'session.prompt', 'session.cancel'],
              pendingApprovalCount: 0,
              epoch: 'ep-1',
              revision: 1,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            }
          : undefined,
      attach: async () => ({
        sessionId: 's1',
        streamId: 'main',
        epoch: 'ep-1',
        getSnapshot: async () => ({
          streamId: 'main',
          epoch: 'ep-1',
          highWaterSeq: 1,
          firstAvailableSeq: 1,
          summary: {
            sessionId: 's1',
            nodeId: 'node-cli-1',
            workspaceId: 'ws-1',
            workspaceLabel: 'WS',
            provider: 'ola-runtime',
            agentName: 'Ola',
            title: 'Trace Session',
            state: 'idle',
            stateSource: 'runtime',
            capabilities: ['session.read', 'session.prompt', 'session.cancel'],
            pendingApprovalCount: 0,
            epoch: 'ep-1',
            revision: 1,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          },
          entries: [],
          pendingApprovals: []
        }),
        subscribe: (listener) => {
          listeners.add(listener as unknown as (ev: Record<string, unknown>) => void)
          return () =>
            listeners.delete(listener as unknown as (ev: Record<string, unknown>) => void)
        },
        detach: () => undefined
      }),
      prompt: async () => ({ runId: `run-trace-${++nextRunSeq}` }),
      cancel: async () => undefined
    })

    const auth = new AgentAuthorizationService({
      verifier: () => ({
        ticketId: 't-trace',
        accountId: 'acc-1',
        subjectNodeId: 'node-mob',
        targetNodeId: 'node-cli-1',
        sessionId: 'conn-trace',
        capabilities: ['acp.attach'],
        scope: {
          workspaceId: 'ws-1',
          actions: ['session.read', 'session.prompt', 'session.cancel']
        },
        issuedAt: Math.floor(Date.now() / 1000),
        expiresAt: Math.floor(Date.now() / 1000) + 120
      })
    })

    const sent: Array<Record<string, unknown>> = []
    const gateway = new AgentRpcGateway({
      registry,
      authorization: auth,
      workspaces: {
        listAuthorizedWorkspaces: () => [],
        resolveWorkspaceRoot: () => process.cwd()
      },
      send: (_connId, msg) => sent.push(msg as unknown as Record<string, unknown>),
      onRunTraceEvent: (ev) => {
        if (ev.status === 'started') {
          traceStore.startRun({ runId: ev.runId, sessionId: ev.sessionId, requestId: ev.requestId })
        } else if (ev.status === 'completed') {
          traceStore.endRun(ev.runId, 'ok')
        } else if (ev.status === 'cancelled') {
          traceStore.endRun(ev.runId, 'cancelled')
        } else if (ev.status === 'failed') {
          traceStore.endRun(ev.runId, 'error')
        }
      }
    })

    await gateway.dispatch('conn-trace', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.hello',
      requestId: 'req-h',
      features: ['agent-session-v1'],
      ticket: 'mock-ticket'
    })
    const grantId = String(sent.find((m) => m.kind === 'agent.ready')?.grantId)

    await gateway.dispatch('conn-trace', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.attach',
      requestId: 'req-a',
      grantId,
      sessionId: 'ola-runtime:s1'
    })

    // Run 1: prompt -> stream run.completed -> status === 'ok'
    await gateway.dispatch('conn-trace', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.prompt',
      requestId: 'req-p1',
      grantId,
      workspaceId: 'ws-1',
      sessionId: 'ola-runtime:s1',
      expectedEpoch: 'ep-1',
      text: 'hello'
    })
    expect(traceStore.getRun('run-trace-1')?.status).toBe('running')

    for (const listener of listeners) {
      listener({
        streamId: 'main',
        epoch: 'ep-1',
        seq: 2,
        timestamp: new Date().toISOString(),
        eventType: 'run.completed',
        payload: { runId: 'run-trace-1' }
      })
    }
    expect(traceStore.getRun('run-trace-1')?.status).toBe('ok')
    expect(traceStore.getRun('run-trace-1')?.endedAt).toBeTruthy()

    // Run 2: prompt -> agent.cancel -> status === 'cancelled'
    await gateway.dispatch('conn-trace', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.prompt',
      requestId: 'req-p2',
      grantId,
      workspaceId: 'ws-1',
      sessionId: 'ola-runtime:s1',
      expectedEpoch: 'ep-1',
      text: 'cancel me'
    })
    expect(traceStore.getRun('run-trace-2')?.status).toBe('running')

    await gateway.dispatch('conn-trace', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.cancel',
      requestId: 'req-c2',
      grantId,
      workspaceId: 'ws-1',
      sessionId: 'ola-runtime:s1',
      expectedEpoch: 'ep-1',
      runId: 'run-trace-2'
    })
    expect(traceStore.getRun('run-trace-2')?.status).toBe('cancelled')
    expect(traceStore.getRun('run-trace-2')?.endedAt).toBeTruthy()

    gateway.revokeAll()
  })
})
