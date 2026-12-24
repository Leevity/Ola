import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { HandoffArtifactRef } from '../../shared/handoff/handoff-ticket'
import { redactRunnerText } from './external-cli-runner'

export interface StoredArtifact extends HandoffArtifactRef {
  ticketId?: string | null
  handoffId?: string | null
  workspaceId: string
  contentType: string
  createdAt: number
  filePath: string
}

/**
 * WP-4.4: Collects, redacts, hashes, and persists structured artifacts (git diffs, patches,
 * test logs, reports) produced by external CLI runners or edge orchestrator steps.
 */
export class ArtifactCollector {
  private readonly baseDir: string
  private readonly index = new Map<string, StoredArtifact>()

  constructor(baseDir?: string) {
    this.baseDir = baseDir ?? path.join(os.homedir(), '.ola', 'artifacts')
  }

  collectTextArtifact(input: {
    workspaceId: string
    kind: HandoffArtifactRef['kind']
    label: string
    content: string
    ticketId?: string | null
    handoffId?: string | null
    contentType?: string
  }): StoredArtifact {
    fs.mkdirSync(this.baseDir, { recursive: true })
    const artifactId = `art-${randomUUID().slice(0, 12)}`
    const safeContent = redactRunnerText(input.content)
    const buf = Buffer.from(safeContent, 'utf8')
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const filePath = path.join(this.baseDir, `${artifactId}.txt`)
    fs.writeFileSync(filePath, buf)

    const meta: StoredArtifact = {
      artifactId,
      kind: input.kind,
      label: input.label,
      sha256,
      byteLength: buf.byteLength,
      ticketId: input.ticketId ?? null,
      handoffId: input.handoffId ?? null,
      workspaceId: input.workspaceId,
      contentType: input.contentType ?? 'text/plain; charset=utf-8',
      createdAt: Date.now(),
      filePath
    }
    this.index.set(artifactId, meta)
    return { ...meta }
  }

  list(filter: {
    workspaceId?: string
    ticketId?: string
    handoffId?: string
    limit?: number
  } = {}): StoredArtifact[] {
    let out = Array.from(this.index.values())
    if (filter.workspaceId) out = out.filter((a) => a.workspaceId === filter.workspaceId)
    if (filter.ticketId) out = out.filter((a) => a.ticketId === filter.ticketId)
    if (filter.handoffId) out = out.filter((a) => a.handoffId === filter.handoffId)
    out.sort((a, b) => b.createdAt - a.createdAt)
    if (filter.limit && filter.limit > 0) out = out.slice(0, filter.limit)
    return out.map((a) => ({ ...a }))
  }

  get(artifactId: string): { meta: StoredArtifact; content: string } | null {
    const meta = this.index.get(artifactId)
    if (!meta || !fs.existsSync(meta.filePath)) return null
    return {
      meta: { ...meta },
      content: fs.readFileSync(meta.filePath, 'utf8')
    }
  }
}
