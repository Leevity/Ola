import {
  nodeSatisfiesCapabilities,
  type MeshCapabilityTags
} from '../remote/mesh-capability-tags'
import type { HandoffTicket } from '../../shared/handoff/handoff-ticket'

export interface MeshNodeDirectoryEntry {
  nodeId: string
  online: boolean
  capabilities: MeshCapabilityTags
}

export interface SubtaskDispatchResult {
  dispatched: boolean
  assignedNodeId: string
  mode: 'local' | 'remote_mesh'
  outputSummary?: string
  error?: string
}

export type SubtaskExecutorFn = (
  nodeId: string,
  handoff: HandoffTicket
) => Promise<{ ok: boolean; summary?: string; error?: string }>

export class MeshSubtaskDispatcher {
  private readonly localNodeId: string
  private readonly listNodes: () => MeshNodeDirectoryEntry[]
  private readonly executeLocal: SubtaskExecutorFn
  private readonly executeRemote?: SubtaskExecutorFn

  constructor(options: {
    localNodeId: string
    listNodes: () => MeshNodeDirectoryEntry[]
    executeLocal: SubtaskExecutorFn
    executeRemote?: SubtaskExecutorFn
  }) {
    this.localNodeId = options.localNodeId
    this.listNodes = options.listNodes
    this.executeLocal = options.executeLocal
    this.executeRemote = options.executeRemote
  }

  selectEligibleNode(requirements: {
    workspaceHash?: string
    runnerId?: string
    requiredTags?: readonly string[]
    preferredNodeId?: string | null
  }): MeshNodeDirectoryEntry | null {
    const online = this.listNodes().filter((n) => n.online)
    if (requirements.preferredNodeId) {
      const preferred = online.find(
        (n) =>
          n.nodeId === requirements.preferredNodeId &&
          nodeSatisfiesCapabilities(n.capabilities, requirements)
      )
      if (preferred) return preferred
    }
    const local = online.find(
      (n) =>
        n.nodeId === this.localNodeId && nodeSatisfiesCapabilities(n.capabilities, requirements)
    )
    if (local) return local
    return (
      online.find((n) => nodeSatisfiesCapabilities(n.capabilities, requirements)) ?? null
    )
  }

  async dispatch(
    handoff: HandoffTicket,
    requirements: {
      workspaceHash?: string
      runnerId?: string
      requiredTags?: readonly string[]
      preferredNodeId?: string | null
    } = {}
  ): Promise<SubtaskDispatchResult> {
    const selected = this.selectEligibleNode({
      ...requirements,
      runnerId: requirements.runnerId ?? handoff.toRunnerId ?? undefined,
      preferredNodeId: requirements.preferredNodeId ?? handoff.targetNodeId
    })

    if (!selected) {
      return {
        dispatched: false,
        assignedNodeId: this.localNodeId,
        mode: 'local',
        error: 'No online edge node satisfies the required capabilities'
      }
    }

    const isLocal = selected.nodeId === this.localNodeId
    const executor = isLocal ? this.executeLocal : this.executeRemote
    if (!executor) {
      return {
        dispatched: false,
        assignedNodeId: selected.nodeId,
        mode: 'remote_mesh',
        error: 'Remote mesh executor is not configured'
      }
    }

    const res = await executor(selected.nodeId, handoff)
    return {
      dispatched: res.ok,
      assignedNodeId: selected.nodeId,
      mode: isLocal ? 'local' : 'remote_mesh',
      outputSummary: res.summary,
      error: res.error
    }
  }
}
