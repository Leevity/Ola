/**
 * Shared contracts for Ola-AI Local LLM (System Butler).
 *
 * Boundary rule: This module MUST remain pure TypeScript with zero imports from
 * `electron`, `react`, `zustand`, `src/main/**`, `src/renderer/**`, or `src/preload/**`.
 */

export const LOCAL_LLM_MANIFEST_SCHEMA_VERSION = 1 as const
export const LOCAL_LLM_TOOL_CONTRACT_VERSION = 'v5' as const
export const LOCAL_LLM_SUPPORTED_TOOL_CONTRACTS = ['v5', 'v4', 'v3'] as const
export const LOCAL_LLM_IDLE_UNLOAD_MS = 5 * 60 * 1000
export const LOCAL_LLM_DEFAULT_IDLE_UNLOAD_MS = 30 * 60 * 1000
export const SYSTEM_BUTLER_SESSION_KIND = 'system_butler' as const

export interface ButlerCloudModelOption {
  providerId: string
  providerName: string
  modelId: string
  modelName: string
  protocol: string
  hasSecret: boolean
  enabled: boolean
}

export interface ButlerCloudModelRef {
  providerId: string
  modelId: string
}

export interface ButlerSelectedModelRef {
  kind: 'local' | 'cloud'
  providerId?: string
  modelId: string
  label?: string
}

export interface LocalLlmRuntimeConfig {
  autoStartOnLaunch: boolean
  strictLocalOnly: boolean
  idleUnloadMs: number
  ctxSize: number
  threads: number
  gpuLayers: number
  temperature: number
  topP: number
  maxTokens: number
  disabledSkillIds?: string[]
  enabledCloudModels?: ButlerCloudModelRef[]
  activeButlerModel?: ButlerSelectedModelRef | null
}

export const DEFAULT_LOCAL_LLM_RUNTIME_CONFIG: Readonly<LocalLlmRuntimeConfig> = Object.freeze({
  autoStartOnLaunch: true,
  strictLocalOnly: true,
  idleUnloadMs: LOCAL_LLM_DEFAULT_IDLE_UNLOAD_MS,
  ctxSize: 4096,
  threads: 0,
  gpuLayers: -1,
  temperature: 0.3,
  topP: 0.9,
  maxTokens: 512,
  disabledSkillIds: [],
  enabledCloudModels: [],
  activeButlerModel: null
})

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  integer = false
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const clamped = Math.min(max, Math.max(min, value))
  return integer ? Math.trunc(clamped) : clamped
}

function normalizeCloudModelRefs(raw: unknown): ButlerCloudModelRef[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const result: ButlerCloudModelRef[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as { providerId?: unknown; modelId?: unknown }
    const providerId = typeof rec.providerId === 'string' ? rec.providerId.trim() : ''
    const modelId = typeof rec.modelId === 'string' ? rec.modelId.trim() : ''
    if (!providerId || !modelId) continue
    const key = `${providerId}::${modelId}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ providerId, modelId })
  }
  return result
}

function normalizeActiveButlerModel(raw: unknown): ButlerSelectedModelRef | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as {
    kind?: unknown
    providerId?: unknown
    modelId?: unknown
    label?: unknown
  }
  if (rec.kind !== 'local' && rec.kind !== 'cloud') return null
  const modelId = typeof rec.modelId === 'string' ? rec.modelId.trim() : ''
  if (!modelId) return null
  const providerId =
    typeof rec.providerId === 'string' && rec.providerId.trim() ? rec.providerId.trim() : undefined
  if (rec.kind === 'cloud' && !providerId) return null
  const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined
  return {
    kind: rec.kind,
    ...(providerId ? { providerId } : {}),
    modelId,
    ...(label ? { label } : {})
  }
}

export function normalizeLocalLlmRuntimeConfig(
  raw?: Partial<LocalLlmRuntimeConfig> | null
): LocalLlmRuntimeConfig {
  const input = raw && typeof raw === 'object' ? raw : {}
  return {
    autoStartOnLaunch:
      typeof input.autoStartOnLaunch === 'boolean'
        ? input.autoStartOnLaunch
        : DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.autoStartOnLaunch,
    strictLocalOnly:
      typeof input.strictLocalOnly === 'boolean'
        ? input.strictLocalOnly
        : DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.strictLocalOnly,
    idleUnloadMs: clampNumber(
      input.idleUnloadMs,
      DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.idleUnloadMs,
      0,
      24 * 60 * 60 * 1000,
      true
    ),
    ctxSize: clampNumber(
      input.ctxSize,
      DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.ctxSize,
      1024,
      32768,
      true
    ),
    threads: clampNumber(input.threads, DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.threads, 0, 128, true),
    gpuLayers: clampNumber(
      input.gpuLayers,
      DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.gpuLayers,
      -1,
      999,
      true
    ),
    temperature: clampNumber(
      input.temperature,
      DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.temperature,
      0,
      1.5,
      false
    ),
    topP: clampNumber(input.topP, DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.topP, 0.1, 1.0, false),
    maxTokens: clampNumber(
      input.maxTokens,
      DEFAULT_LOCAL_LLM_RUNTIME_CONFIG.maxTokens,
      64,
      4096,
      true
    ),
    disabledSkillIds: Array.isArray(input.disabledSkillIds)
      ? input.disabledSkillIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim())
          .filter((id, idx, arr) => arr.indexOf(id) === idx)
      : [],
    enabledCloudModels: normalizeCloudModelRefs(input.enabledCloudModels),
    activeButlerModel: normalizeActiveButlerModel(input.activeButlerModel)
  }
}

export type LocalModelTier = 'lite' | 'standard' | 'pro' | 'custom'
export type LocalModelPlatform = 'desktop' | 'ios' | 'android'
export type LocalModelProfile = 'ola-router' | 'general-instruct'
export type LocalModelCategory = 'ola-native' | 'general-edge'

export function resolveLocalModelProfile(model: {
  id: string
  modelProfile?: LocalModelProfile
  source?: LocalModelSource
}): LocalModelProfile {
  if (model.modelProfile === 'ola-router' || model.modelProfile === 'general-instruct') {
    return model.modelProfile
  }
  if (model.source === 'imported') return 'general-instruct'
  return model.id.startsWith('ola-butler-') ? 'ola-router' : 'general-instruct'
}

export function resolveLocalModelCategory(model: {
  id: string
  category?: LocalModelCategory
  modelProfile?: LocalModelProfile
  source?: LocalModelSource
}): LocalModelCategory {
  if (model.category === 'ola-native' || model.category === 'general-edge') {
    return model.category
  }
  return resolveLocalModelProfile(model) === 'ola-router' ? 'ola-native' : 'general-edge'
}

export function shouldUseRouterTemplate(model: {
  id: string
  modelProfile?: LocalModelProfile
  useRouterTemplate?: boolean
  source?: LocalModelSource
}): boolean {
  if (typeof model.useRouterTemplate === 'boolean') return model.useRouterTemplate
  return resolveLocalModelProfile(model) === 'ola-router'
}

export interface LocalModelRecommendations {
  ios?: boolean
  android?: boolean
  desktopLowMem?: boolean
  desktop?: boolean
  desktopPro?: boolean
}

export interface LocalModelManifestEntry {
  id: string
  displayName: string
  tier: LocalModelTier
  quant: string
  toolContractVersion?: string
  modelProfile?: LocalModelProfile
  category?: LocalModelCategory
  useRouterTemplate?: boolean
  description?: string
  capabilities?: string[]
  sizeBytes: number
  sha256: string
  minRamGB: number
  minVramGB: number
  supportedPlatforms: LocalModelPlatform[]
  urls: string[]
  contextLength: number
  recommended?: LocalModelRecommendations
}

export interface LocalModelManifest {
  schemaVersion: number
  toolContractVersion: string
  models: LocalModelManifestEntry[]
}

export type LocalModelSource = 'catalog' | 'imported'

export interface InstalledLocalModel {
  id: string
  displayName: string
  tier: LocalModelTier
  quant: string
  toolContractVersion?: string
  modelProfile?: LocalModelProfile
  category?: LocalModelCategory
  useRouterTemplate?: boolean
  description?: string
  capabilities?: string[]
  sizeBytes: number
  filePath: string
  sha256?: string
  source: LocalModelSource
  contextLength: number
  installedAt: number
}

export interface LocalModelListItem extends LocalModelManifestEntry {
  installed: boolean
  active: boolean
  source: LocalModelSource
  localPath?: string
  installedSizeBytes?: number
  installedAt?: number
  installedSha256?: string
  installedToolContractVersion?: string
  updateAvailable?: boolean
  compatible?: boolean
}

export interface HardwareProbeResult {
  platform: string
  arch: string
  cpuModel: string
  cpuCores: number
  totalRamGB: number
  freeRamGB: number
  availableDiskGB: number
  gpuName?: string
  vramGB: number
  recommendedTier: Exclude<LocalModelTier, 'custom'>
  recommendedModelId: string
  reason: string
}

export type LocalModelDownloadPhase =
  | 'idle'
  | 'queued'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface LocalModelDownloadProgress {
  modelId: string
  phase: LocalModelDownloadPhase
  bytesDownloaded: number
  totalBytes: number
  percent: number
  speedBytesPerSec: number
  sourceUrl?: string
  sourceIndex?: number
  totalSources?: number
  resumed?: boolean
  error?: string
  updatedAt: number
}

export type LocalEngineState = 'stopped' | 'starting' | 'running' | 'unloading' | 'error'

export interface LocalLlmEndpointInfo {
  baseUrl: string
  token: string
  modelId: string
  contextLength: number
}

export interface RemoteLocalLlmEndpointPublicInfo {
  baseUrl: string
  modelId: string
  displayName: string
  contextLength: number
  boundAt: number
}

export interface LocalLlmHubBindManifest {
  schemaVersion?: number
  id: string
  displayName?: string
  mode: 'local' | 'remote'
  filePath?: string
  endpoint?: string
  apiKey?: string
  hasApiKey?: boolean
  sha256?: string
  contextLength?: number
  skipChatParsing?: boolean
}

export interface LocalLlmStatusSnapshot {
  engineState: LocalEngineState
  binaryAvailable: boolean
  binaryPath: string | null
  activeModelId: string | null
  activeModelDisplayName: string | null
  activeModelTier: LocalModelTier | null
  activeModelProfile?: LocalModelProfile | null
  endpoint: string | null
  endpointSource?: 'local' | 'remote' | null
  remoteEndpoint?: RemoteLocalLlmEndpointPublicInfo | null
  pid: number | null
  contextLength: number
  idleUnloadMs: number
  lastActivityAt: number | null
  lastHealthCheckAt: number | null
  restartCount: number
  memoryRssBytes: number | null
  tokensPerSec: number | null
  ttftMs: number | null
  error: string | null
  download: LocalModelDownloadProgress | null
}

export type LocalRoutingOutcome = 'acted' | 'escalated' | 'ask_user' | 'unavailable'

export interface LocalRoutingDecision {
  outcome: LocalRoutingOutcome
  engine: 'local' | 'cloud'
  reason: string
  toolName?: string
  toolArgs?: Record<string, unknown>
  confidence?: number
  rawOutput?: string
  latencyMs?: number
}

export interface ManifestValidationResult {
  ok: boolean
  manifest?: LocalModelManifest
  errors: string[]
}

export type DebugInferMode = 'auto' | 'skill' | 'chat'

export interface DebugInferInput {
  prompt: string
  mode?: DebugInferMode
  dryRun?: boolean
  overrides?: {
    temperature?: number
    topP?: number
    maxTokens?: number
    systemPrompt?: string
  }
}

export interface DebugMatchedSkill {
  id: string
  title: string
  score: number
}

export interface DebugInferResult {
  ok: boolean
  dryRun: boolean
  mode: DebugInferMode
  matchedSkills: DebugMatchedSkill[]
  assembledSystemPrompt: string
  rawModelOutput: string
  parsedToolCall: { name: string; args: Record<string, unknown> } | null
  ttftMs: number
  totalMs: number
  tokensPerSec: number | null
  engineModelId: string | null
  modelProfile: LocalModelProfile | null
  error?: string
}

export type SystemButlerPlaybookId = 'onboarding-check' | 'mcp-diagnostics' | 'daily-briefing'

const VALID_TIERS = new Set<LocalModelTier>(['lite', 'standard', 'pro', 'custom'])
const VALID_PLATFORMS = new Set<LocalModelPlatform>(['desktop', 'ios', 'android'])
const MODEL_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/
const SHA256_PATTERN = /^[a-fA-F0-9]{64}$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validates an untrusted `models-manifest.json` payload against the v1 schema.
 * Placeholder `<verified-sha256>` strings are rejected in strict mode so runtime
 * downloads never skip integrity verification accidentally.
 */
export function validateLocalModelManifest(
  raw: unknown,
  options: { allowPlaceholderSha?: boolean } = {}
): ManifestValidationResult {
  const errors: string[] = []
  if (!isRecord(raw)) {
    return { ok: false, errors: ['Manifest must be a JSON object.'] }
  }

  const schemaVersion = raw.schemaVersion
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    errors.push('schemaVersion must be a positive integer.')
  }

  const toolContractVersion = raw.toolContractVersion
  if (typeof toolContractVersion !== 'string' || !toolContractVersion.trim()) {
    errors.push('toolContractVersion must be a non-empty string.')
  }

  if (!Array.isArray(raw.models) || raw.models.length === 0) {
    errors.push('models must be a non-empty array.')
    return { ok: false, errors }
  }

  const seenIds = new Set<string>()
  const models: LocalModelManifestEntry[] = []

  for (let i = 0; i < raw.models.length; i += 1) {
    const entry = raw.models[i]
    const prefix = `models[${i}]`
    if (!isRecord(entry)) {
      errors.push(`${prefix} must be an object.`)
      continue
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!MODEL_ID_PATTERN.test(id)) {
      errors.push(`${prefix}.id is invalid: "${id}".`)
    } else if (seenIds.has(id)) {
      errors.push(`${prefix}.id duplicates "${id}".`)
    } else {
      seenIds.add(id)
    }

    const displayName = typeof entry.displayName === 'string' ? entry.displayName.trim() : ''
    if (!displayName) errors.push(`${prefix}.displayName must be non-empty.`)

    const tier = entry.tier as LocalModelTier
    if (!VALID_TIERS.has(tier)) {
      errors.push(`${prefix}.tier must be one of lite, standard, pro, custom.`)
    }

    const quant = typeof entry.quant === 'string' ? entry.quant.trim() : ''
    if (!quant) errors.push(`${prefix}.quant must be non-empty.`)

    const sizeBytes = entry.sizeBytes
    if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) {
      errors.push(`${prefix}.sizeBytes must be a positive number.`)
    }

    const sha256 = typeof entry.sha256 === 'string' ? entry.sha256.trim() : ''
    const isPlaceholder = sha256.startsWith('<') && sha256.endsWith('>')
    const isGeneralEdgeDeferredSha =
      entry.category === 'general-edge' && sha256 === '<verified-sha256-on-download>'
    if (
      !SHA256_PATTERN.test(sha256) &&
      !isGeneralEdgeDeferredSha &&
      !(options.allowPlaceholderSha && isPlaceholder)
    ) {
      errors.push(`${prefix}.sha256 must be a 64-character hex string.`)
    }

    const minRamGB = entry.minRamGB
    if (typeof minRamGB !== 'number' || !Number.isFinite(minRamGB) || minRamGB < 0) {
      errors.push(`${prefix}.minRamGB must be a non-negative number.`)
    }

    const minVramGB = entry.minVramGB
    if (typeof minVramGB !== 'number' || !Number.isFinite(minVramGB) || minVramGB < 0) {
      errors.push(`${prefix}.minVramGB must be a non-negative number.`)
    }

    const supportedPlatforms = Array.isArray(entry.supportedPlatforms)
      ? entry.supportedPlatforms.filter(
          (p): p is LocalModelPlatform =>
            typeof p === 'string' && VALID_PLATFORMS.has(p as LocalModelPlatform)
        )
      : []
    if (supportedPlatforms.length === 0) {
      errors.push(`${prefix}.supportedPlatforms must include at least one valid platform.`)
    }

    const urls = Array.isArray(entry.urls)
      ? entry.urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : []
    if (urls.length === 0) {
      errors.push(`${prefix}.urls must contain at least one URL.`)
    }

    const contextLength = entry.contextLength
    if (
      typeof contextLength !== 'number' ||
      !Number.isInteger(contextLength) ||
      contextLength < 512
    ) {
      errors.push(`${prefix}.contextLength must be an integer >= 512.`)
    }

    const entryContractVersion =
      typeof entry.toolContractVersion === 'string' && entry.toolContractVersion.trim()
        ? entry.toolContractVersion.trim()
        : typeof toolContractVersion === 'string' && toolContractVersion.trim()
          ? toolContractVersion.trim()
          : undefined

    const modelProfile =
      entry.modelProfile === 'ola-router' || entry.modelProfile === 'general-instruct'
        ? entry.modelProfile
        : undefined
    const category =
      entry.category === 'ola-native' || entry.category === 'general-edge'
        ? entry.category
        : undefined
    const useRouterTemplate =
      typeof entry.useRouterTemplate === 'boolean' ? entry.useRouterTemplate : undefined
    const description =
      typeof entry.description === 'string' && entry.description.trim()
        ? entry.description.trim()
        : undefined
    const capabilities = Array.isArray(entry.capabilities)
      ? entry.capabilities.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : undefined

    if (errors.length === 0 || !isRecord(entry.recommended)) {
      models.push({
        id,
        displayName,
        tier,
        quant,
        ...(entryContractVersion ? { toolContractVersion: entryContractVersion } : {}),
        ...(modelProfile ? { modelProfile } : {}),
        ...(category ? { category } : {}),
        ...(useRouterTemplate !== undefined ? { useRouterTemplate } : {}),
        ...(description ? { description } : {}),
        ...(capabilities && capabilities.length > 0 ? { capabilities } : {}),
        sizeBytes: sizeBytes as number,
        sha256,
        minRamGB: minRamGB as number,
        minVramGB: minVramGB as number,
        supportedPlatforms,
        urls,
        contextLength: contextLength as number,
        ...(isRecord(entry.recommended)
          ? { recommended: entry.recommended as LocalModelRecommendations }
          : {})
      })
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    manifest: {
      schemaVersion: schemaVersion as number,
      toolContractVersion: toolContractVersion as string,
      models
    },
    errors: []
  }
}

/**
 * Checks whether a model's toolContractVersion is compatible with this client.
 * Models without an explicit contract version (e.g. legacy imported GGUFs) are treated as compatible.
 */
export function isToolContractCompatible(
  contractVersion: string | undefined,
  supported: readonly string[] = LOCAL_LLM_SUPPORTED_TOOL_CONTRACTS
): boolean {
  const normalized = contractVersion?.trim().toLowerCase()
  if (!normalized) return true
  return supported.some((candidate) => candidate.trim().toLowerCase() === normalized)
}

/**
 * Returns true when an installed model has a verified remote SHA-256 that differs
 * from the locally installed file's SHA-256.
 */
export function hasRemoteModelUpdate(
  installedSha256: string | undefined,
  remoteSha256: string | undefined
): boolean {
  const remote = remoteSha256?.trim() ?? ''
  if (!SHA256_PATTERN.test(remote)) return false
  const local = installedSha256?.trim() ?? ''
  if (!SHA256_PATTERN.test(local)) return true
  return local.toLowerCase() !== remote.toLowerCase()
}

/**
 * Recommends a hardware tier and model id based on system RAM, VRAM, and free disk space.
 * Low-memory devices never default to `standard` or `pro`.
 */
export function recommendLocalModelTier(input: {
  totalRamGB: number
  vramGB: number
  availableDiskGB: number
  models?: readonly LocalModelManifestEntry[]
}): {
  tier: Exclude<LocalModelTier, 'custom'>
  modelId: string
  reason: string
} {
  const { totalRamGB, vramGB, availableDiskGB, models = [] } = input
  const desktopModels = models.filter((m) => m.supportedPlatforms.includes('desktop'))

  const pickModelId = (tier: Exclude<LocalModelTier, 'custom'>, fallbackId: string): string => {
    const exact = desktopModels.find((m) => m.tier === tier)
    if (exact) return exact.id
    const any = desktopModels.find((m) => m.tier === 'standard') ?? desktopModels[0]
    return any?.id ?? fallbackId
  }

  if (totalRamGB >= 16 && (vramGB >= 4 || totalRamGB >= 24) && availableDiskGB >= 4) {
    const hasPro = desktopModels.some((m) => m.tier === 'pro')
    const tier: Exclude<LocalModelTier, 'custom'> = hasPro ? 'pro' : 'standard'
    return {
      tier,
      modelId: pickModelId(tier, 'ola-butler-0.5b-q8_0'),
      reason:
        hasPro && vramGB >= 4
          ? 'High RAM and dedicated VRAM detected; Pro tier is supported.'
          : 'High RAM detected; Standard Q8_0 tier provides reliable local tool routing.'
    }
  }

  if (totalRamGB >= 8 && availableDiskGB >= 2) {
    return {
      tier: 'standard',
      modelId: pickModelId('standard', 'ola-butler-0.5b-q8_0'),
      reason: 'Balanced RAM and disk space detected; Standard Q8_0 tier recommended.'
    }
  }

  return {
    tier: 'lite',
    modelId: pickModelId('lite', 'ola-butler-0.5b-q4_k_m'),
    reason: 'Limited memory or disk space detected; Lite Q4_K_M tier recommended.'
  }
}

/** Redacts common secrets before sending a daily briefing draft to cloud polish or preview. */
export function redactBriefingSecrets(text: string): string {
  return text
    .replace(/\b(sk-[a-zA-Z0-9_-]{12,})\b/g, '[REDACTED_API_KEY]')
    .replace(/\b(ghp_[a-zA-Z0-9]{20,})\b/g, '[REDACTED_TOKEN]')
    .replace(/(Bearer\s+)[a-zA-Z0-9._-]{16,}/gi, '$1[REDACTED_TOKEN]')
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]'
    )
    .replace(
      /((?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*)([^\s'"]+)/gi,
      '$1[REDACTED]'
    )
}

/** Redacts `--api-key`, Bearer tokens, API keys, and credentials from llama-server log lines. */
export function redactLlamaLogLine(line: string): string {
  return redactBriefingSecrets(line)
    .replace(/(--api-key(?:\s+|=))([^\s'"]+)/gi, '$1[REDACTED]')
    .replace(/(authorization\s*[:=]\s*bearer\s+)([^\s'"]+)/gi, '$1[REDACTED_TOKEN]')
    .replace(/(Bearer\s+)([^\s'".,;]{6,})/gi, '$1[REDACTED_TOKEN]')
}

/** Validates whether a download progress transition is well-formed. */
export function computeDownloadPercent(bytesDownloaded: number, totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0
  if (!Number.isFinite(bytesDownloaded) || bytesDownloaded <= 0) return 0
  return Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100))
}
