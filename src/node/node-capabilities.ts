import { execFileSync } from 'node:child_process'
import {
  buildSanitizedCapabilityTags,
  type MeshCapabilityTags
} from '../main/remote/mesh-capability-tags'

export interface ProbedCliRunner {
  id: string
  executable: string
  available: boolean
  version: string | null
}

const KNOWN_NODE_RUNNERS: ReadonlyArray<{ id: string; executable: string; versionArg: string }> = [
  { id: 'claude-code', executable: 'claude', versionArg: '--version' },
  { id: 'codex', executable: 'codex', versionArg: '--version' },
  { id: 'gemini', executable: 'gemini', versionArg: '--version' },
  { id: 'cursor', executable: 'cursor-agent', versionArg: '--version' },
  { id: 'ola', executable: 'ola', versionArg: '--version' }
]

export function probeInstalledCliRunners(): ProbedCliRunner[] {
  const results: ProbedCliRunner[] = []
  for (const entry of KNOWN_NODE_RUNNERS) {
    try {
      const out = execFileSync(entry.executable, [entry.versionArg], {
        encoding: 'utf8',
        timeout: 2_000,
        stdio: ['ignore', 'pipe', 'pipe']
      }).trim()
      const match = out.match(/([0-9]+\.[0-9]+\.[0-9]+)/)
      results.push({
        id: entry.id,
        executable: entry.executable,
        available: true,
        version: match ? match[1] : out.slice(0, 32) || null
      })
    } catch {
      results.push({
        id: entry.id,
        executable: entry.executable,
        available: false,
        version: null
      })
    }
  }
  return results
}

export function buildHeadlessNodeCapabilities(options: {
  workspaceKeys?: readonly string[]
  runners?: readonly string[]
  maxConcurrentChildren?: number
}): MeshCapabilityTags {
  const runners =
    options.runners ??
    probeInstalledCliRunners()
      .filter((r) => r.available)
      .map((r) => r.id)

  return buildSanitizedCapabilityTags({
    nodeRole: 'ola-node',
    runners,
    workspaceKeys: options.workspaceKeys ?? [],
    canCoordinate: true,
    maxConcurrentChildren: options.maxConcurrentChildren ?? 3,
    extraTags: ['coordinator', 'build', 'server-test']
  })
}
