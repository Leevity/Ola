import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { WorkspaceBinding } from '../../shared/domain/assistant-workspace-task'

/**
 * Computes a deterministic opaque hash for a workspace identifier.
 * Used when advertising workspace capability to Ola-admin without leaking plaintext paths or names.
 */
export function computeWorkspaceHash(workspaceKey: string): string {
  return createHash('sha256').update(workspaceKey.trim(), 'utf8').digest('hex').slice(0, 32)
}

export class WorkspaceBindingStore {
  private readonly filePath: string
  private readonly bindings = new Map<string, WorkspaceBinding>()
  private loaded = false

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), '.ola', 'workspace-bindings.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      if (!fs.existsSync(this.filePath)) return
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === 'object' && typeof item.workspaceId === 'string') {
            this.bindings.set(item.workspaceId, item as WorkspaceBinding)
          }
        }
      }
    } catch {
      // Ignore corrupt file
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    fs.writeFileSync(
      this.filePath,
      `${JSON.stringify(Array.from(this.bindings.values()), null, 2)}\n`,
      'utf8'
    )
  }

  bind(input: {
    workspaceId: string
    projectId?: string | null
    localPath?: string | null
    defaultAssistantId?: string | null
    boundNodeId?: string | null
  }): WorkspaceBinding {
    this.ensureLoaded()
    const hashSource = input.localPath?.trim()
      ? `${input.workspaceId}:${path.resolve(input.localPath)}`
      : input.workspaceId
    const binding: WorkspaceBinding = {
      workspaceId: input.workspaceId,
      workspaceHash: computeWorkspaceHash(hashSource),
      projectId: input.projectId ?? null,
      localPath: input.localPath ?? null,
      defaultAssistantId: input.defaultAssistantId ?? null,
      boundNodeId: input.boundNodeId ?? null,
      updatedAt: Date.now()
    }
    this.bindings.set(input.workspaceId, binding)
    this.persist()
    return { ...binding }
  }

  get(workspaceId: string): WorkspaceBinding | null {
    this.ensureLoaded()
    const found = this.bindings.get(workspaceId)
    return found ? { ...found } : null
  }

  getByHash(workspaceHash: string): WorkspaceBinding | null {
    this.ensureLoaded()
    for (const binding of this.bindings.values()) {
      if (binding.workspaceHash === workspaceHash) return { ...binding }
    }
    return null
  }

  list(): WorkspaceBinding[] {
    this.ensureLoaded()
    return Array.from(this.bindings.values()).map((b) => ({ ...b }))
  }
}
