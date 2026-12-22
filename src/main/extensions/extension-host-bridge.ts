import { hasCapability } from '../../shared/extension-capabilities'
import type { ExtensionCapabilityKind } from '../../shared/extension-types'
import { stageHubCredential } from '../local-llm/hub-credential-vault'
import type { ExtensionFilesBridge } from './extension-files-bridge'

export class CapabilityDeniedError extends Error {
  readonly capability: ExtensionCapabilityKind
  readonly code = 'CAPABILITY_DENIED'

  constructor(capability: ExtensionCapabilityKind, action?: string) {
    super(
      action
        ? `Capability "${capability}" is required for ${action}`
        : `Capability "${capability}" is not granted`
    )
    this.name = 'CapabilityDeniedError'
    this.capability = capability
  }
}

export type JobExecutorKind = 'builtin-browser' | 'freefall'

export interface SanitizedCredentialItem {
  id: string
  label: string
  domain: string
  usernameHint?: string
}

export interface FillPasswordParams {
  credentialId: string
  targetDomain: string
  selector?: string
  tabId?: string
}

export interface FillPasswordResult {
  ok: boolean
  reason?: 'domain_mismatch' | 'credential_not_found' | 'tab_unavailable' | 'fill_failed'
}

export interface ExecutorOpenUrlParams {
  executor: JobExecutorKind
  url: string
  sessionPartition?: string
}

export interface ExecutorProbeAnchorsParams {
  executor: JobExecutorKind
  url: string
  selectors?: Record<string, string[]>
  visualHints?: Record<string, string[]>
  loginCheck?: {
    loggedInSelectors?: string[]
    loginRequiredSelectors?: string[]
  }
}

export interface ExecutorProbeAnchorsResult {
  ok: boolean
  executor: JobExecutorKind
  url: string
  loggedIn: boolean
  loginRequired: boolean
  matchedAnchors: Record<string, string | null>
  missingAnchors: string[]
  interception?: { detected: boolean; kind?: string; detail?: string }
  error?: string
}

export interface ExecutorCaptureSnapshotParams {
  executor: JobExecutorKind
  includeDomSummary?: boolean
  includeScreenshot?: boolean
}

export interface ExecutorCaptureSnapshotResult {
  executor: JobExecutorKind
  url: string
  title?: string
  domSummary?: string
  candidateSelectors?: Record<string, string[]>
  screenshotBase64?: string
}

export interface ExecutorFillFieldsParams {
  executor: JobExecutorKind
  fields: Array<{ selector?: string; label?: string; value: string }>
  resumeFileRelPath?: string
}

export interface ExecutorClickParams {
  executor: JobExecutorKind
  selector?: string
  visualHint?: string
}

export interface ExecutorInterceptionResult {
  detected: boolean
  kind?: 'captcha' | 'sms_otp' | 'qr_login' | 'custom_question' | 'unknown'
  detail?: string
  questionPrompt?: string
}

export interface HostNotifyParams {
  title: string
  body: string
  urgency?: 'normal' | 'critical' | 'low'
}

export interface StageHubEndpointCredentialParams {
  endpoint: string
  apiKey?: string
  modelId?: string
}

export interface ExtensionHostBridge {
  localLlm: {
    /**
     * Hand a Hub llama-server bearer token to Main so it can be consumed internally when the
     * resulting manifest binds a remote endpoint. The token is never returned to the sandbox.
     */
    stageHubEndpointCredential(
      params: StageHubEndpointCredentialParams
    ): Promise<{ ok: boolean; hasApiKey: boolean }>
  }
  credentials: {
    list(filter?: { domain?: string }): Promise<SanitizedCredentialItem[]>
    fillPassword(params: FillPasswordParams): Promise<FillPasswordResult>
  }
  executor: {
    openUrl(
      params: ExecutorOpenUrlParams
    ): Promise<{ ok: boolean; executor: JobExecutorKind; url: string; tabId?: string }>
    probeAnchors(params: ExecutorProbeAnchorsParams): Promise<ExecutorProbeAnchorsResult>
    captureSnapshot(params: ExecutorCaptureSnapshotParams): Promise<ExecutorCaptureSnapshotResult>
    fillFields(params: ExecutorFillFieldsParams): Promise<{
      ok: boolean
      executor: JobExecutorKind
      filledCount: number
      uploadedFilePath?: string
    }>
    click(params: ExecutorClickParams): Promise<{ ok: boolean; executor: JobExecutorKind }>
    detectInterception(params: { executor: JobExecutorKind }): Promise<ExecutorInterceptionResult>
  }
  notify(params: HostNotifyParams): Promise<{ delivered: boolean }>
}

export interface CredentialsProviderDeps {
  listRaw(filter?: { domain?: string }): Promise<Array<Record<string, unknown>>>
  getCredentialById(
    credentialId: string
  ): Promise<{ id: string; domain: string; username?: string } | null>
  getActivePageDomain(tabId?: string): Promise<string | null>
  injectPasswordIntoPage(params: {
    credentialId: string
    targetDomain: string
    selector?: string
    tabId?: string
  }): Promise<boolean>
}

export interface SingleExecutorAdapter {
  openUrl(
    params: Omit<ExecutorOpenUrlParams, 'executor'>
  ): Promise<{ ok: boolean; url: string; tabId?: string }>
  probeAnchors(
    params: Omit<ExecutorProbeAnchorsParams, 'executor'>
  ): Promise<Omit<ExecutorProbeAnchorsResult, 'executor'>>
  captureSnapshot(
    params: Omit<ExecutorCaptureSnapshotParams, 'executor'>
  ): Promise<Omit<ExecutorCaptureSnapshotResult, 'executor'>>
  fillFields(params: {
    fields: Array<{ selector?: string; label?: string; value: string }>
    resolvedUploadPath?: string
  }): Promise<{ ok: boolean; filledCount: number }>
  click(params: Omit<ExecutorClickParams, 'executor'>): Promise<{ ok: boolean }>
  detectInterception(): Promise<ExecutorInterceptionResult>
}

export interface ExtensionHostBridgeDeps {
  grantedCapabilities: readonly ExtensionCapabilityKind[]
  filesBridge?: ExtensionFilesBridge
  credentialsProvider?: CredentialsProviderDeps
  browserExecutor?: SingleExecutorAdapter
  freefallExecutor?: SingleExecutorAdapter
  notifier?: (params: HostNotifyParams) => Promise<{ delivered: boolean }>
}

function normalizeDomain(value: string): string {
  const trimmed = value.trim().toLowerCase()
  if (!trimmed) return ''
  try {
    const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL(`https://${trimmed}`)
    return parsed.hostname.toLowerCase()
  } catch {
    return trimmed.replace(/^https?:\/\//, '').split('/')[0] ?? ''
  }
}

function domainsMatch(a: string, b: string): boolean {
  const normA = normalizeDomain(a)
  const normB = normalizeDomain(b)
  if (!normA || !normB) return false
  return normA === normB || normA.endsWith(`.${normB}`) || normB.endsWith(`.${normA}`)
}

function sanitizeCredentialRecord(raw: Record<string, unknown>): SanitizedCredentialItem {
  const id = typeof raw.id === 'string' ? raw.id : String(raw.id ?? '')
  const domain = typeof raw.domain === 'string' ? raw.domain : ''
  const label =
    typeof raw.label === 'string' && raw.label.trim()
      ? raw.label.trim()
      : typeof raw.notes === 'string' && raw.notes.trim()
        ? raw.notes.trim()
        : domain || id
  const usernameRaw =
    typeof raw.username === 'string'
      ? raw.username
      : typeof raw.usernameHint === 'string'
        ? raw.usernameHint
        : ''
  const usernameHint = usernameRaw
    ? usernameRaw.length > 4
      ? `${usernameRaw.slice(0, 2)}***${usernameRaw.slice(-2)}`
      : `${usernameRaw.slice(0, 1)}***`
    : undefined

  return {
    id,
    label,
    domain,
    ...(usernameHint ? { usernameHint } : {})
  }
}

function assertCapability(
  granted: readonly ExtensionCapabilityKind[],
  required: ExtensionCapabilityKind,
  action: string
): void {
  if (!hasCapability(granted, required)) {
    throw new CapabilityDeniedError(required, action)
  }
}

function createUnavailableExecutor(kind: JobExecutorKind): SingleExecutorAdapter {
  const fail = (op: string): never => {
    throw new Error(`Executor "${kind}" is not attached in this host context (${op})`)
  }
  return {
    openUrl: async () => fail('openUrl'),
    probeAnchors: async () => fail('probeAnchors'),
    captureSnapshot: async () => fail('captureSnapshot'),
    fillFields: async () => fail('fillFields'),
    click: async () => fail('click'),
    detectInterception: async () => fail('detectInterception')
  }
}

/**
 * Creates the capability-gated host bridge (`ctx.host`) for JS extensions.
 * Every method fails closed with `CapabilityDeniedError` if the required capability is absent.
 */
export function createExtensionHostBridge(deps: ExtensionHostBridgeDeps): ExtensionHostBridge {
  const granted = deps.grantedCapabilities
  const browserAdapter = deps.browserExecutor ?? createUnavailableExecutor('builtin-browser')
  const freefallAdapter = deps.freefallExecutor ?? createUnavailableExecutor('freefall')

  function resolveAdapter(executor: JobExecutorKind): SingleExecutorAdapter {
    if (executor === 'builtin-browser') return browserAdapter
    if (executor === 'freefall') return freefallAdapter
    throw new Error(`Unsupported executor: ${String(executor)}`)
  }

  return {
    localLlm: {
      async stageHubEndpointCredential(
        params: StageHubEndpointCredentialParams
      ): Promise<{ ok: boolean; hasApiKey: boolean }> {
        assertCapability(granted, 'network.request', 'ctx.host.localLlm.stageHubEndpointCredential')
        const endpoint = typeof params?.endpoint === 'string' ? params.endpoint.trim() : ''
        if (!endpoint) {
          throw new Error('Hub endpoint is required to stage a credential.')
        }
        const result = stageHubCredential({
          endpoint,
          ...(typeof params.apiKey === 'string' ? { apiKey: params.apiKey } : {}),
          ...(typeof params.modelId === 'string' ? { modelId: params.modelId } : {})
        })
        return { ok: true, hasApiKey: result.hasApiKey }
      }
    },

    credentials: {
      async list(filter?: { domain?: string }): Promise<SanitizedCredentialItem[]> {
        assertCapability(granted, 'secret.read', 'ctx.host.credentials.list')
        if (!deps.credentialsProvider) return []
        const rows = await deps.credentialsProvider.listRaw(filter)
        const domainFilter = filter?.domain ? normalizeDomain(filter.domain) : ''
        return rows
          .map(sanitizeCredentialRecord)
          .filter((item) => !domainFilter || domainsMatch(item.domain, domainFilter))
      },

      async fillPassword(params: FillPasswordParams): Promise<FillPasswordResult> {
        assertCapability(granted, 'secret.read', 'ctx.host.credentials.fillPassword')
        if (!deps.credentialsProvider) {
          return { ok: false, reason: 'credential_not_found' }
        }
        const record = await deps.credentialsProvider.getCredentialById(params.credentialId)
        if (!record) {
          return { ok: false, reason: 'credential_not_found' }
        }
        const activeDomain = await deps.credentialsProvider.getActivePageDomain(params.tabId)
        if (!activeDomain) {
          return { ok: false, reason: 'tab_unavailable' }
        }
        if (
          !domainsMatch(activeDomain, params.targetDomain) ||
          !domainsMatch(record.domain, params.targetDomain) ||
          !domainsMatch(record.domain, activeDomain)
        ) {
          return { ok: false, reason: 'domain_mismatch' }
        }
        const filled = await deps.credentialsProvider.injectPasswordIntoPage(params)
        return filled ? { ok: true } : { ok: false, reason: 'fill_failed' }
      }
    },

    executor: {
      async openUrl(params: ExecutorOpenUrlParams) {
        assertCapability(granted, 'agent.tool', 'ctx.host.executor.openUrl')
        const res = await resolveAdapter(params.executor).openUrl({
          url: params.url,
          sessionPartition: params.sessionPartition
        })
        return { ...res, executor: params.executor }
      },

      async probeAnchors(params: ExecutorProbeAnchorsParams) {
        assertCapability(granted, 'agent.tool', 'ctx.host.executor.probeAnchors')
        const res = await resolveAdapter(params.executor).probeAnchors({
          url: params.url,
          selectors: params.selectors,
          visualHints: params.visualHints,
          loginCheck: params.loginCheck
        })
        return { ...res, executor: params.executor }
      },

      async captureSnapshot(params: ExecutorCaptureSnapshotParams) {
        assertCapability(granted, 'agent.tool', 'ctx.host.executor.captureSnapshot')
        const res = await resolveAdapter(params.executor).captureSnapshot({
          includeDomSummary: params.includeDomSummary,
          includeScreenshot: params.includeScreenshot
        })
        return { ...res, executor: params.executor }
      },

      async fillFields(params: ExecutorFillFieldsParams) {
        assertCapability(granted, 'agent.tool', 'ctx.host.executor.fillFields')
        let resolvedUploadPath: string | undefined
        if (params.resumeFileRelPath) {
          const normalized = params.resumeFileRelPath.replace(/\\/g, '/').replace(/^\.\//, '')
          if (!normalized.startsWith('resumes/')) {
            throw new Error('Resume upload path must be inside resumes/ directory')
          }
          if (!deps.filesBridge) {
            throw new Error('Extension files bridge is unavailable for resume upload')
          }
          resolvedUploadPath = deps.filesBridge.resolveUploadPath(normalized)
        }
        const res = await resolveAdapter(params.executor).fillFields({
          fields: params.fields,
          resolvedUploadPath
        })
        return {
          ...res,
          executor: params.executor,
          ...(resolvedUploadPath ? { uploadedFilePath: resolvedUploadPath } : {})
        }
      },

      async click(params: ExecutorClickParams) {
        assertCapability(granted, 'agent.tool', 'ctx.host.executor.click')
        const res = await resolveAdapter(params.executor).click({
          selector: params.selector,
          visualHint: params.visualHint
        })
        return { ...res, executor: params.executor }
      },

      async detectInterception(params: { executor: JobExecutorKind }) {
        assertCapability(granted, 'agent.tool', 'ctx.host.executor.detectInterception')
        return await resolveAdapter(params.executor).detectInterception()
      }
    },

    async notify(params: HostNotifyParams): Promise<{ delivered: boolean }> {
      assertCapability(granted, 'window.notify', 'ctx.host.notify')
      if (!deps.notifier) {
        return { delivered: false }
      }
      return await deps.notifier(params)
    }
  }
}
