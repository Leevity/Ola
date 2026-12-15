import { describe, expect, it } from 'vitest'
import { InMemoryAgentTaskRepository } from '../../src/main/remote/agents/agent-task-repository'
import { AgentTaskQueue } from '../../src/main/remote/agents/agent-task-queue'
import { AgentTaskScheduler } from '../../src/main/remote/agents/agent-task-scheduler'
import {
  AgentSummaryPublisher,
  redactAgentSessionSummary
} from '../../src/main/remote/agents/agent-summary-publisher'
import { AgentSessionRegistry } from '../../src/main/remote/agents/agent-session-registry'
import { TerminalInputLeaseManager } from '../../src/main/remote/agents/terminal-input-lease'

describe('T18: Headless Main-process AgentTaskScheduler', () => {
  it('executes queued tasks in priority order with per-workspace serialization', async () => {
    const repo = new InMemoryAgentTaskRepository()
    const queue = new AgentTaskQueue(repo)
    const executedOrder: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const scheduler = new AgentTaskScheduler({
      queue,
      maxConcurrentTasks: 2,
      executor: {
        async executeTask(task) {
          executedOrder.push(task.prompt)
          if (task.prompt === 'first-ws1') {
            await firstGate
          }
          return { sessionId: `ola-runtime:${task.taskId}`, runId: `run-${task.taskId}` }
        }
      }
    })

    const t1 = scheduler.submit({
      requestId: 'req-1',
      accountId: 'acc-1',
      sourceNodeId: 'node-mobile',
      nodeId: 'node-desktop',
      workspaceId: 'ws-1',
      profileId: 'ola-build',
      prompt: 'first-ws1',
      priority: 10
    })
    // Same workspace -> waits behind t1 even though higher priority
    const t2 = scheduler.submit({
      requestId: 'req-2',
      accountId: 'acc-1',
      sourceNodeId: 'node-mobile',
      nodeId: 'node-desktop',
      workspaceId: 'ws-1',
      profileId: 'ola-build',
      prompt: 'low-ws1',
      priority: 5
    })
    const t3 = scheduler.submit({
      requestId: 'req-3',
      accountId: 'acc-1',
      sourceNodeId: 'node-mobile',
      nodeId: 'node-desktop',
      workspaceId: 'ws-1',
      profileId: 'ola-build',
      prompt: 'high-ws1',
      priority: 50
    })

    // Idempotent duplicate submit returns the same taskId
    const dup = scheduler.submit({
      requestId: 'req-1',
      accountId: 'acc-1',
      sourceNodeId: 'node-mobile',
      nodeId: 'node-desktop',
      workspaceId: 'ws-1',
      profileId: 'ola-build',
      prompt: 'first-ws1',
      priority: 10
    })
    expect(dup.taskId).toBe(t1.taskId)

    // Only t1 should be running in ws-1 right now
    expect(scheduler.activeCount).toBe(1)
    expect(repo.getById(t2.taskId)?.state).toBe('queued')
    expect(repo.getById(t3.taskId)?.state).toBe('queued')

    releaseFirst()
    await new Promise((r) => setTimeout(r, 30))

    expect(executedOrder).toEqual(['first-ws1', 'high-ws1', 'low-ws1'])
    expect(repo.getById(t1.taskId)?.state).toBe('completed')
    expect(repo.getById(t2.taskId)?.state).toBe('completed')
    expect(repo.getById(t3.taskId)?.state).toBe('completed')
  })

  it('marks interrupted running tasks as unknown on startup recovery and supports cancel', async () => {
    const repo = new InMemoryAgentTaskRepository()
    const queue = new AgentTaskQueue(repo)
    const { task: interrupted } = queue.submit({
      requestId: 'req-crash',
      accountId: 'acc-1',
      sourceNodeId: 'node-m',
      nodeId: 'node-d',
      workspaceId: 'ws-1',
      profileId: 'ola-build',
      prompt: 'in-flight before restart'
    })
    queue.markRunning(interrupted.taskId, 'ola-runtime:s1', 'run-1')

    const scheduler = new AgentTaskScheduler({
      queue,
      executor: {
        async executeTask() {
          return {}
        }
      }
    })
    const recoveredCount = scheduler.start()
    expect(recoveredCount).toBe(1)
    expect(repo.getById(interrupted.taskId)?.state).toBe('unknown')

    const queued = queue.submit({
      requestId: 'req-cancel',
      accountId: 'acc-1',
      sourceNodeId: 'node-m',
      nodeId: 'node-d',
      workspaceId: 'ws-1',
      profileId: 'ola-build',
      prompt: 'cancel me'
    }).task
    const cancelled = await scheduler.cancel(queued.taskId)
    expect(cancelled.state).toBe('cancelled')
  })
})

describe('T17 & T21: Redacted directory publisher and terminal input lease reclaim', () => {
  it('redacts secrets and publishes monotonic revisions with tombstones when enabled', async () => {
    const summary = redactAgentSessionSummary({
      sessionId: 'ola-runtime:s1',
      nodeId: 'node-d1',
      workspaceId: 'ws-1',
      workspaceLabel: 'Repo',
      provider: 'ola-runtime',
      agentName: 'Ola',
      title: 'Fix auth api_key=sk-secret123',
      state: 'running',
      stateSource: 'runtime',
      capabilities: ['session.read'],
      pendingApprovalCount: 1,
      epoch: 'ep-1',
      revision: 3,
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:01:00.000Z'
    })
    expect(summary.title).not.toContain('sk-secret123')
    expect(summary.title).toContain('[redacted]')

    const uploads: Array<{ revision: number; count: number }> = []
    let enabled = false
    const publisher = new AgentSummaryPublisher({
      nodeId: 'node-d1',
      registry: new AgentSessionRegistry(),
      isEnabled: () => enabled,
      upload: async (_nodeId, payload) => {
        uploads.push({ revision: payload.revision, count: payload.sessions.length })
      }
    })
    expect((await publisher.publishNow()).published).toBe(false)
    enabled = true
    expect((await publisher.publishNow()).revision).toBe(1)
    expect((await publisher.publishNow()).revision).toBe(2)
    expect(uploads.map((u) => u.revision)).toEqual([1, 2])
  })

  it('enforces exclusive terminal write lease and instant desktop local reclaim', () => {
    const leases = new TerminalInputLeaseManager({ leaseTtlMs: 60_000 })
    const l1 = leases.acquire('conn-1', 'local-pty:t1', 'read-write')
    expect(l1.mode).toBe('read-write')

    // Second connection cannot grab read-write lease simultaneously
    expect(() => leases.acquire('conn-2', 'local-pty:t1', 'read-write')).toThrow(
      /LEASE_CONFLICT|already has an active write lease/
    )

    // Read-only lease is allowed concurrently
    const ro = leases.acquire('conn-2', 'local-pty:t1', 'read-only')
    expect(ro.mode).toBe('read-only')

    // Local desktop user typing immediately reclaims write lease
    expect(leases.reclaimLocal('local-pty:t1')).toBe(true)
    expect(() => leases.assertWriteLease('conn-1', 'local-pty:t1', l1.leaseId)).toThrow(/reclaimed/)
  })
})
