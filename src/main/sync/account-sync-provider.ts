import type {
  ProtocolKeyEnvelopeScope,
  ProtocolKeyWrapAlgorithm
} from '../../shared/protocol/frozen-protocol'
import type { BlobUploadResponse } from './encrypted-blob-store'
import type {
  CompactRequest,
  CompactResponse,
  SnapshotRecord,
  SnapshotRegisterRequest
} from './snapshot-compaction-client'

export const ACCOUNT_SYNC_MAX_BATCH_SIZE = 500

export interface AccountSyncAuthContext {
  baseUrl: string
  accessToken: string
  deviceToken?: string
  accountId: string
  deviceId: string
}

export interface AccountSyncSpaceState {
  enabled: boolean
  keyVersion: number
  currentSeq: number
  minSeq?: number
  quotaBytes: number
  usedBytes: number
}

export interface AccountSyncPushRecord {
  collection: string
  recordId: string
  baseVersion: number
  deleted: boolean
  envelope: string
  scopeKind?: 'account' | 'assistant' | 'workspace' | 'task'
  scopeHash?: string
}

export interface AccountSyncPushRequest {
  batchId: string
  keyVersion: number
  records: AccountSyncPushRecord[]
}

export type AccountSyncPushOutcome =
  | {
      recordId: string
      outcome: 'Success'
      version: number
      seq: number
    }
  | {
      recordId: string
      outcome: 'Conflict'
      server: {
        version: number
        seq: number
        deleted: boolean
        envelope: string
      }
    }
  | {
      recordId: string
      outcome: 'TransientFailure'
      retryAfterMs?: number
    }
  | {
      recordId: string
      outcome: 'PermanentFailure'
      reason: string
    }

export interface AccountSyncPushResponse {
  results: AccountSyncPushOutcome[]
  currentSeq: number
}

export interface AccountSyncPullRecord {
  collection: string
  recordId: string
  version: number
  seq: number
  deleted: boolean
  originDeviceId?: string
  envelope: string
  updatedAt: string
}

export interface AccountSyncPullResponse {
  records: AccountSyncPullRecord[]
  nextCursor: number
  hasMore: boolean
  resetRequired: boolean
}

export interface AccountSyncKeyEnvelopeItem {
  recipientDeviceId: string
  senderDeviceId: string
  keyVersion: number
  wrappedKey: string
  alg?: ProtocolKeyWrapAlgorithm
  keyScope?: ProtocolKeyEnvelopeScope
  createdAt?: string
}

export interface DevicePublicKeysRegisterInput {
  signingPublicKey: string
  encryptionPublicKey: string
  legacyP256PublicKey?: string
  envelopeVersionSupported?: 1 | 2
}

export interface DevicePublicKeyEntry {
  deviceId: string
  deviceClass?: 'desktop' | 'ios' | 'android' | 'other'
  signingPublicKey: string
  encryptionPublicKey: string
  legacyP256PublicKey?: string
  status: 'active' | 'revoked'
  revokedAt?: string
  envelopeVersionSupported: 1 | 2
  updatedAt: string
}

export interface DeviceRevokeResult {
  revoked: true
  deviceId: string
  revokedAt: string
  revokedTokenFamilies?: number
}

export interface BlobDeleteResult {
  deleted: boolean
  sha256: string
  freedBytes?: number
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export interface AccountSyncProviderOptions {
  getAuth: () => Promise<AccountSyncAuthContext | null>
  fetchImpl?: FetchLike
}

export class AccountSyncHttpError extends Error {
  readonly status: number
  readonly retryable: boolean

  constructor(message: string, status: number) {
    super(message)
    this.name = 'AccountSyncHttpError'
    this.status = status
    this.retryable = status === 429 || status >= 500
  }
}

export class AccountSyncProvider {
  private readonly getAuth: () => Promise<AccountSyncAuthContext | null>
  private readonly fetchImpl: FetchLike

  constructor(options: AccountSyncProviderOptions) {
    this.getAuth = options.getAuth
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init))
  }

  private async resolveAuth(): Promise<AccountSyncAuthContext> {
    const auth = await this.getAuth()
    if (!auth || !auth.baseUrl || !auth.accessToken) {
      throw new AccountSyncHttpError('Account sync requires an authenticated session', 401)
    }
    return auth
  }

  private buildHeaders(auth: AccountSyncAuthContext, contentType?: string): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${auth.accessToken}`
    }
    if (auth.deviceToken) {
      headers['X-Ola-Device-Token'] = auth.deviceToken
    }
    if (contentType) {
      headers['Content-Type'] = contentType
    }
    return headers
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown
  ): Promise<T> {
    const auth = await this.resolveAuth()
    const baseUrl = auth.baseUrl.replace(/\/+$/, '')
    const headers = this.buildHeaders(auth, body !== undefined ? 'application/json' : undefined)
    const response = await this.fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new AccountSyncHttpError(
        `Account sync ${method} ${path} failed (${response.status}): ${text.slice(0, 200)}`,
        response.status
      )
    }
    return (await response.json()) as T
  }

  async getSpace(): Promise<AccountSyncSpaceState> {
    return await this.requestJson<AccountSyncSpaceState>('GET', '/api/sync/v1/space')
  }

  async updateSpace(input: {
    enabled: boolean
    deviceClass?: 'desktop' | 'ios' | 'android' | 'other'
    keyVersion?: number
  }): Promise<AccountSyncSpaceState> {
    return await this.requestJson<AccountSyncSpaceState>('PUT', '/api/sync/v1/space', {
      enabled: input.enabled,
      deviceClass: input.deviceClass ?? 'desktop',
      ...(input.keyVersion !== undefined ? { keyVersion: input.keyVersion } : {})
    })
  }

  async registerDevice(
    deviceClass: 'desktop' | 'ios' | 'android' | 'other' = 'desktop'
  ): Promise<void> {
    await this.requestJson<unknown>('POST', '/api/sync/v1/devices/register', { deviceClass })
  }

  /** WP-SEC-1 / DEF-3END-04: Register Ed25519 + X25519 device public keys. */
  async registerDevicePublicKeys(
    input: DevicePublicKeysRegisterInput
  ): Promise<DevicePublicKeyEntry> {
    return await this.requestJson<DevicePublicKeyEntry>(
      'POST',
      '/api/sync/v1/devices/public-keys',
      {
        signingPublicKey: input.signingPublicKey,
        encryptionPublicKey: input.encryptionPublicKey,
        ...(input.legacyP256PublicKey ? { legacyP256PublicKey: input.legacyP256PublicKey } : {}),
        envelopeVersionSupported: input.envelopeVersionSupported ?? 2
      }
    )
  }

  /** WP-SEC-1 / DEF-3END-04: List active & revoked device public keys for the account. */
  async listDevicePublicKeys(): Promise<{ devices: DevicePublicKeyEntry[] }> {
    return await this.requestJson<{ devices: DevicePublicKeyEntry[] }>(
      'GET',
      '/api/sync/v1/devices/public-keys'
    )
  }

  /** WP-SEC-1 / DEF-3END-04: Revoke a lost or untrusted device. */
  async revokeDevice(deviceId: string, reason?: string): Promise<DeviceRevokeResult> {
    return await this.requestJson<DeviceRevokeResult>(
      'POST',
      `/api/sync/v1/devices/${encodeURIComponent(deviceId)}/revoke`,
      reason ? { reason } : {}
    )
  }

  async push(request: AccountSyncPushRequest): Promise<AccountSyncPushResponse> {
    if (request.records.length === 0) {
      return { results: [], currentSeq: 0 }
    }
    if (request.records.length <= ACCOUNT_SYNC_MAX_BATCH_SIZE) {
      return await this.requestJson<AccountSyncPushResponse>('POST', '/api/sync/v1/push', request)
    }

    const combinedResults: AccountSyncPushOutcome[] = []
    let latestSeq = 0
    for (let offset = 0; offset < request.records.length; offset += ACCOUNT_SYNC_MAX_BATCH_SIZE) {
      const chunk = request.records.slice(offset, offset + ACCOUNT_SYNC_MAX_BATCH_SIZE)
      const chunkBatchId = `${request.batchId}:${Math.floor(offset / ACCOUNT_SYNC_MAX_BATCH_SIZE)}`
      const response = await this.requestJson<AccountSyncPushResponse>(
        'POST',
        '/api/sync/v1/push',
        {
          batchId: chunkBatchId,
          keyVersion: request.keyVersion,
          records: chunk
        }
      )
      combinedResults.push(...response.results)
      latestSeq = Math.max(latestSeq, response.currentSeq)
    }
    return { results: combinedResults, currentSeq: latestSeq }
  }

  async pull(params?: {
    cursor?: number
    limit?: number
    collections?: string[]
    scopeKind?: 'account' | 'assistant' | 'workspace' | 'task'
    scopeHash?: string
  }): Promise<AccountSyncPullResponse> {
    const query = new URLSearchParams()
    if (params?.cursor && params.cursor > 0) query.set('cursor', String(params.cursor))
    if (params?.limit && params.limit > 0) query.set('limit', String(params.limit))
    if (params?.collections && params.collections.length > 0) {
      query.set('collections', params.collections.join(','))
    }
    if (params?.scopeKind) query.set('scopeKind', params.scopeKind)
    if (params?.scopeHash) query.set('scopeHash', params.scopeHash)
    const qs = query.toString()
    return await this.requestJson<AccountSyncPullResponse>(
      'GET',
      `/api/sync/v1/pull${qs ? `?${qs}` : ''}`
    )
  }

  async uploadKeyEnvelope(input: {
    recipientDeviceId: string
    keyVersion: number
    wrappedKey: string
    alg?: ProtocolKeyWrapAlgorithm
    keyScope?: ProtocolKeyEnvelopeScope
  }): Promise<void> {
    await this.requestJson<unknown>('POST', '/api/sync/v1/keys', input)
  }

  async listKeyEnvelopes(): Promise<{ envelopes: AccountSyncKeyEnvelopeItem[] }> {
    return await this.requestJson<{ envelopes: AccountSyncKeyEnvelopeItem[] }>(
      'GET',
      '/api/sync/v1/keys'
    )
  }

  /** WP-ARCH-2 / DEF-3END-04: Upload an encrypted ciphertext blob chunk addressed by its SHA-256. */
  async uploadBlobChunk(sha256: string, ciphertext: Uint8Array): Promise<BlobUploadResponse> {
    const auth = await this.resolveAuth()
    const baseUrl = auth.baseUrl.replace(/\/+$/, '')
    const path = `/api/sync/v1/blobs/${encodeURIComponent(sha256)}`
    const response = await this.fetchImpl(`${baseUrl}${path}`, {
      method: 'POST',
      headers: this.buildHeaders(auth, 'application/octet-stream'),
      body: Buffer.from(ciphertext)
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new AccountSyncHttpError(
        `Account sync POST ${path} failed (${response.status}): ${text.slice(0, 200)}`,
        response.status
      )
    }
    return (await response.json()) as BlobUploadResponse
  }

  /** WP-ARCH-2 / DEF-3END-04: Download raw ciphertext bytes of an encrypted blob chunk. */
  async downloadBlobChunk(sha256: string): Promise<Buffer> {
    const auth = await this.resolveAuth()
    const baseUrl = auth.baseUrl.replace(/\/+$/, '')
    const path = `/api/sync/v1/blobs/${encodeURIComponent(sha256)}`
    const response = await this.fetchImpl(`${baseUrl}${path}`, {
      method: 'GET',
      headers: this.buildHeaders(auth)
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new AccountSyncHttpError(
        `Account sync GET ${path} failed (${response.status}): ${text.slice(0, 200)}`,
        response.status
      )
    }
    return Buffer.from(await response.arrayBuffer())
  }

  /** WP-ARCH-2 / DEF-3END-04: Delete an encrypted blob chunk by its SHA-256. */
  async deleteBlobChunk(sha256: string): Promise<BlobDeleteResult> {
    return await this.requestJson<BlobDeleteResult>(
      'DELETE',
      `/api/sync/v1/blobs/${encodeURIComponent(sha256)}`
    )
  }

  /** WP-ARCH-2 / DEF-3END-04: Register an encrypted checkpoint snapshot metadata record. */
  async registerSnapshot(req: SnapshotRegisterRequest): Promise<SnapshotRecord> {
    return await this.requestJson<SnapshotRecord>('POST', '/api/sync/v1/snapshots', req)
  }

  /** WP-ARCH-2 / DEF-3END-04: List registered checkpoint snapshots (optionally filtered by collection). */
  async listSnapshots(collection?: string): Promise<{ snapshots: SnapshotRecord[] }> {
    const qs = collection ? `?collection=${encodeURIComponent(collection)}` : ''
    return await this.requestJson<{ snapshots: SnapshotRecord[] }>(
      'GET',
      `/api/sync/v1/snapshots${qs}`
    )
  }

  /** WP-ARCH-2 / DEF-3END-04: Trigger sync change log compaction before a covered snapshot sequence. */
  async compactSyncLog(req: CompactRequest): Promise<CompactResponse> {
    return await this.requestJson<CompactResponse>('POST', '/api/sync/v1/compact', req)
  }
}
