/**
 * WP-4.4: External CLI Runner Abstraction & Security Policy.
 * - Default permission mode is ALWAYS 'standard'.
 * - 'full-access' requires explicit user opt-in (`allowFullAccess: true`).
 * - Credentials / API keys / tokens are NEVER logged, synced, or included in handoff payloads.
 */

export type ExternalRunnerPermissionMode =
  | 'standard'
  | 'approve-edits'
  | 'read-only'
  | 'full-access'

export interface ExternalRunnerDescriptor {
  id: string
  name: string
  protocol: 'acp' | 'cli'
  executable: string
  available: boolean
  version?: string | null
  defaultPermissionMode: ExternalRunnerPermissionMode
  supportedPermissionModes: ExternalRunnerPermissionMode[]
}

export interface ExternalRunnerRunRequest {
  runnerId: string
  cwd: string
  prompt: string
  permissionMode?: ExternalRunnerPermissionMode
  /** Must be explicitly true to allow 'full-access'; otherwise downgraded to 'standard'. */
  allowFullAccess?: boolean
  timeoutMs?: number
  ticketId?: string
  handoffId?: string
}

export interface NormalizedRunnerEvent {
  type: 'started' | 'delta' | 'tool_call' | 'approval_required' | 'completed' | 'failed'
  runnerId: string
  timestamp: number
  text?: string
  toolName?: string
  status?: string
  error?: string
}

export interface ExternalRunnerResult {
  ok: boolean
  runnerId: string
  permissionMode: ExternalRunnerPermissionMode
  exitCode: number | null
  output: string
  events: NormalizedRunnerEvent[]
  durationMs: number
  error?: string
}

export interface ExternalCliRunner {
  readonly descriptor: ExternalRunnerDescriptor
  run(
    request: ExternalRunnerRunRequest,
    onEvent?: (event: NormalizedRunnerEvent) => void
  ): Promise<ExternalRunnerResult>
}

const SECRET_ENV_KEY_PATTERN = /(KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|CREDENTIAL|COOKIE)/i
const SECRET_VALUE_PATTERN =
  /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|Bearer\s+[A-Za-z0-9._-]{16,}|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END\s+[A-Z ]*PRIVATE KEY-----)/g

export function resolveEffectivePermissionMode(
  requested?: ExternalRunnerPermissionMode,
  allowFullAccess = false
): ExternalRunnerPermissionMode {
  if (!requested) return 'standard'
  if (requested === 'full-access' && !allowFullAccess) {
    return 'standard'
  }
  return requested
}

/** Redacts secret values before writing runner logs, sync records, or handoff summaries. */
export function redactRunnerText(text: string): string {
  return text.replace(SECRET_VALUE_PATTERN, '[REDACTED_SECRET]')
}

/** Strips sensitive env var values for safe diagnostic metadata. */
export function sanitizeEnvForDiagnostics(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    out[k] = SECRET_ENV_KEY_PATTERN.test(k) ? '[REDACTED]' : redactRunnerText(v)
  }
  return out
}
