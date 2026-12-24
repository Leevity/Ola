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
  createdAt?: string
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

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown
  ): Promise<T> {
    const auth = await this.getAuth()
    if (!auth || !auth.baseUrl || !auth.accessToken) {
      throw new AccountSyncHttpError('Account sync requires an authenticated session', 401)
    }
    const baseUrl = auth.baseUrl.replace(/\/+$/, '')
    const headers: Record<string, string> = {
      Authorization: `Bearer ${auth.accessToken}`
    }
    if (auth.deviceToken) {
      headers['X-Ola-Device-Token'] = auth.deviceToken
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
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
  }): Promise<AccountSyncSpaceState> {
    return await this.requestJson<AccountSyncSpaceState>('PUT', '/api/sync/v1/space', {
      enabled: input.enabled,
      deviceClass: input.deviceClass ?? 'desktop'
    })
  }

  async registerDevice(deviceClass: 'desktop' | 'ios' | 'android' | 'other' = 'desktop'): Promise<void> {
    await this.requestJson<unknown>('POST', '/api/sync/v1/devices/register', { deviceClass })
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
  }): Promise<void> {
    await this.requestJson<unknown>('POST', '/api/sync/v1/keys', input)
  }

  async listKeyEnvelopes(): Promise<{ envelopes: AccountSyncKeyEnvelopeItem[] }> {
    return await this.requestJson<{ envelopes: AccountSyncKeyEnvelopeItem[] }>(
      'GET',
      '/api/sync/v1/keys'
    )
  }
}
