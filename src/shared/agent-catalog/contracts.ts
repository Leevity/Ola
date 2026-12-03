export interface AgentCatalogEntry {
  schemaVersion: 1
  id: string
  name: string
  verified: boolean
  detect: {
    executables: string[]
    versionArgs: string[]
    versionRegex: string
    fingerprint?: string
  }
  capabilities: {
    supportsAcp: boolean
    supportsResume: boolean
    supportsModelSelect: boolean
    supportsEffort: boolean
    supportsAdditionalDirs: boolean
    supportsMcpConfig: boolean
    mcpConfigFlag?: string
  }
  acp?: {
    mode: 'native' | 'npx-adapter'
    args: string[]
    dialectId: string
    permissionModes?: Partial<
      Record<'standard' | 'approve-edits' | 'read-only' | 'full-access', string>
    >
  }
  providerMapping?: {
    protocol: 'anthropic' | 'openai' | 'google' | 'custom'
    apiKeyEnv: string[]
    baseUrlEnv?: string
    modelEnv?: string
  }
}

export interface AgentScanEntry {
  found: boolean
  acpAvailable?: boolean
  reason?: string
  executablePath?: string
  version?: string
  mtimeMs?: number
  fingerprint?: string
}

export interface AgentScanResult {
  scannedAt: number
  entries: Record<string, AgentScanEntry>
}
