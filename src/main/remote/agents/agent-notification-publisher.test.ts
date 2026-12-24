import { describe, expect, it, vi } from 'vitest'
import {
  AgentNotificationPublisher,
  ALLOWED_AGENT_NOTIFICATION_EVENTS,
  buildRedactedAgentNotificationPayload,
  type AgentNotificationPayload
} from './agent-notification-publisher'
import { AgentTaskQueue } from './agent-task-queue'
import { InMemoryAgentTaskRepository } from './agent-task-repository'
import { AgentTaskScheduler } from './agent-task-scheduler'
import { AgentRpcGateway } from './agent-rpc-gateway'
import { AgentAuthorizationService } from './agent-authorization'
import { AgentSessionRegistry } from './agent-session-registry'
import type { AgentProvider } from './agent-provider'
import type { AgentProviderStreamEvent } from './agent-session-types'
import { OLA_REMOTE_RPC_VERSION } from '../../../shared/remote-agent-protocol'

describe('AgentNotificationPublisher', () => {
  it('only sends whitelisted fields and strips prompts, outputs, and file paths', async () => {
    const sent: AgentNotificationPayload[] = []
    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: async (payload) => {
        sent.push(payload)
        return true
      }
    })

    const unsafeInput = {
      eventType: 'approval.pending' as const,
      sessionId: 'sess-123',
      approvalId: 'appr-456',
      expiresAt: '2026-12-24T00:05:00Z',
      prompt: 'rm -rf /Users/alice/secret',
      output: 'sensitive stdout',
      cwd: '/Users/alice/private-repo',
      summary: 'secret summary',
      extraField: 'should-be-stripped'
    }

    const result = await publisher.publishAsync(unsafeInput)
    expect(result).toEqual({ published: true, attempts: 1 })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toEqual({
      nodeId: 'node-desktop-1',
      eventType: 'approval.pending',
      sessionId: 'sess-123',
      approvalId: 'appr-456',
      expiresAt: '2026-12-24T00:05:00Z'
    })
    expect(Object.keys(sent[0]).sort()).toEqual([
      'approvalId',
      'eventType',
      'expiresAt',
      'nodeId',
      'sessionId'
    ])
  })

  it('rejects unknown event types and approval.pending without approvalId', async () => {
    const transport = vi.fn(async () => true)
    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: transport
    })

    const unknownEvent = await publisher.publishAsync({
      eventType: 'run.cancelled' as never,
      sessionId: 'sess-1'
    })
    expect(unknownEvent).toEqual({
      published: false,
      skippedReason: 'invalid_event_type',
      attempts: 0
    })

    const missingApproval = await publisher.publishAsync({
      eventType: 'approval.pending',
      sessionId: 'sess-1'
    })
    expect(missingApproval).toEqual({
      published: false,
      skippedReason: 'missing_approval_id',
      attempts: 0
    })

    const badNode = buildRedactedAgentNotificationPayload(
      { eventType: 'run.completed', sessionId: 'sess-1' },
      'bad node id!'
    )
    expect(badNode).toEqual({ ok: false, reason: 'invalid_node_id' })
    expect(transport).not.toHaveBeenCalled()
    expect(ALLOWED_AGENT_NOTIFICATION_EVENTS).toEqual([
      'approval.pending',
      'run.completed',
      'run.failed',
      'task.completed',
      'task.failed'
    ])
  })

  it('deduplicates identical eventType + sessionId + taskId + approvalId within 60 seconds', async () => {
    let clock = 1_700_000_000_000
    const transport = vi.fn(async () => true)
    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: transport,
      now: () => clock
    })

    const first = await publisher.publishAsync({
      eventType: 'run.completed',
      sessionId: 'sess-1'
    })
    expect(first).toEqual({ published: true, attempts: 1 })

    clock += 30_000
    const duplicate = await publisher.publishAsync({
      eventType: 'run.completed',
      sessionId: 'sess-1'
    })
    expect(duplicate).toEqual({ published: false, deduplicated: true, attempts: 0 })

    // Different sessionId is not deduplicated
    const differentSession = await publisher.publishAsync({
      eventType: 'run.completed',
      sessionId: 'sess-2'
    })
    expect(differentSession).toEqual({ published: true, attempts: 1 })

    // After 60 seconds, the original key can publish again
    clock += 30_000
    const afterWindow = await publisher.publishAsync({
      eventType: 'run.completed',
      sessionId: 'sess-1'
    })
    expect(afterWindow).toEqual({ published: true, attempts: 1 })
    expect(transport).toHaveBeenCalledTimes(3)
  })

  it('retries up to 3 times with exponential backoff on network errors and logs on exhaustion', async () => {
    const delays: number[] = []
    const warnings: string[] = []
    const transport = vi.fn(async () => {
      throw new Error('ECONNRESET')
    })

    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: transport,
      maxRetries: 3,
      baseRetryDelayMs: 1_000,
      sleep: async (ms) => {
        delays.push(ms)
      },
      logger: {
        warn: (msg) => warnings.push(msg)
      }
    })

    const result = await publisher.publishAsync({
      eventType: 'task.failed',
      taskId: 'task-99'
    })

    expect(result).toEqual({ published: false, attempts: 4 })
    expect(transport).toHaveBeenCalledTimes(4)
    expect(delays).toEqual([1_000, 2_000, 4_000])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('task.failed')
    expect(warnings[0]).toContain('node-desktop-1')
  })

  it('stops retrying immediately on success or non-retryable failure', async () => {
    const delays: number[] = []
    let callCount = 0
    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: async () => {
        callCount += 1
        if (callCount < 3) return { ok: false, retryable: true, status: 503 }
        return { ok: true }
      },
      baseRetryDelayMs: 500,
      sleep: async (ms) => {
        delays.push(ms)
      }
    })

    const recovered = await publisher.publishAsync({
      eventType: 'task.completed',
      taskId: 'task-recover'
    })
    expect(recovered).toEqual({ published: true, attempts: 3 })
    expect(delays).toEqual([500, 1_000])

    const nonRetryableTransport = vi.fn(async () => ({
      ok: false,
      retryable: false,
      status: 400
    }))
    const nonRetryablePublisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: nonRetryableTransport,
      sleep: async () => undefined
    })

    const rejected = await nonRetryablePublisher.publishAsync({
      eventType: 'run.failed',
      sessionId: 'sess-400'
    })
    expect(rejected).toEqual({
      published: false,
      skippedReason: 'non_retryable_failure',
      attempts: 1
    })
    expect(nonRetryableTransport).toHaveBeenCalledTimes(1)
  })

  it('publishes task.completed and task.failed from AgentTaskScheduler without blocking', async () => {
    const published: AgentNotificationPayload[] = []
    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: async (payload) => {
        published.push(payload)
        return true
      }
    })

    const queue = new AgentTaskQueue(new InMemoryAgentTaskRepository())
    const scheduler = new AgentTaskScheduler({
      queue,
      notificationPublisher: publisher,
      executor: {
        executeTask: async (task) => {
          if (task.prompt.includes('boom')) {
            throw new Error('task failed')
          }
          return { sessionId: 'sess-bg-1', runId: 'run-bg-1' }
        }
      }
    })

    const okTask = scheduler.submit({
      requestId: 'req-ok',
      accountId: 'acc-1',
      sourceNodeId: 'node-mobile-1',
      nodeId: 'node-desktop-1',
      workspaceId: 'ws-1',
      profileId: 'ola-runtime-default',
      prompt: 'summarize repo'
    })
    const failTask = scheduler.submit({
      requestId: 'req-fail',
      accountId: 'acc-1',
      sourceNodeId: 'node-mobile-1',
      nodeId: 'node-desktop-1',
      workspaceId: 'ws-2',
      profileId: 'ola-runtime-default',
      prompt: 'boom'
    })

    await vi.waitFor(() => {
      expect(published).toHaveLength(2)
    })

    expect(published).toContainEqual({
      nodeId: 'node-desktop-1',
      eventType: 'task.completed',
      taskId: okTask.taskId,
      sessionId: 'sess-bg-1'
    })
    expect(published).toContainEqual({
      nodeId: 'node-desktop-1',
      eventType: 'task.failed',
      taskId: failTask.taskId
    })
  })

  it('publishes run.completed, run.failed, and approval.pending from AgentRpcGateway events', async () => {
    const published: AgentNotificationPayload[] = []
    const publisher = new AgentNotificationPublisher({
      nodeId: 'node-desktop-1',
      publish: async (payload) => {
        published.push(payload)
        return true
      }
    })

    let emitStreamEvent: ((ev: AgentProviderStreamEvent) => void) | undefined
    const provider: AgentProvider = {
      kind: 'ola-runtime',
      listProfiles: () => [],
      listSessions: () => [
        {
          sessionId: 'sess-gw-1',
          nodeId: 'node-desktop-1',
          workspaceId: 'ws-1',
          workspaceLabel: 'Workspace 1',
          provider: 'ola-runtime',
          agentName: 'Ola',
          title: 'Test Session',
          state: 'running',
          stateSource: 'runtime',
          capabilities: ['session.read'],
          pendingApprovalCount: 0,
          epoch: 'ep-1',
          revision: 1,
          createdAt: '2026-12-23T00:00:00Z',
          updatedAt: '2026-12-23T00:00:00Z'
        }
      ],
      getSession: () => ({
        sessionId: 'sess-gw-1',
        nodeId: 'node-desktop-1',
        workspaceId: 'ws-1',
        workspaceLabel: 'Workspace 1',
        provider: 'ola-runtime',
        agentName: 'Ola',
        title: 'Test Session',
        state: 'running',
        stateSource: 'runtime',
        capabilities: ['session.read'],
        pendingApprovalCount: 0,
        epoch: 'ep-1',
        revision: 1,
        createdAt: '2026-12-23T00:00:00Z',
        updatedAt: '2026-12-23T00:00:00Z'
      }),
      attach: async () => ({
        sessionId: 'sess-gw-1',
        streamId: 'main',
        epoch: 'ep-1',
        getSnapshot: async () => ({
          streamId: 'main',
          epoch: 'ep-1',
          highWaterSeq: 1,
          firstAvailableSeq: 1,
          summary: {
            sessionId: 'sess-gw-1',
            nodeId: 'node-desktop-1',
            workspaceId: 'ws-1',
            workspaceLabel: 'Workspace 1',
            provider: 'ola-runtime',
            agentName: 'Ola',
            title: 'Test Session',
            state: 'running',
            stateSource: 'runtime',
            capabilities: ['session.read'],
            pendingApprovalCount: 0,
            epoch: 'ep-1',
            revision: 1,
            createdAt: '2026-12-23T00:00:00Z',
            updatedAt: '2026-12-23T00:00:00Z'
          },
          entries: [],
          pendingApprovals: []
        }),
        subscribe: (listener) => {
          emitStreamEvent = listener
          return () => {
            emitStreamEvent = undefined
          }
        },
        detach: () => undefined
      }),
      prompt: async () => ({ runId: 'run-1' }),
      cancel: async () => undefined
    }

    const registry = new AgentSessionRegistry()
    registry.register(provider)
    const nowSec = Math.floor(Date.now() / 1000)
    const authorization = new AgentAuthorizationService({
      isRemoteAllowed: () => true,
      verifier: () => ({
        ticketId: 'ticket-1',
        accountId: 'acc-1',
        subjectNodeId: 'node-mobile-1',
        targetNodeId: 'node-desktop-1',
        sessionId: 'sess-gw-1',
        capabilities: ['session.read'],
        issuedAt: nowSec,
        expiresAt: nowSec + 300,
        scope: {
          workspaceId: 'ws-1',
          actions: ['session.read']
        }
      })
    })

    let boundGrantId = ''
    const gateway = new AgentRpcGateway({
      registry,
      authorization,
      notificationPublisher: publisher,
      workspaces: {
        listAuthorizedWorkspaces: () => [],
        resolveWorkspaceRoot: () => undefined
      },
      send: (_connId, msg) => {
        if (msg.kind === 'agent.ready') {
          boundGrantId = msg.grantId
        }
      }
    })

    await gateway.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.hello',
      requestId: 'req-hello',
      ticket: 'signed-ticket',
      features: ['agent-session-v1', 'push-notifications-v1']
    })

    expect(boundGrantId).toBeTruthy()
    await gateway.dispatch('conn-1', {
      version: OLA_REMOTE_RPC_VERSION,
      kind: 'agent.session.attach',
      requestId: 'req-attach',
      grantId: boundGrantId,
      sessionId: 'ola-runtime:sess-gw-1'
    })

    emitStreamEvent?.({
      streamId: 'main',
      epoch: 'ep-1',
      seq: 2,
      timestamp: '2026-12-23T00:00:01Z',
      eventType: 'approval.pending',
      payload: {
        approvalId: 'appr-gw-1',
        expiresAt: '2026-12-23T00:05:01Z',
        secretToolArgs: 'do-not-leak'
      }
    })
    emitStreamEvent?.({
      streamId: 'main',
      epoch: 'ep-1',
      seq: 3,
      timestamp: '2026-12-23T00:00:02Z',
      eventType: 'run.completed',
      payload: { runId: 'run-1', output: 'secret output' }
    })
    emitStreamEvent?.({
      streamId: 'main',
      epoch: 'ep-1',
      seq: 4,
      timestamp: '2026-12-23T00:00:03Z',
      eventType: 'run.failed',
      payload: { runId: 'run-2', code: 'INTERNAL_ERROR', stderr: '/secret/path' }
    })

    await vi.waitFor(() => {
      expect(published).toHaveLength(3)
    })

    expect(published).toEqual([
      {
        nodeId: 'node-desktop-1',
        eventType: 'approval.pending',
        sessionId: 'ola-runtime:sess-gw-1',
        approvalId: 'appr-gw-1',
        expiresAt: '2026-12-23T00:05:01Z'
      },
      {
        nodeId: 'node-desktop-1',
        eventType: 'run.completed',
        sessionId: 'ola-runtime:sess-gw-1'
      },
      {
        nodeId: 'node-desktop-1',
        eventType: 'run.failed',
        sessionId: 'ola-runtime:sess-gw-1'
      }
    ])

    gateway.revokeAll()
    publisher.dispose()
  })
})
