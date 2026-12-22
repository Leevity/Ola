export type AcpPermissionMode = 'standard' | 'approve-edits' | 'read-only' | 'full-access'
export type AcpAgentDialect = 'claude' | 'codex' | 'gemini' | 'devin' | 'default'

export interface AcpAgentOverride {
  enabled?: boolean
  executablePath?: string
  extraArgs?: string[]
  env?: Record<string, string>
  permissionMode?: AcpPermissionMode
  mcpServerIds?: string[]
}

export interface CustomAcpAgentConfig {
  id: string
  name: string
  enabled: boolean
  command: string
  args: string[]
  env?: Record<string, string>
  dialectId?: AcpAgentDialect
  permissionMode?: AcpPermissionMode
  mcpServerIds?: string[]
}

export interface AcpAgentsUserConfig {
  schemaVersion: 1
  /** 'subagent' uses Ola's built-in TS sub-agent; any other string targets an external ACP agent ID. */
  defaultDelegationBackend: string
  overrides: Record<string, AcpAgentOverride>
  customAgents: CustomAcpAgentConfig[]
}

export const DEFAULT_ACP_AGENTS_CONFIG: AcpAgentsUserConfig = {
  schemaVersion: 1,
  defaultDelegationBackend: 'subagent',
  overrides: {},
  customAgents: []
}

const PERMISSION_MODES = new Set<AcpPermissionMode>([
  'standard',
  'approve-edits',
  'read-only',
  'full-access'
])

const DIALECTS = new Set<AcpAgentDialect>(['claude', 'codex', 'gemini', 'devin', 'default'])
const AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : []
}

function normalizeEnv(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value)
    .filter(([key, val]) => key.trim().length > 0 && typeof val === 'string')
    .map(([key, val]) => [key.trim(), val as string] as const)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function normalizePermissionMode(value: unknown): AcpPermissionMode | undefined {
  return typeof value === 'string' && PERMISSION_MODES.has(value as AcpPermissionMode)
    ? (value as AcpPermissionMode)
    : undefined
}

function normalizeDialect(value: unknown): AcpAgentDialect {
  return typeof value === 'string' && DIALECTS.has(value as AcpAgentDialect)
    ? (value as AcpAgentDialect)
    : 'default'
}

export function normalizeAcpAgentsConfig(raw: unknown): AcpAgentsUserConfig {
  if (!isRecord(raw)) {
    return {
      schemaVersion: 1,
      defaultDelegationBackend: 'subagent',
      overrides: {},
      customAgents: []
    }
  }

  const defaultDelegationBackend =
    typeof raw.defaultDelegationBackend === 'string' && raw.defaultDelegationBackend.trim()
      ? raw.defaultDelegationBackend.trim()
      : 'subagent'

  const overrides: Record<string, AcpAgentOverride> = {}
  if (isRecord(raw.overrides)) {
    for (const [id, entry] of Object.entries(raw.overrides)) {
      if (!AGENT_ID_RE.test(id) || !isRecord(entry)) continue
      const normalized: AcpAgentOverride = {}
      if (typeof entry.enabled === 'boolean') normalized.enabled = entry.enabled
      if (typeof entry.executablePath === 'string' && entry.executablePath.trim()) {
        normalized.executablePath = entry.executablePath.trim()
      }
      const extraArgs = normalizeStringArray(entry.extraArgs)
      if (extraArgs && extraArgs.length > 0) normalized.extraArgs = extraArgs
      const env = normalizeEnv(entry.env)
      if (env) normalized.env = env
      const permissionMode = normalizePermissionMode(entry.permissionMode)
      if (permissionMode) normalized.permissionMode = permissionMode
      const mcpServerIds = normalizeStringArray(entry.mcpServerIds)
      if (mcpServerIds) normalized.mcpServerIds = mcpServerIds
      overrides[id] = normalized
    }
  }

  const customAgents: CustomAcpAgentConfig[] = []
  const seenCustomIds = new Set<string>()
  if (Array.isArray(raw.customAgents)) {
    for (const item of raw.customAgents) {
      if (!isRecord(item)) continue
      const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : ''
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      const command = typeof item.command === 'string' ? item.command.trim() : ''
      if (!AGENT_ID_RE.test(id) || id === 'subagent' || seenCustomIds.has(id)) continue
      if (!name || !command) continue
      seenCustomIds.add(id)
      const args = normalizeStringArray(item.args) ?? []
      const env = normalizeEnv(item.env)
      const permissionMode = normalizePermissionMode(item.permissionMode) ?? 'standard'
      const mcpServerIds = normalizeStringArray(item.mcpServerIds)
      customAgents.push({
        id,
        name,
        enabled: item.enabled !== false,
        command,
        args,
        ...(env ? { env } : {}),
        dialectId: normalizeDialect(item.dialectId),
        permissionMode,
        ...(mcpServerIds ? { mcpServerIds } : {})
      })
    }
  }

  return {
    schemaVersion: 1,
    defaultDelegationBackend,
    overrides,
    customAgents
  }
}

export interface ResolvedExternalAcpCatalogItem {
  id: string
  name: string
  permissionMode?: AcpPermissionMode
  description?: string
}

export interface AcpCatalogListPayloadLike {
  catalog?: Array<{
    id: string
    name: string
    acp?: boolean
    description?: string
  }>
  scan?: {
    entries?: Record<string, { found?: boolean; acpAvailable?: boolean }>
  }
  config?: Partial<AcpAgentsUserConfig> | null
}

/**
 * Resolves enabled & available external ACP agents from an `ACP_CATALOG_LIST` payload,
 * applying `config.overrides` and merging enabled `config.customAgents`.
 */
export function resolveAvailableExternalAcpAgents(payload: unknown): {
  defaultDelegationBackend: string
  externalAgents: ResolvedExternalAcpCatalogItem[]
} {
  const data = (
    payload && typeof payload === 'object' ? payload : null
  ) as AcpCatalogListPayloadLike | null
  const config = data?.config ?? undefined
  const overrides = config?.overrides ?? {}
  const seen = new Set<string>()
  const externalAgents: ResolvedExternalAcpCatalogItem[] = []

  for (const entry of data?.catalog ?? []) {
    const scanEntry = data?.scan?.entries?.[entry.id]
    const override = overrides[entry.id]
    const isAvailable = Boolean(entry.acp && scanEntry?.found && scanEntry.acpAvailable !== false)
    if (!isAvailable || override?.enabled === false) continue
    seen.add(entry.id)
    externalAgents.push({
      id: entry.id,
      name: entry.name,
      ...(override?.permissionMode ? { permissionMode: override.permissionMode } : {}),
      ...(entry.description ? { description: entry.description } : {})
    })
  }

  for (const custom of config?.customAgents ?? []) {
    if (!custom?.enabled || !custom.id || seen.has(custom.id)) continue
    seen.add(custom.id)
    externalAgents.push({
      id: custom.id,
      name: custom.name || custom.id,
      ...(custom.permissionMode ? { permissionMode: custom.permissionMode } : {})
    })
  }

  return {
    defaultDelegationBackend: config?.defaultDelegationBackend || 'subagent',
    externalAgents
  }
}
