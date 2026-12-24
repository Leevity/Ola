import os from 'node:os'
import { computeWorkspaceHash } from '../domain/workspace-binding-store'

/**
 * WP-4.3: Sanitized Mesh Node Capability Tags.
 * Architecture red line: NEVER include plaintext filesystem paths, project names, prompts,
 * or credentials in tags published to Ola-admin node directory.
 */
export interface MeshCapabilityTags {
  nodeRole: 'desktop' | 'ola-node' | 'mobile'
  platform: string
  arch: string
  canCoordinate: boolean
  maxConcurrentChildren: number
  /** Installed external CLI runner IDs (e.g. ['claude-code', 'codex', 'cursor']). */
  runners: string[]
  /** Strictly SHA-256 hashed workspace identifiers — never plaintext paths. */
  workspaceHashes: string[]
  tags: string[]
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
    new Set((input.workspaceKeys ?? []).filter((k) => k.trim().length > 0).map(computeWorkspaceHash))
  )
  const extra = Array.from(
    new Set(
      (input.extraTags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter((t) => /^[a-z0-9:._-]{1,64}$/.test(t))
    )
  )

  return {
    nodeRole: input.nodeRole,
    platform: process.platform,
    arch: os.arch(),
    canCoordinate: input.canCoordinate ?? input.nodeRole !== 'mobile',
    maxConcurrentChildren: Math.max(1, input.maxConcurrentChildren ?? 3),
    runners: safeRunnerIds,
    workspaceHashes,
    tags: [
      `role:${input.nodeRole}`,
      `os:${process.platform}`,
      ...safeRunnerIds.map((r) => `runner:${r}`),
      ...extra
    ]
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
      if (!node.tags.includes(tag.toLowerCase())) return false
    }
  }
  return true
}
