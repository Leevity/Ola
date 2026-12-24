/**
 * WP-SEC-2: Execution Node Policy Engine, Workspace Containment & Command Timeout Guard.
 * Zero Electron imports. Shared by Desktop Ola and headless `ola-node`.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { SubtaskCommandErrorCode } from '../../shared/protocol/frozen-protocol'

export type ExecutionPolicyMode = 'standard' | 'strict' | 'unrestricted'

export interface CommandPolicyRequest {
  workspaceRoot: string
  targetPaths?: readonly string[]
  commandLine?: string
  operationKind?: 'read' | 'write' | 'delete' | 'exec' | 'network'
  approvedByUser?: boolean
  mode?: ExecutionPolicyMode
}

export type CommandPolicyDecision =
  | { allowed: true; canonicalWorkspaceRoot: string }
  | {
      allowed: false
      code: Extract<SubtaskCommandErrorCode, 'WORKSPACE_ESCAPE_DENIED' | 'APPROVAL_REQUIRED'>
      reason: string
    }

const DESTRUCTIVE_COMMAND_PATTERNS: readonly RegExp[] = [
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\b/i,
  /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-zA-Z]*f/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bchmod\s+777\b/i
]

const SENSITIVE_CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws([\\/]|$)/i,
  /(^|[\\/])\.gnupg([\\/]|$)/i,
  /(^|[\\/])node-identity\.json$/i,
  /(^|[\\/])vault\.enc$/i,
  /(^|[\\/])\.vault-master\.key$/i,
  /(^|[\\/])\.ola[\\/]config\.json$/i
]

function resolveCanonicalPath(inputPath: string): string {
  const abs = path.resolve(inputPath)
  try {
    return fs.realpathSync(abs)
  } catch {
    // Target may not exist yet: resolve the deepest existing ancestor and re-append tail.
    const missingTail: string[] = []
    let cursor = abs
    while (!fs.existsSync(cursor)) {
      const parent = path.dirname(cursor)
      if (parent === cursor) break
      missingTail.unshift(path.basename(cursor))
      cursor = parent
    }
    const resolvedBase = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor
    return path.join(resolvedBase, ...missingTail)
  }
}

export function isPathInsideWorkspace(workspaceRoot: string, targetPath: string): boolean {
  const canonicalRoot = resolveCanonicalPath(workspaceRoot)
  const resolvedTarget = path.isAbsolute(targetPath)
    ? resolveCanonicalPath(targetPath)
    : resolveCanonicalPath(path.join(canonicalRoot, targetPath))

  const rel = path.relative(canonicalRoot, resolvedTarget)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Evaluates whether an execution node may run a subtask action under `standard` (default) policy:
 * - Workspace path traversal & symlink escape are ALWAYS denied with `WORKSPACE_ESCAPE_DENIED`.
 * - Sensitive credential access, destructive commands, and external network mutations require
 *   explicit user approval (`APPROVAL_REQUIRED`) unless `approvedByUser: true`.
 */
export function evaluateExecutionPolicy(request: CommandPolicyRequest): CommandPolicyDecision {
  const mode = request.mode ?? 'standard'
  const canonicalRoot = resolveCanonicalPath(request.workspaceRoot)

  if (request.targetPaths) {
    for (const rawTarget of request.targetPaths) {
      if (SENSITIVE_CREDENTIAL_PATTERNS.some((re) => re.test(rawTarget))) {
        if (!request.approvedByUser) {
          return {
            allowed: false,
            code: 'APPROVAL_REQUIRED',
            reason: `Access to sensitive credential path "${path.basename(rawTarget)}" requires explicit approval`
          }
        }
      }
      if (mode !== 'unrestricted' && !isPathInsideWorkspace(canonicalRoot, rawTarget)) {
        return {
          allowed: false,
          code: 'WORKSPACE_ESCAPE_DENIED',
          reason: `Path "${rawTarget}" escapes canonical workspace root`
        }
      }
    }
  }

  if (request.commandLine) {
    if (SENSITIVE_CREDENTIAL_PATTERNS.some((re) => re.test(request.commandLine!))) {
      if (!request.approvedByUser) {
        return {
          allowed: false,
          code: 'APPROVAL_REQUIRED',
          reason: 'Command references sensitive credential files and requires explicit approval'
        }
      }
    }
    if (DESTRUCTIVE_COMMAND_PATTERNS.some((re) => re.test(request.commandLine!))) {
      if (!request.approvedByUser) {
        return {
          allowed: false,
          code: 'APPROVAL_REQUIRED',
          reason: 'Destructive command requires explicit user approval'
        }
      }
    }
  }

  if (request.operationKind === 'network' && mode !== 'unrestricted' && !request.approvedByUser) {
    return {
      allowed: false,
      code: 'APPROVAL_REQUIRED',
      reason: 'External network mutation requires explicit user approval'
    }
  }

  return { allowed: true, canonicalWorkspaceRoot: canonicalRoot }
}

export class CommandTimeoutError extends Error {
  readonly code = 'COMMAND_TIMEOUT'

  constructor(timeoutMs: number) {
    super(`Subtask execution exceeded timeout of ${timeoutMs}ms`)
    this.name = 'CommandTimeoutError'
  }
}

export async function runWithCommandTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new CommandTimeoutError(timeoutMs))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  })
  try {
    return await Promise.race([work(controller.signal), timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
