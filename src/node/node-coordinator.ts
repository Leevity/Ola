import path from 'node:path'
import { TaskTicketStore } from '../main/domain/task-ticket-store'
import { WorkspaceBindingStore } from '../main/domain/workspace-binding-store'
import { HandoffStore } from '../main/orchestrator/handoff-store'
import { EdgeOrchestrator } from '../main/orchestrator/orchestrator'
import { ArtifactCollector } from '../main/external-runners/artifact-collector'
import { buildHeadlessNodeCapabilities } from './node-capabilities'
import type { MeshCapabilityTags } from '../main/remote/mesh-capability-tags'

export interface HeadlessNodeCoordinatorOptions {
  nodeId: string
  dataDir: string
  workspacePaths?: string[]
  runners?: string[]
}

/**
 * WP-4.4: Headless edge coordinator host for Linux `ola-node` (zero Electron imports).
 */
export class HeadlessNodeCoordinator {
  readonly nodeId: string
  readonly dataDir: string
  readonly ticketStore: TaskTicketStore
  readonly workspaceBindings: WorkspaceBindingStore
  readonly handoffStore: HandoffStore
  readonly artifacts: ArtifactCollector
  readonly orchestrator: EdgeOrchestrator
  readonly capabilities: MeshCapabilityTags

  constructor(options: HeadlessNodeCoordinatorOptions) {
    this.nodeId = options.nodeId
    this.dataDir = options.dataDir
    this.ticketStore = new TaskTicketStore(path.join(options.dataDir, 'task-tickets.json'))
    this.workspaceBindings = new WorkspaceBindingStore(
      path.join(options.dataDir, 'workspace-bindings.json')
    )
    this.handoffStore = new HandoffStore(path.join(options.dataDir, 'handoff-tickets.json'))
    this.artifacts = new ArtifactCollector(path.join(options.dataDir, 'artifacts'))

    const workspaceKeys: string[] = []
    for (const [idx, localPath] of (options.workspacePaths ?? []).entries()) {
      const wsId = `node-ws-${idx + 1}`
      this.workspaceBindings.bind({
        workspaceId: wsId,
        localPath,
        boundNodeId: options.nodeId
      })
      workspaceKeys.push(`${wsId}:${path.resolve(localPath)}`)
    }

    this.capabilities = buildHeadlessNodeCapabilities({
      workspaceKeys,
      runners: options.runners
    })

    this.orchestrator = new EdgeOrchestrator({
      nodeId: options.nodeId,
      ticketStore: this.ticketStore,
      handoffStore: this.handoffStore
    })
  }
}
