import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  DEFAULT_ACP_AGENTS_CONFIG,
  normalizeAcpAgentsConfig,
  type AcpAgentsUserConfig,
  type AcpPermissionMode
} from '../../shared/acp/config'
import type { AgentCatalogEntry } from '../../shared/agent-catalog/contracts'
import { olaDataRoot } from '../lib/ola-data-root'
import { readAgentScanCache } from './agent-scanner'
import { loadAgentCatalog } from './catalog-loader'

const CONFIG_FILENAME = 'acp-agents.json'

export interface ResolvedExternalAcpAgent {
  id: string
  name: string
  command: string
  args: string[]
  env?: Record<string, string>
  permissionMode: AcpPermissionMode
  mcpServerIds: string[]
  mcpConfigFlag?: string
  supportsMcpConfig: boolean
  enabled: boolean
  isCustom: boolean
}

export function acpAgentsConfigPath(): string {
  return join(olaDataRoot(), CONFIG_FILENAME)
}

export async function readAcpAgentsConfig(): Promise<AcpAgentsUserConfig> {
  try {
    const raw = await readFile(acpAgentsConfigPath(), 'utf8')
    return normalizeAcpAgentsConfig(JSON.parse(raw))
  } catch {
    return {
      ...DEFAULT_ACP_AGENTS_CONFIG,
      overrides: {},
      customAgents: []
    }
  }
}

export async function saveAcpAgentsConfig(
  input: Partial<AcpAgentsUserConfig>
): Promise<AcpAgentsUserConfig> {
  const current = await readAcpAgentsConfig()
  const merged = normalizeAcpAgentsConfig({
    ...current,
    ...input,
    overrides: input.overrides ?? current.overrides,
    customAgents: input.customAgents ?? current.customAgents
  })
  const filePath = acpAgentsConfigPath()
  await mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tempPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  await rename(tempPath, filePath)
  return merged
}

function buildBuiltinCommand(
  entry: AgentCatalogEntry,
  detectedExecutable?: string,
  overrideExecutable?: string,
  extraArgs?: string[]
): { command: string; args: string[] } | null {
  const acp = entry.acp
  if (!acp) return null
  if (acp.mode === 'npx-adapter') {
    const command = overrideExecutable || 'npx'
    return {
      command,
      args: [...acp.args, ...(extraArgs ?? [])]
    }
  }
  const command = overrideExecutable || detectedExecutable || entry.detect.executables[0]
  if (!command) return null
  return {
    command,
    args: [...acp.args, ...(extraArgs ?? [])]
  }
}

export async function resolveExternalAcpAgent(
  agentId: string
): Promise<ResolvedExternalAcpAgent | null> {
  const config = await readAcpAgentsConfig()
  const custom = config.customAgents.find((item) => item.id === agentId)
  if (custom) {
    return {
      id: custom.id,
      name: custom.name,
      command: custom.command,
      args: [...custom.args],
      ...(custom.env ? { env: custom.env } : {}),
      permissionMode: custom.permissionMode ?? 'standard',
      mcpServerIds: custom.mcpServerIds ?? [],
      supportsMcpConfig: false,
      enabled: custom.enabled,
      isCustom: true
    }
  }

  const catalog = loadAgentCatalog()
  const entry = catalog.find((item) => item.id === agentId)
  if (!entry || !entry.capabilities.supportsAcp || !entry.acp) return null

  const scan = await readAgentScanCache().catch(() => null)
  const scanEntry = scan?.entries[agentId]
  const override = config.overrides[agentId]
  const commandSpec = buildBuiltinCommand(
    entry,
    scanEntry?.executablePath,
    override?.executablePath,
    override?.extraArgs
  )
  if (!commandSpec) return null

  const permissionMode = override?.permissionMode ?? 'standard'
  const permissionFlag = entry.acp.permissionModes?.[permissionMode]
  const args = [...commandSpec.args, ...(permissionFlag ? [permissionFlag] : [])]

  return {
    id: entry.id,
    name: entry.name,
    command: commandSpec.command,
    args,
    ...(override?.env ? { env: override.env } : {}),
    permissionMode,
    mcpServerIds: override?.mcpServerIds ?? [],
    ...(entry.capabilities.mcpConfigFlag
      ? { mcpConfigFlag: entry.capabilities.mcpConfigFlag }
      : {}),
    supportsMcpConfig: entry.capabilities.supportsMcpConfig,
    enabled:
      override?.enabled ?? (scanEntry ? Boolean(scanEntry.found && scanEntry.acpAvailable) : true),
    isCustom: false
  }
}
