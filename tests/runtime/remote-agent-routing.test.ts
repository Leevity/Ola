import { describe, expect, it, vi } from 'vitest'
import {
  AgentTaskRouter,
  AgentTaskRoutingError,
  type RoutableNodeDescriptor
} from '../../src/main/remote/agents/agent-task-routing'

describe('remote-agent cross-node task routing (T22)', () => {
  const baseNodes = (): RoutableNodeDescriptor[] => [
    {
      nodeId: 'node-mac-1',
      online: true,
      capabilities: ['task.execute', 'acp.attach'],
      activeTaskCount: 2,
      workspaceIds: ['ws-1']
    },
    {
      nodeId: 'node-mac-2',
      online: true,
      capabilities: ['task.execute'],
      activeTaskCount: 0,
      workspaceIds: ['ws-1']
    },
    {
      nodeId: 'node-offline',
      online: false,
      capabilities: ['task.execute'],
      activeTaskCount: 0,
      workspaceIds: ['ws-1']
    },
    {
      nodeId: 'node-readonly',
      online: true,
      capabilities: ['agent.discovery'],
      activeTaskCount: 0,
      workspaceIds: ['ws-1']
    }
  ]

  it('defaults to pinned routing and rejects offline nodes without auto-migrating', () => {
    const router = new AgentTaskRouter({ resolveNodes: baseNodes })

    const routed = router.routeTask({
      taskId: 'task-1',
      workspaceId: 'ws-1',
      profileId: 'ola-runtime-default',
      promptPreview: 'Run tests',
      targetNodeId: 'node-mac-1'
    })
    expect(routed.assignedNodeId).toBe('node-mac-1')
    expect(routed.ownershipVersion).toBe(1)
    expect(routed.routingPolicy).toBe('pinned')

    expect(() =>
      router.routeTask({
        taskId: 'task-offline',
        workspaceId: 'ws-1',
        profileId: 'ola-runtime-default',
        promptPreview: 'Offline test',
        targetNodeId: 'node-offline'
      })
    ).toThrowError(AgentTaskRoutingError)

    try {
      router.routeTask({
        taskId: 'task-offline',
        workspaceId: 'ws-1',
        profileId: 'ola-runtime-default',
        promptPreview: 'Offline test',
        targetNodeId: 'node-offline'
      })
    } catch (err) {
      expect((err as AgentTaskRoutingError).code).toBe('NODE_OFFLINE')
    }
  })

  it('rejects nodes lacking task.execute capability with NODE_INELIGIBLE', () => {
    const router = new AgentTaskRouter({ resolveNodes: baseNodes })
    try {
      router.routeTask({
        taskId: 'task-ineligible',
        workspaceId: 'ws-1',
        profileId: 'ola-runtime-default',
        promptPreview: 'Check',
        targetNodeId: 'node-readonly'
      })
      expect.unreachable('should have thrown NODE_INELIGIBLE')
    } catch (err) {
      expect((err as AgentTaskRoutingError).code).toBe('NODE_INELIGIBLE')
    }
  })

  it('picks the least-loaded eligible online node under least_loaded policy', () => {
    const router = new AgentTaskRouter({ resolveNodes: baseNodes })
    const routed = router.routeTask({
      taskId: 'task-ll',
      workspaceId: 'ws-1',
      profileId: 'ola-runtime-default',
      promptPreview: 'Balance',
      routingPolicy: 'least_loaded'
    })
    expect(routed.assignedNodeId).toBe('node-mac-2')
  })

  it('enforces explicit confirmation and atomic CAS ownership on reassignment (zero double-run)', () => {
    const revoked = vi.fn()
    const router = new AgentTaskRouter({
      resolveNodes: baseNodes,
      onOwnershipRevoked: revoked
    })

    router.routeTask({
      taskId: 'task-cas',
      workspaceId: 'ws-1',
      profileId: 'ola-runtime-default',
      promptPreview: 'Build',
      targetNodeId: 'node-mac-1'
    })

    // Reject unconfirmed reassignment
    expect(() =>
      router.reassignTask({
        taskId: 'task-cas',
        fromNodeId: 'node-mac-1',
        toNodeId: 'node-mac-2',
        expectedOwnershipVersion: 1,
        confirmed: false
      })
    ).toThrowError(AgentTaskRoutingError)

    // Confirmed reassignment bumps version and revokes previous owner
    const reassigned = router.reassignTask({
      taskId: 'task-cas',
      fromNodeId: 'node-mac-1',
      toNodeId: 'node-mac-2',
      expectedOwnershipVersion: 1,
      confirmed: true
    })
    expect(reassigned.assignedNodeId).toBe('node-mac-2')
    expect(reassigned.ownershipVersion).toBe(2)
    expect(revoked).toHaveBeenCalledWith('task-cas', 'node-mac-1')
    expect(router.verifyOwnership('task-cas', 'node-mac-1', 1)).toBe(false)
    expect(router.verifyOwnership('task-cas', 'node-mac-2', 2)).toBe(true)

    // Stale CAS attempt fails with TASK_OWNERSHIP_CONFLICT
    try {
      router.reassignTask({
        taskId: 'task-cas',
        fromNodeId: 'node-mac-1',
        toNodeId: 'node-mac-2',
        expectedOwnershipVersion: 1,
        confirmed: true
      })
      expect.unreachable('stale CAS should fail')
    } catch (err) {
      expect((err as AgentTaskRoutingError).code).toBe('TASK_OWNERSHIP_CONFLICT')
    }
  })

  it('redacts sensitive secrets from promptPreview when routing tasks', () => {
    const router = new AgentTaskRouter({ resolveNodes: baseNodes })
    const routed = router.routeTask({
      taskId: 'task-redact',
      workspaceId: 'ws-1',
      profileId: 'ola-runtime-default',
      promptPreview: 'Deploy with api_key=sk-1234567890abcdef and Bearer secretToken12345',
      targetNodeId: 'node-mac-1'
    })
    expect(routed.task.promptPreview).not.toContain('sk-1234567890abcdef')
    expect(routed.task.promptPreview).not.toContain('secretToken12345')
    expect(routed.task.promptPreview).toContain('[REDACTED]')
  })
})
