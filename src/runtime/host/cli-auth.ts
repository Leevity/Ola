import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { RuntimeError } from '../../shared/runtime/contracts'
import type { ModelProtocol } from '../../shared/runtime/model'
import type { LocalModelTarget } from '../providers/transport'

export interface CliIdentity {
  deviceFingerprint: string
  publicKey: string
  privateKey: string
}

export interface CliAuthState extends CliIdentity {
  apiBaseUrl: string
  accessToken: string
  accountId: string
  email: string
  displayName: string
  deviceId: string
  nodeId?: string
  defaultWorkspaceId?: string
  defaultModelResourceId?: string
  defaultModelName?: string
  defaultModelProtocol?: ModelProtocol
}

export interface DeviceAuthStartResponse {
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete: string
  expiresIn: number
  interval: number
}

export interface DeviceAuthTokenSuccess {
  accessToken: string
  tokenType: string
  expiresIn: number
  accountId: string
  email: string
  displayName: string
  deviceId: string
  nodeId?: string
}

export type DeviceAuthPollResult =
  | { status: 'pending' | 'denied' | 'expired' }
  | { status: 'approved'; payload: DeviceAuthTokenSuccess }

export interface RemoteWorkspace {
  id: string
  kind: 'personal' | 'team'
  name: string
  role: string
  revision?: string
}

export interface RemoteModelResource {
  id: string
  model: string
  providerName: string
  displayName: string
  enabled: boolean
  isDefault: boolean
  protocol?: ModelProtocol
}

export function cliAuthPath(dataDirectory: string): string {
  return join(dataDirectory, 'cli-auth.json')
}

export function cliIdentityPath(dataDirectory: string): string {
  return join(dataDirectory, 'cli-identity.json')
}

export async function readCliAuthState(dataDirectory: string): Promise<CliAuthState | null> {
  try {
    const raw = await readFile(cliAuthPath(dataDirectory), 'utf8')
    const parsed = JSON.parse(raw) as Partial<CliAuthState>
    if (!parsed.apiBaseUrl || !parsed.accessToken || !parsed.accountId || !parsed.deviceId) {
      return null
    }
    return parsed as CliAuthState
  } catch {
    return null
  }
}

export async function writeCliAuthState(dataDirectory: string, state: CliAuthState): Promise<void> {
  const target = cliAuthPath(dataDirectory)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
}

export async function clearCliAuthState(dataDirectory: string): Promise<void> {
  await rm(cliAuthPath(dataDirectory), { force: true })
}

function extractRawEd25519PublicKeyBase64Url(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ format: 'der', type: 'spki' })
  // Ed25519 SPKI DER is 44 bytes: 12-byte ASN.1 header + 32-byte raw key
  const raw = der.subarray(der.length - 32)
  return raw.toString('base64url')
}

export async function ensureCliIdentity(dataDirectory: string): Promise<CliIdentity> {
  const path = cliIdentityPath(dataDirectory)
  try {
    const existing = JSON.parse(await readFile(path, 'utf8')) as Partial<CliIdentity>
    if (existing.deviceFingerprint && existing.publicKey && existing.privateKey) {
      return existing as CliIdentity
    }
  } catch {
    // Generate new identity below
  }
  const { publicKey: pubPem, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
  const publicKey = extractRawEd25519PublicKeyBase64Url(pubPem)
  const shortHash = createHash('sha256').update(publicKey).digest('hex').slice(0, 12)
  const host =
    hostname()
      .replace(/[^A-Za-z0-9_.-]/g, '-')
      .slice(0, 48) || 'cli'
  const identity: CliIdentity = {
    deviceFingerprint: `cli:${host}:${shortHash}`,
    publicKey,
    privateKey
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 })
  return identity
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  const url = new URL(trimmed)
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new RuntimeError('INVALID_PROVIDER_URL')
  }
  return trimmed
}

export class OlaAdminClient {
  private readonly baseUrl: string
  constructor(
    baseUrl: string,
    private readonly fetcher: typeof fetch = fetch
  ) {
    this.baseUrl = normalizeServerUrl(baseUrl)
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    accessToken?: string
  ): Promise<{ status: number; data: T }> {
    const headers = new Headers(init.headers)
    headers.set('content-type', 'application/json')
    if (accessToken) headers.set('authorization', `Bearer ${accessToken}`)
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers
    })
    const text = await response.text()
    const data = (text ? JSON.parse(text) : {}) as T
    return { status: response.status, data }
  }

  async startDeviceAuth(params: {
    clientId?: string
    deviceName: string
    platform: string
    hostname: string
    deviceFingerprint: string
    publicKey: string
    runtimeVersion: string
  }): Promise<DeviceAuthStartResponse> {
    const { status, data } = await this.requestJson<DeviceAuthStartResponse & { error?: string }>(
      '/api/oauth/device/start',
      {
        method: 'POST',
        body: JSON.stringify({
          clientId: params.clientId ?? 'ola-cli',
          deviceName: params.deviceName,
          platform: params.platform,
          hostname: params.hostname,
          deviceFingerprint: params.deviceFingerprint,
          publicKey: params.publicKey,
          runtimeVersion: params.runtimeVersion
        })
      }
    )
    if (status < 200 || status >= 300) {
      throw new Error(data.error || `Device auth start failed (${status})`)
    }
    return data
  }

  async pollDeviceToken(deviceCode: string): Promise<DeviceAuthPollResult> {
    const { status, data } = await this.requestJson<
      Partial<DeviceAuthTokenSuccess> & { code?: string; error?: string }
    >('/api/oauth/device/token', {
      method: 'POST',
      body: JSON.stringify({ deviceCode })
    })
    if (status >= 200 && status < 300 && data.accessToken) {
      return { status: 'approved', payload: data as DeviceAuthTokenSuccess }
    }
    if (data.code === 'authorization_pending') return { status: 'pending' }
    if (data.code === 'access_denied') return { status: 'denied' }
    if (data.code === 'expired_token') return { status: 'expired' }
    throw new Error(data.error || `Device auth poll failed (${status})`)
  }

  async logout(accessToken: string): Promise<void> {
    await this.requestJson('/api/auth/logout', { method: 'POST' }, accessToken).catch(
      () => undefined
    )
  }

  async whoami(accessToken: string): Promise<{ account: Record<string, unknown> }> {
    const { status, data } = await this.requestJson<{
      account?: Record<string, unknown>
      error?: string
    }>('/api/auth/me', { method: 'GET' }, accessToken)
    if (status < 200 || status >= 300 || !data.account) {
      throw new Error(data.error || `Auth check failed (${status})`)
    }
    return { account: data.account }
  }

  async listWorkspaces(accessToken: string): Promise<RemoteWorkspace[]> {
    const { status, data } = await this.requestJson<{
      workspaces?: RemoteWorkspace[]
      error?: string
    }>('/api/account/workspaces', { method: 'GET' }, accessToken)
    if (status < 200 || status >= 300) {
      throw new Error(data.error || `Failed to list workspaces (${status})`)
    }
    return data.workspaces ?? []
  }

  async listWorkspaceModels(
    accessToken: string,
    workspaceId: string
  ): Promise<RemoteModelResource[]> {
    const { status, data } = await this.requestJson<{
      resources?: RemoteModelResource[]
      error?: string
    }>(
      `/api/account/workspaces/${encodeURIComponent(workspaceId)}/model-resources`,
      { method: 'GET' },
      accessToken
    )
    if (status < 200 || status >= 300) {
      throw new Error(data.error || `Failed to list workspace models (${status})`)
    }
    return data.resources ?? []
  }

  async issueModelAccessTicket(
    accessToken: string,
    params: { workspaceId: string; resourceId: string; sessionId: string; deviceId: string }
  ): Promise<{ ticket: string; expiresAt: number }> {
    const { status, data } = await this.requestJson<{
      ticket?: string
      expiresAt?: number
      error?: string
    }>(
      '/api/account/model-access-ticket',
      {
        method: 'POST',
        body: JSON.stringify(params)
      },
      accessToken
    )
    if (status < 200 || status >= 300 || !data.ticket) {
      throw new Error(data.error || `Failed to issue model ticket (${status})`)
    }
    return { ticket: data.ticket, expiresAt: data.expiresAt ?? 0 }
  }

  async heartbeatDevice(accessToken: string, deviceId: string): Promise<Record<string, unknown>> {
    const { status, data } = await this.requestJson<{
      device?: Record<string, unknown>
      error?: string
    }>(`/api/devices/${encodeURIComponent(deviceId)}/heartbeat`, { method: 'POST' }, accessToken)
    if (status < 200 || status >= 300) {
      throw new Error(data.error || `Device heartbeat failed (${status})`)
    }
    return data.device ?? {}
  }
}

interface CachedTicket {
  key: string
  ticket: string
  expiresAtMs: number
}

export class ManagedGatewayResolver {
  private cached: CachedTicket | null = null

  constructor(
    private readonly auth: CliAuthState,
    private readonly fetcher: typeof fetch = fetch
  ) {}

  async resolveTarget(params: {
    workspaceId?: string
    resourceId?: string
    modelName?: string
    protocol?: ModelProtocol
    sessionId: string
  }): Promise<LocalModelTarget> {
    const workspaceId = params.workspaceId ?? this.auth.defaultWorkspaceId
    const resourceId = params.resourceId ?? this.auth.defaultModelResourceId
    const modelName = params.modelName ?? this.auth.defaultModelName
    const protocol = params.protocol ?? this.auth.defaultModelProtocol ?? 'openai-chat'
    if (!workspaceId || !resourceId || !modelName) {
      throw new RuntimeError('PROVIDER_CONFIGURATION_REQUIRED')
    }
    const cacheKey = `${workspaceId}:${resourceId}:${params.sessionId}`
    const now = Date.now()
    let ticket: string
    if (this.cached && this.cached.key === cacheKey && this.cached.expiresAtMs - now > 30_000) {
      ticket = this.cached.ticket
    } else {
      const client = new OlaAdminClient(this.auth.apiBaseUrl, this.fetcher)
      const issued = await client.issueModelAccessTicket(this.auth.accessToken, {
        workspaceId,
        resourceId,
        sessionId: params.sessionId,
        deviceId: this.auth.deviceId
      })
      ticket = issued.ticket
      this.cached = {
        key: cacheKey,
        ticket,
        expiresAtMs: issued.expiresAt ? issued.expiresAt * 1000 : now + 4 * 60_000
      }
    }
    return {
      baseUrl: `${normalizeServerUrl(this.auth.apiBaseUrl)}/v1`,
      bearerToken: ticket,
      model: modelName,
      protocol
    }
  }
}
