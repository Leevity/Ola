import path from 'node:path'
import { TaskTicketStore } from '../main/domain/task-ticket-store'
import { WorkspaceBindingStore } from '../main/domain/workspace-binding-store'
import { HandoffStore } from '../main/orchestrator/handoff-store'
import { EdgeOrchestrator } from '../main/orchestrator/orchestrator'
import { FencingTermStore } from '../main/orchestrator/fencing-term-store'
import {
  SubtaskNonceReplayCache,
  verifySubtaskEnvelope,
  type IssuerDeviceKeyInfo,
  type SignedSubtaskEnvelope,
  type SubtaskVerifyResult
} from '../main/orchestrator/subtask-command-security'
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
 * WP-4.4 + WP-SEC-2 + WP-ARCH-1: Headless edge coordinator host for Linux `ola-node`
 * (zero Electron imports). Persists `max_seen_term` and anti-replay nonce cache on disk.
 */
export class HeadlessNodeCoordinator {
  readonly nodeId: string
  readonly dataDir: string
  readonly ticketStore: TaskTicketStore
  readonly workspaceBindings: WorkspaceBindingStore
  readonly handoffStore: HandoffStore
  readonly artifacts: ArtifactCollector
  readonly fencingTermStore: FencingTermStore
  readonly nonceReplayCache: SubtaskNonceReplayCache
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
    this.fencingTermStore = new FencingTermStore(path.join(options.dataDir, 'max-seen-terms.json'))
    this.nonceReplayCache = new SubtaskNonceReplayCache({
      persistPath: path.join(options.dataDir, 'nonce-replay-cache.json')
    })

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
      handoffStore: this.handoffStore,
      fencingTermStore: this.fencingTermStore
    })
  }

  /**
   * Verifies an incoming signed subtask command envelope against Ed25519 signature,
   * ±5m time window, issuer revocation, nonce anti-replay cache, and persisted `max_seen_term`.
   */
  verifyIncomingSubtask(
    envelope: Partial<SignedSubtaskEnvelope> | null | undefined,
    resolveIssuerKey: (deviceId: string) => IssuerDeviceKeyInfo | null,
    nowMs?: number
  ): SubtaskVerifyResult {
    return verifySubtaskEnvelope(envelope, {
      resolveIssuerKey,
      nonceCache: this.nonceReplayCache,
      fencingTermStore: this.fencingTermStore,
      nowMs
    })
  }
}
