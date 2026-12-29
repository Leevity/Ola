import os from 'node:os'
import { computeWorkspaceHash } from '../domain/workspace-binding-store'

/**
 * Exact 10-item allowlist mirroring Ola-admin `meshRedactedCapabilityTags`
 * in `server/internal/httpapi/mesh.go`.
 */
export const MESH_REDACTED_CAPABILITY_TAGS = [
  'build',
  'release',
  'desktop-test',
  'mobile-test',
  'server-test',
  'coordinator',
  'cli:claude-code',
  'cli:codex',
  'cli:cursor',
  'cli:gemini'
] as const

export type MeshRedactedCapabilityTag = (typeof MESH_REDACTED_CAPABILITY_TAGS)[number]

const ALLOWED_CAPABILITY_TAG_SET = new Set<string>(MESH_REDACTED_CAPABILITY_TAGS)

export function isAllowedMeshCapabilityTag(tag: string): tag is MeshRedactedCapabilityTag {
  return ALLOWED_CAPABILITY_TAG_SET.has(tag)
}

/**
 * WP-4.3: Sanitized Mesh Node Capability Tags.
 * Architecture red line: NEVER include plaintext filesystem paths, project names, prompts,
 * or credentials in tags published to Ola-admin node directory.
 * Role and platform are carried in dedicated fields (`nodeRole`, `platform`, `arch`),
 * while `tags` strictly adheres to Ola-admin's 10-item `meshRedactedCapabilityTags` allowlist.
 */
export interface MeshCapabilityTags {
  nodeRole: 'desktop' | 'ola-node' | 'mobile'
  platform: string
  arch: string
  canCoordinate: boolean
  maxConcurrentChildren: number
  /** Installed external CLI runner IDs (e.g. ['claude-code', 'codex', 'cursor', 'gemini']). */
  runners: string[]
  /** Strictly SHA-256 hashed workspace identifiers — never plaintext paths. */
  workspaceHashes: string[]
  /** Strictly allowlisted Ola-admin redacted capability tags. */
  tags: MeshRedactedCapabilityTag[]
}

export function buildSanitizedCapabilityTags(input: {
  nodeRole: 'desktop' | 'ola-node' | 'mobile'
  runners?: readonly string[]
  workspaceKeys?: readonly string[]
  canCoordinate?: boolean
  maxConcurrentChildren?: number
  extraTags?: readonly string[]
}): MeshCapabilityTags {
  const safeRunnerIds = Array.from(
    new Set(
      (input.runners ?? [])
        .map((r) => r.trim().toLowerCase())
        .filter((r) => /^[a-z0-9_-]{1,48}$/.test(r))
    )
  )
  const workspaceHashes = Array.from(
    new Set(
      (input.workspaceKeys ?? []).filter((k) => k.trim().length > 0).map(computeWorkspaceHash)
    )
  )

  const canCoordinate = input.canCoordinate ?? input.nodeRole !== 'mobile'
  const candidateTags: string[] = []
  if (canCoordinate) {
    candidateTags.push('coordinator')
  }
  for (const runnerId of safeRunnerIds) {
    candidateTags.push(`cli:${runnerId}`)
  }
  for (const raw of input.extraTags ?? []) {
    const normalized = raw.trim().toLowerCase()
    if (normalized === 'edge-coordinator') {
      candidateTags.push('coordinator')
    } else if (normalized.startsWith('runner:')) {
      candidateTags.push(`cli:${normalized.slice('runner:'.length)}`)
    } else {
      candidateTags.push(normalized)
    }
  }

  const tags = Array.from(new Set(candidateTags)).filter(isAllowedMeshCapabilityTag)

  return {
    nodeRole: input.nodeRole,
    platform: process.platform,
    arch: os.arch(),
    canCoordinate,
    maxConcurrentChildren: Math.max(1, input.maxConcurrentChildren ?? 3),
    runners: safeRunnerIds,
    workspaceHashes,
    tags
  }
}

export function nodeSatisfiesCapabilities(
  node: MeshCapabilityTags,
  requirements: {
    workspaceHash?: string
    runnerId?: string
    requiredTags?: readonly string[]
  }
): boolean {
  if (requirements.workspaceHash && !node.workspaceHashes.includes(requirements.workspaceHash)) {
    return false
  }
  if (requirements.runnerId && !node.runners.includes(requirements.runnerId.toLowerCase())) {
    return false
  }
  if (requirements.requiredTags) {
    for (const tag of requirements.requiredTags) {
      if (!node.tags.includes(tag.toLowerCase() as MeshRedactedCapabilityTag)) return false
    }
  }
  return true
}
