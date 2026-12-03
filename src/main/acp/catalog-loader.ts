import { parse } from 'jsonc-parser'
import catalogSource from './catalog.jsonc?raw'
import type { AgentCatalogEntry } from '../../shared/agent-catalog/contracts'

const DIALECT_IDS = new Set(['claude', 'codex', 'gemini', 'devin', 'default'])
const PROVIDER_PROTOCOLS = new Set(['anthropic', 'openai', 'google', 'custom'])
const PERMISSION_MODE_KEYS = new Set(['standard', 'approve-edits', 'read-only', 'full-access'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStringArray(value: unknown, allowEmpty = false): value is string[] {
  return (
    Array.isArray(value) &&
    (allowEmpty || value.length > 0) &&
    value.every((item) => typeof item === 'string' && item.trim().length > 0)
  )
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === 'string' && value.length > 0)
}

function validateEntry(value: unknown, index: number): AgentCatalogEntry {
  const fail = (field: string): never => {
    throw new Error(`ACP agent catalog entry ${index} has an invalid ${field}`)
  }
  if (!isRecord(value)) return fail('object')
  if (value.schemaVersion !== 1) return fail('schemaVersion')
  if (typeof value.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(value.id)) return fail('id')
  if (typeof value.name !== 'string' || !value.name.trim()) return fail('name')
  if (typeof value.verified !== 'boolean') return fail('verified')

  const detect = value.detect
  if (!isRecord(detect)) return fail('detect')
  if (!isStringArray(detect.executables)) return fail('detect.executables')
  if (!isStringArray(detect.versionArgs, true)) return fail('detect.versionArgs')
  if (typeof detect.versionRegex !== 'string' || !detect.versionRegex) {
    return fail('detect.versionRegex')
  }
  try {
    new RegExp(detect.versionRegex)
  } catch {
    return fail('detect.versionRegex')
  }
  if (!isOptionalString(detect.fingerprint)) return fail('detect.fingerprint')

  const capabilities = value.capabilities
  if (!isRecord(capabilities)) return fail('capabilities')
  for (const field of [
    'supportsAcp',
    'supportsResume',
    'supportsModelSelect',
    'supportsEffort',
    'supportsAdditionalDirs',
    'supportsMcpConfig'
  ]) {
    if (typeof capabilities[field] !== 'boolean') return fail(`capabilities.${field}`)
  }
  const validatedCapabilities = capabilities as unknown as AgentCatalogEntry['capabilities']
  if (!isOptionalString(capabilities.mcpConfigFlag)) return fail('capabilities.mcpConfigFlag')
  if (capabilities.mcpConfigFlag && !capabilities.supportsMcpConfig) {
    return fail('capabilities.mcpConfigFlag without supportsMcpConfig')
  }

  let acp: AgentCatalogEntry['acp']
  if (value.acp !== undefined) {
    if (!isRecord(value.acp)) return fail('acp')
    if (value.acp.mode !== 'native' && value.acp.mode !== 'npx-adapter') return fail('acp.mode')
    if (!isStringArray(value.acp.args, true)) return fail('acp.args')
    if (typeof value.acp.dialectId !== 'string' || !DIALECT_IDS.has(value.acp.dialectId)) {
      return fail('acp.dialectId')
    }
    if (!capabilities.supportsAcp) return fail('acp without supportsAcp')
    let permissionModes: NonNullable<AgentCatalogEntry['acp']>['permissionModes']
    if (value.acp.permissionModes !== undefined) {
      if (!isRecord(value.acp.permissionModes)) return fail('acp.permissionModes')
      const validatedModes: NonNullable<NonNullable<AgentCatalogEntry['acp']>['permissionModes']> =
        {}
      for (const [modeKey, modeValue] of Object.entries(value.acp.permissionModes)) {
        if (
          !PERMISSION_MODE_KEYS.has(modeKey) ||
          typeof modeValue !== 'string' ||
          !modeValue.trim()
        ) {
          return fail(`acp.permissionModes.${modeKey}`)
        }
        validatedModes[modeKey as keyof typeof validatedModes] = modeValue
      }
      permissionModes = validatedModes
    }
    acp = {
      mode: value.acp.mode,
      args: value.acp.args,
      dialectId: value.acp.dialectId,
      ...(permissionModes ? { permissionModes } : {})
    }
  }
  if (capabilities.supportsAcp && !acp) return fail('missing acp configuration')

  let providerMapping: AgentCatalogEntry['providerMapping']
  if (value.providerMapping !== undefined) {
    if (!isRecord(value.providerMapping)) return fail('providerMapping')
    if (
      typeof value.providerMapping.protocol !== 'string' ||
      !PROVIDER_PROTOCOLS.has(value.providerMapping.protocol)
    ) {
      return fail('providerMapping.protocol')
    }
    if (!isStringArray(value.providerMapping.apiKeyEnv)) return fail('providerMapping.apiKeyEnv')
    if (!isOptionalString(value.providerMapping.baseUrlEnv))
      return fail('providerMapping.baseUrlEnv')
    if (!isOptionalString(value.providerMapping.modelEnv)) return fail('providerMapping.modelEnv')
    providerMapping = {
      protocol: value.providerMapping.protocol as NonNullable<
        AgentCatalogEntry['providerMapping']
      >['protocol'],
      apiKeyEnv: value.providerMapping.apiKeyEnv,
      ...(value.providerMapping.baseUrlEnv ? { baseUrlEnv: value.providerMapping.baseUrlEnv } : {}),
      ...(value.providerMapping.modelEnv ? { modelEnv: value.providerMapping.modelEnv } : {})
    }
  }

  return {
    schemaVersion: 1,
    id: value.id,
    name: value.name,
    verified: value.verified,
    detect: {
      executables: detect.executables,
      versionArgs: detect.versionArgs,
      versionRegex: detect.versionRegex,
      ...(detect.fingerprint ? { fingerprint: detect.fingerprint } : {})
    },
    capabilities: {
      supportsAcp: validatedCapabilities.supportsAcp,
      supportsResume: validatedCapabilities.supportsResume,
      supportsModelSelect: validatedCapabilities.supportsModelSelect,
      supportsEffort: validatedCapabilities.supportsEffort,
      supportsAdditionalDirs: validatedCapabilities.supportsAdditionalDirs,
      supportsMcpConfig: validatedCapabilities.supportsMcpConfig,
      ...(validatedCapabilities.mcpConfigFlag
        ? { mcpConfigFlag: validatedCapabilities.mcpConfigFlag }
        : {})
    },
    ...(acp ? { acp } : {}),
    ...(providerMapping ? { providerMapping } : {})
  }
}

export function validateAgentCatalog(value: unknown): AgentCatalogEntry[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('ACP agent catalog must be a non-empty array')
  }
  const entries = value.map(validateEntry)
  const ids = new Set<string>()
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error(`ACP agent catalog contains duplicate id: ${entry.id}`)
    ids.add(entry.id)
  }
  return entries
}

export function loadAgentCatalog(): AgentCatalogEntry[] {
  const parseErrors: Array<{ error: number; offset: number; length: number }> = []
  const parsed: unknown = parse(catalogSource, parseErrors)
  if (parseErrors.length) throw new Error('ACP agent catalog contains invalid JSONC syntax')
  return validateAgentCatalog(parsed)
}
