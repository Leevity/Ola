import {
  decryptAppSecret,
  encryptAppSecret,
  isAppSecretEncryptionAvailable,
  isIncompatibleAppSecretError,
  waitForAppSecretKeyPersistence
} from '../credentials/app-secret-crypto'
import { olaDataRoot } from '../lib/ola-data-root'
import { publicWorkspaceDirectory, publicModelDirectory } from '../../shared/workspace-directory'
import { app, shell } from 'electron'
import { mkdir, readFile, rename, writeFile, unlink } from 'fs/promises'
import { join } from 'path'
import { createHash, createPrivateKey, randomBytes, randomUUID, sign } from 'crypto'
import { setRemoteControlAllowed } from './authorization-state'
import { applyAccessMode, currentAccessMode } from './access-mode'
import { normalizeRemoteAccessMode, type RemoteAccessState } from '../../shared/remote-control'
import { notifyRemoteAccountCleared, notifyWorkspaceDirectoryChanged } from './account-lifecycle'
import { desktopMeshCapabilities, desktopMeshPlatform, loadDesktopMeshIdentity } from './mesh-node'
import {
  verifyMeshTaskDispatch,
  verifyMeshTaskReceiptDelivery,
  type MeshTaskReceiptDelivery,
  type MeshVerificationNode
} from './mesh-events'
import { recordVerifiedMeshTask, type MeshTaskReceiptState } from './task-dispatch'
import {
  cachedWorkspaceExpiresAt,
  cachedWorkspaceDirectory,
  isOfflineTransportError,
  type OfflineWorkspaceSnapshot
} from './offline-workspace-cache'
import type { WorkspaceSyncScope } from '../../shared/sync-types'

type RemoteAuthState = {
  apiBaseUrl: string
  token: string
  account: Record<string, unknown>
  device: Record<string, unknown> | null
  workspaceDirectoryCache?: OfflineWorkspaceSnapshot
}

export interface AccountUsageSummary {
  period?: string
  scope?: string
  used: number
  limit: number
  remaining: number
  bonusRemaining: number
  monthlyLimitOverride?: number | null
  unlimited?: boolean
}

export type RemoteAccountOperation =
  | 'hydrate'
  | 'register'
  | 'login'
  | 'oauth-start'
  | 'oauth-callback'
  | 'logout'
  | 'device-register'
  | 'device-list'
  | 'session-list'
  | 'device-heartbeat'
  | 'mesh-node-register'
  | 'mesh-node-list'
  | 'mesh-node-heartbeat'
  | 'mesh-capability-ticket'
  | 'mesh-event-publish'
  | 'mesh-event-list'
  | 'workspace-list'
  | 'workspace-model-resources'
  | 'account-usage'
  | 'device-signaling-token'
  | 'pairing-create'
  | 'pairing-revoke'
  | 'pairing-resolve'
  | 'pairing-auto-resolve'
  | 'device-access-get'
  | 'device-access-set'
  | 'session-end'
  | 'auto-approval-report'
  | 'device-task-publish'

export type RemoteAccountRequest = {
  apiBaseUrl: string
  operation: RemoteAccountOperation
  payload?: Record<string, unknown>
}

let memoryState: RemoteAuthState | null = null
let cachedControlPlanePublicKey: string | null = null
let controlPlanePublicKeyInFlight: Promise<string | null> | null = null
let authStateLoaded = false
let authStateRevision = 0
let authStateWrite: Promise<void> = Promise.resolve()
let modelAuthorization = new AbortController()
let pendingOAuthState: {
  apiBaseUrl: string
  state: string
  verifier: string
  createdAt: number
} | null = null

const DEFAULT_REMOTE_ACCOUNT_API_BASE_URL = 'https://lbxai.cn'
const LEGACY_DEFAULT_REMOTE_ACCOUNT_API_BASE_URL = 'http://100.64.0.6:7300'
const MANAGED_MODEL_ENDPOINTS = new Set([
  'chat/completions',
  'responses',
  'images/generations',
  'images/edits',
  'audio/speech',
  'audio/transcriptions',
  'embeddings'
])

class RemoteApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

async function revokeCachedWorkspaceDirectoryOnDenial(
  state: RemoteAuthState,
  error: unknown
): Promise<void> {
  if (
    error instanceof RemoteApiError &&
    (error.status === 401 || error.status === 403) &&
    memoryState === state
  ) {
    if (state.workspaceDirectoryCache) {
      delete state.workspaceDirectoryCache
      await saveState(state, false)
    }
    await notifyWorkspaceDirectoryChanged(new Set())
  }
}

function migrateLegacyRemoteApiBaseUrl(apiBaseUrl: string): string {
  return apiBaseUrl.replace(/\/$/, '') === LEGACY_DEFAULT_REMOTE_ACCOUNT_API_BASE_URL
    ? DEFAULT_REMOTE_ACCOUNT_API_BASE_URL
    : apiBaseUrl
}

function vaultPath(): string {
  return join(app.getPath('userData'), 'remote-auth.bin')
}

function pendingOAuthPath(): string {
  return join(app.getPath('userData'), 'remote-oauth-pending.bin')
}

async function loadPendingOAuthState(): Promise<typeof pendingOAuthState> {
  if (pendingOAuthState) return pendingOAuthState
  if (!isAppSecretEncryptionAvailable()) return null
  try {
    const encrypted = await readFile(pendingOAuthPath())
    pendingOAuthState = JSON.parse(decryptAppSecret(encrypted))
    return pendingOAuthState
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    return null
  }
}

async function savePendingOAuthState(state: typeof pendingOAuthState): Promise<void> {
  pendingOAuthState = state
  if (!state || !isAppSecretEncryptionAvailable()) {
    await unlink(pendingOAuthPath()).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    return
  }
  await mkdir(app.getPath('userData'), { recursive: true })
  const encrypted = encryptAppSecret(JSON.stringify(state))
  await waitForAppSecretKeyPersistence()
  await writeFile(pendingOAuthPath(), encrypted, { mode: 0o600 })
}

function validateBaseUrl(value: string): string {
  const url = new URL(value)
  const local =
    url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1'
  const tailscaleDevHost =
    !app.isPackaged &&
    /^100\.(6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.(?:\d{1,3})\.(?:\d{1,3})$/.test(url.hostname)
  if (url.username || url.password || url.hash || url.search)
    throw new Error('Invalid remote API URL')
  if (
    url.protocol !== 'https:' &&
    !(local && url.protocol === 'http:') &&
    !(tailscaleDevHost && url.protocol === 'http:')
  ) {
    throw new Error('Remote API must use HTTPS except for localhost development')
  }
  return url.toString().replace(/\/$/, '')
}

function oauthWebBaseUrl(apiBaseUrl: string): string {
  const apiUrl = new URL(apiBaseUrl)
  if (apiUrl.port === '7300') {
    apiUrl.port = '4310'
  }
  return apiUrl.toString().replace(/\/$/, '')
}

async function loadState(): Promise<RemoteAuthState | null> {
  if (authStateLoaded) return memoryState
  if (!isAppSecretEncryptionAvailable()) return null
  try {
    const encrypted = await readFile(vaultPath())
    memoryState = JSON.parse(decryptAppSecret(encrypted)) as RemoteAuthState | null
    authStateLoaded = true
    if (!memoryState) return null
    const migratedApiBaseUrl = migrateLegacyRemoteApiBaseUrl(memoryState.apiBaseUrl)
    if (migratedApiBaseUrl !== memoryState.apiBaseUrl) {
      memoryState.apiBaseUrl = migratedApiBaseUrl
      await saveState(memoryState)
    }
    return memoryState
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (isIncompatibleAppSecretError(error)) {
      console.warn(
        '[RemoteAccount] Legacy incompatible auth state detected; clearing stale file so user can sign in again.'
      )
      await unlink(vaultPath()).catch((unlinkError: NodeJS.ErrnoException) => {
        if (unlinkError.code !== 'ENOENT') {
          console.warn('[RemoteAccount] Failed to remove legacy auth state file:', unlinkError)
        }
      })
      memoryState = null
      authStateLoaded = true
      return null
    }
    throw error
  }
}

async function saveState(
  state: RemoteAuthState | null,
  revokeModelAuthorization = true
): Promise<void> {
  const previousAccess = memoryState
  const accessChanged = Boolean(
    previousAccess?.token &&
      (!state ||
        previousAccess.token !== state.token ||
        previousAccess.apiBaseUrl !== state.apiBaseUrl)
  )
  if (revokeModelAuthorization) {
    modelAuthorization.abort()
    modelAuthorization = new AbortController()
  }
  memoryState = state
  authStateLoaded = true
  const revision = ++authStateRevision
  const write = authStateWrite
    .catch(() => undefined)
    .then(async () => {
      if (revision !== authStateRevision) return
      if (!state || !isAppSecretEncryptionAvailable()) {
        await unlink(vaultPath()).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
        return
      }
      const target = vaultPath()
      const temporary = `${target}.${randomUUID()}.tmp`
      await mkdir(app.getPath('userData'), { recursive: true })
      const encrypted = encryptAppSecret(JSON.stringify(state))
      await waitForAppSecretKeyPersistence()
      try {
        await writeFile(temporary, encrypted, { mode: 0o600 })
        if (revision === authStateRevision) await rename(temporary, target)
      } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
        })
      }
    })
  authStateWrite = write
  await write
  if (accessChanged) {
    cachedControlPlanePublicKey = null
    controlPlanePublicKeyInFlight = null
    await notifyRemoteAccountCleared()
  }
}

async function fetchWorkspaceDirectory(
  state: RemoteAuthState
): Promise<ReturnType<typeof publicWorkspaceDirectory>> {
  let directory: ReturnType<typeof publicWorkspaceDirectory>
  try {
    directory = publicWorkspaceDirectory(
      await apiRequest(
        validateBaseUrl(state.apiBaseUrl),
        '/api/account/workspaces',
        undefined,
        state.token,
        undefined,
        5_000
      )
    )
  } catch (error) {
    await revokeCachedWorkspaceDirectoryOnDenial(state, error)
    throw error
  }
  if (memoryState !== state) throw new Error('Ola account changed while loading workspaces')
  if (typeof state.account.id === 'string') {
    state.workspaceDirectoryCache = {
      accountId: state.account.id,
      apiBaseUrl: state.apiBaseUrl,
      fetchedAt: Date.now(),
      directory
    }
    await saveState(state, false)
  }
  return directory
}

async function offlineCapableWorkspaceDirectory(
  state: RemoteAuthState
): Promise<ReturnType<typeof publicWorkspaceDirectory> & { offline?: boolean }> {
  try {
    return await fetchWorkspaceDirectory(state)
  } catch (error) {
    if (!isOfflineTransportError(error)) throw error
    if (memoryState !== state) throw new Error('Ola account changed while loading workspaces')
    const cached = cachedWorkspaceDirectory(
      state.account.id,
      state.apiBaseUrl,
      state.workspaceDirectoryCache
    )
    if (!cached) throw error
    return { ...cached, offline: true }
  }
}

async function apiRequest<T>(
  baseUrl: string,
  path: string,
  body: Record<string, unknown> | undefined,
  token?: string,
  deviceToken?: string,
  timeoutMs = 30_000,
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(deviceToken ? { 'x-ola-device-token': deviceToken } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await response.text()
  let result: Record<string, unknown> = {}
  if (text) {
    try {
      result = JSON.parse(text) as Record<string, unknown>
    } catch {
      throw new Error(`Remote API returned invalid JSON (${response.status}) at ${path}`)
    }
  }
  if (!response.ok)
    throw new RemoteApiError(
      String(result.error || response.statusText || 'Remote API failed'),
      response.status
    )
  return result as T
}

function requiredString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) {
    throw new Error(`${key} is required`)
  }
  return value.trim()
}

const REMOTE_ACCOUNT_OPERATIONS = new Set<RemoteAccountOperation>([
  'hydrate',
  'register',
  'login',
  'oauth-start',
  'oauth-callback',
  'logout',
  'device-register',
  'device-list',
  'session-list',
  'device-heartbeat',
  'mesh-node-register',
  'mesh-node-list',
  'mesh-node-heartbeat',
  'mesh-capability-ticket',
  'mesh-event-publish',
  'mesh-event-list',
  'workspace-list',
  'workspace-model-resources',
  'account-usage',
  'device-signaling-token',
  'pairing-create',
  'pairing-revoke',
  'pairing-resolve',
  'pairing-auto-resolve',
  'device-access-get',
  'device-access-set',
  'session-end',
  'auto-approval-report',
  'device-task-publish'
])

function validateAccountRequest(request: RemoteAccountRequest): Record<string, unknown> {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new Error('Invalid remote account request')
  }
  const unknownRequestKey = Object.keys(request).find(
    (key) => !['apiBaseUrl', 'operation', 'payload'].includes(key)
  )
  if (unknownRequestKey)
    throw new Error(`Unknown remote account request field: ${unknownRequestKey}`)
  if (
    typeof request.apiBaseUrl !== 'string' ||
    !request.apiBaseUrl ||
    request.apiBaseUrl.length > 2048
  ) {
    throw new Error('Invalid remote API URL')
  }
  if (!REMOTE_ACCOUNT_OPERATIONS.has(request.operation)) {
    throw new Error('Unsupported remote account operation')
  }
  if (
    request.payload != null &&
    (typeof request.payload !== 'object' || Array.isArray(request.payload))
  ) {
    throw new Error('Invalid remote account payload')
  }
  const payload = request.payload ?? {}
  const allowedByOperation: Record<RemoteAccountOperation, string[]> = {
    hydrate: [],
    register: ['email', 'password'],
    login: ['email', 'password'],
    'oauth-start': [],
    'oauth-callback': ['callbackUrl'],
    logout: [],
    'device-register': ['deviceName', 'platform', 'fingerprint'],
    'device-list': [],
    'session-list': [],
    'device-heartbeat': ['deviceId'],
    'mesh-node-register': ['deviceId'],
    'mesh-node-list': [],
    'mesh-node-heartbeat': ['nodeId'],
    'mesh-capability-ticket': ['subjectNodeId', 'targetNodeId', 'sessionId', 'capabilities'],
    'mesh-event-publish': [
      'ticket',
      'eventId',
      'subjectNodeId',
      'targetNodeId',
      'sessionId',
      'sequence',
      'type',
      'payload'
    ],
    'mesh-event-list': ['targetNodeId', 'after'],
    'workspace-list': [],
    'workspace-model-resources': ['workspaceId'],
    'account-usage': [],
    'device-signaling-token': ['deviceId'],
    'pairing-create': ['deviceId'],
    'pairing-revoke': ['deviceId'],
    'pairing-resolve': ['deviceId', 'code', 'sessionId'],
    'pairing-auto-resolve': ['controllerDeviceId', 'controlledDeviceId', 'sessionId'],
    'device-access-get': ['deviceId'],
    'device-access-set': ['deviceId', 'mode', 'confirm'],
    'session-end': ['sessionId'],
    'auto-approval-report': ['deviceId', 'sessionId', 'runId', 'toolName', 'decision'],
    'device-task-publish': ['deviceId', 'task']
  }
  const allowed = new Set(allowedByOperation[request.operation])
  const unknownPayloadKey = Object.keys(payload).find((key) => !allowed.has(key))
  if (unknownPayloadKey)
    throw new Error(`Unknown remote account payload field: ${unknownPayloadKey}`)
  return payload
}

export async function invokeRemoteAccount(request: RemoteAccountRequest): Promise<unknown> {
  const payload = validateAccountRequest(request)
  const apiBaseUrl = validateBaseUrl(request.apiBaseUrl)
  if (request.operation === 'oauth-start') {
    const state = randomUUID()
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    await savePendingOAuthState({ apiBaseUrl, state, verifier, createdAt: Date.now() })
    const authorizeUrl = new URL(`${oauthWebBaseUrl(apiBaseUrl)}/oauth/authorize`)
    authorizeUrl.searchParams.set('client_id', 'ola-desktop')
    authorizeUrl.searchParams.set('redirect_uri', 'ola://auth/callback')
    authorizeUrl.searchParams.set('response_type', 'code')
    authorizeUrl.searchParams.set('state', state)
    authorizeUrl.searchParams.set('code_challenge', challenge)
    authorizeUrl.searchParams.set('code_challenge_method', 'S256')
    if (process.env.OLA_E2E_DATA_ROOT !== undefined) {
      olaDataRoot()
      return { started: true, authorizeUrl: authorizeUrl.toString() }
    }
    await shell.openExternal(authorizeUrl.toString())
    return { started: true }
  }
  if (request.operation === 'oauth-callback') {
    const callbackUrl = requiredString(payload, 'callbackUrl')
    const callback = new URL(callbackUrl)
    const code = callback.searchParams.get('code')
    const state = callback.searchParams.get('state')
    const pending = await loadPendingOAuthState()
    if (!code || !state || !pending || pending.state !== state) {
      throw new Error('Invalid or expired Ola authorization callback')
    }
    if (Date.now() - pending.createdAt > 5 * 60 * 1000) {
      await savePendingOAuthState(null)
      throw new Error('Ola authorization callback expired')
    }
    const result = await apiRequest<{ access_token: string; account: Record<string, unknown> }>(
      pending.apiBaseUrl,
      '/api/oauth/token',
      {
        grant_type: 'authorization_code',
        client_id: 'ola-desktop',
        code,
        redirect_uri: 'ola://auth/callback',
        code_verifier: pending.verifier
      }
    )
    await savePendingOAuthState(null)
    await saveState({
      apiBaseUrl,
      token: result.access_token,
      account: result.account,
      device: null
    })
    void ensureControlPlanePublicKey()
    return { account: result.account, device: null }
  }
  if (request.operation === 'register' || request.operation === 'login') {
    setRemoteControlAllowed(false)
    const email = requiredString(payload, 'email')
    const password = requiredString(payload, 'password')
    const result = await apiRequest<{ token: string; account: Record<string, unknown> }>(
      apiBaseUrl,
      request.operation === 'register' ? '/api/auth/register' : '/api/auth/login',
      request.operation === 'register'
        ? { email, password, displayName: email }
        : { email, password }
    )
    await saveState({ apiBaseUrl, token: result.token, account: result.account, device: null })
    void ensureControlPlanePublicKey()
    return { account: result.account, device: null }
  }

  const state = await loadState()
  if (request.operation === 'workspace-list') {
    if (!state?.token || state.apiBaseUrl !== apiBaseUrl)
      throw new Error('Login is required before loading Ola workspaces')
    const directory = await offlineCapableWorkspaceDirectory(state)
    await notifyWorkspaceDirectoryChanged(
      new Set(directory.workspaces.map((workspace) => workspace.id))
    )
    return directory
  }
  if (request.operation === 'workspace-model-resources') {
    if (!state?.token || state.apiBaseUrl !== apiBaseUrl)
      throw new Error('Login is required before loading Ola model resources')
    const workspaceId = requiredString(payload, 'workspaceId')
    return publicModelDirectory(
      await apiRequest(
        apiBaseUrl,
        `/api/account/workspaces/${encodeURIComponent(workspaceId)}/model-resources`,
        undefined,
        state.token
      )
    )
  }
  if (request.operation === 'account-usage') {
    if (!state?.token || state.apiBaseUrl !== apiBaseUrl)
      throw new Error('Login is required before loading Ola account usage')
    const raw = await apiRequest<Record<string, unknown>>(
      apiBaseUrl,
      '/api/control/usage',
      undefined,
      state.token
    )
    return normalizeAccountUsage(raw)
  }
  if (request.operation === 'logout') {
    applyAccessMode('none')
    if (state?.token && state.device?.id) {
      await apiRequest(
        apiBaseUrl,
        '/api/pairing/revoke',
        { deviceId: state.device.id },
        state.token
      ).catch(() => undefined)
    }
    await saveState(null)
    if (state?.token) {
      await apiRequest(apiBaseUrl, '/api/auth/logout', {}, state.token).catch(() => undefined)
    }
    return { success: true }
  }
  if (request.operation === 'hydrate' && (!state?.token || state.apiBaseUrl !== apiBaseUrl)) {
    return { account: null, device: null }
  }
  if (!state?.token || state.apiBaseUrl !== apiBaseUrl) throw new Error('Remote login is required')

  if (request.operation === 'hydrate') {
    try {
      const result = await apiRequest<{ account: Record<string, unknown> }>(
        apiBaseUrl,
        '/api/auth/me',
        undefined,
        state.token
      )
      state.account = result.account
      await saveState(state)
      // The remembered device carries the last known durable permission. A
      // stale value can only be too permissive if it was written by a newer
      // server, and heartbeat re-syncs it within one beacon either way.
      if (state.device && 'remoteAccessMode' in state.device) {
        applyAccessMode(normalizeRemoteAccessMode(state.device.remoteAccessMode))
      }
      void ensureControlPlanePublicKey()
      return { account: state.account, device: state.device }
    } catch (error) {
      await revokeCachedWorkspaceDirectoryOnDenial(state, error)
      if (
        !isOfflineTransportError(error) ||
        memoryState !== state ||
        !cachedWorkspaceDirectory(state.account.id, state.apiBaseUrl, state.workspaceDirectoryCache)
      )
        throw error
      return { account: state.account, device: state.device, offline: true }
    }
  }
  if (request.operation === 'device-register') {
    applyAccessMode('none')
    const result = await apiRequest<{ device: Record<string, unknown> }>(
      apiBaseUrl,
      '/api/devices/register',
      payload,
      state.token
    )
    state.device = result.device
    await saveState(state)
    return result
  }
  if (request.operation === 'mesh-node-register') {
    const deviceID = requiredString(payload, 'deviceId')
    if (!state.device || state.device.id !== deviceID)
      throw new Error('Device registration is required')
    const identity = await loadDesktopMeshIdentity()
    const deviceToken = await apiRequest<{ token: string }>(
      apiBaseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/signaling-token`,
      {},
      state.token
    )
    const registration = {
      deviceId: deviceID,
      platform: desktopMeshPlatform(),
      runtime: 'ola-desktop',
      runtimeVersion: app.getVersion(),
      publicKey: identity.publicKey,
      capabilities: desktopMeshCapabilities()
    }
    const digest = createHash('sha256').update(JSON.stringify(registration)).digest()
    const proof = sign(
      null,
      digest,
      createPrivateKey({
        key: Buffer.from(identity.privateKey, 'base64url'),
        format: 'der',
        type: 'pkcs8'
      })
    ).toString('base64url')
    const registered = await apiRequest(
      apiBaseUrl,
      '/api/mesh/v1/nodes/register',
      { ...registration, proof },
      state.token,
      deviceToken.token
    )
    void ensureControlPlanePublicKey()
    return registered
  }
  if (request.operation === 'mesh-node-list') {
    return apiRequest(apiBaseUrl, '/api/mesh/v1/nodes', undefined, state.token)
  }
  if (request.operation === 'mesh-node-heartbeat') {
    const nodeID = requiredString(payload, 'nodeId')
    return apiRequest(apiBaseUrl, `/api/mesh/v1/nodes/${nodeID}/heartbeat`, {}, state.token)
  }
  if (request.operation === 'mesh-capability-ticket') {
    const subjectNodeID = requiredString(payload, 'subjectNodeId')
    const targetNodeID = requiredString(payload, 'targetNodeId')
    const sessionID = requiredString(payload, 'sessionId')
    const capabilities = payload.capabilities
    if (
      !Array.isArray(capabilities) ||
      capabilities.length === 0 ||
      capabilities.length > 16 ||
      capabilities.some((value) => typeof value !== 'string' || !value.trim())
    ) {
      throw new Error('capabilities are required')
    }
    return apiRequest(
      apiBaseUrl,
      '/api/mesh/v1/capability-tickets',
      {
        subjectNodeId: subjectNodeID,
        targetNodeId: targetNodeID,
        sessionId: sessionID,
        capabilities
      },
      state.token
    )
  }
  if (request.operation === 'mesh-event-publish') {
    const ticket = requiredString(payload, 'ticket')
    const eventID = requiredString(payload, 'eventId')
    const subjectNodeID = requiredString(payload, 'subjectNodeId')
    const targetNodeID = requiredString(payload, 'targetNodeId')
    const sessionID = requiredString(payload, 'sessionId')
    const type = requiredString(payload, 'type')
    const sequence = payload.sequence
    if (!Number.isInteger(sequence) || Number(sequence) <= 0 || Number(sequence) > 1_000_000) {
      throw new Error('sequence is required')
    }
    if (!payload.payload || typeof payload.payload !== 'object' || Array.isArray(payload.payload)) {
      throw new Error('event payload must be an object')
    }
    const eventPayload = payload.payload as Record<string, unknown>
    const identity = await loadDesktopMeshIdentity()
    const signedEvent = {
      protocolVersion: 'v0alpha2',
      eventId: eventID,
      subjectNodeId: subjectNodeID,
      targetNodeId: targetNodeID,
      sessionId: sessionID,
      sequence,
      type,
      payload: eventPayload
    }
    const canonicalPayload = JSON.stringify(
      Object.fromEntries(
        Object.keys(eventPayload)
          .sort()
          .map((key) => [key, eventPayload[key]])
      )
    )
    const payloadDigest = createHash('sha256').update(canonicalPayload).digest('hex')
    const signingInput = [
      'v0alpha2',
      eventID,
      subjectNodeID,
      targetNodeID,
      sessionID,
      String(sequence),
      type,
      payloadDigest
    ].join('\n')
    const digest = createHash('sha256').update(signingInput).digest()
    const signature = sign(
      null,
      digest,
      createPrivateKey({
        key: Buffer.from(identity.privateKey, 'base64url'),
        format: 'der',
        type: 'pkcs8'
      })
    ).toString('base64url')
    return apiRequest(
      apiBaseUrl,
      '/api/mesh/v1/events',
      {
        ticket,
        ...signedEvent,
        signature
      },
      state.token
    )
  }
  if (request.operation === 'mesh-event-list') {
    const targetNodeID = requiredString(payload, 'targetNodeId')
    const after = payload.after == null ? 0 : payload.after
    if (!Number.isInteger(after) || Number(after) < 0) throw new Error('invalid event cursor')
    if (!state.device?.id || targetNodeID !== `node-${state.device.id}`) {
      throw new Error('Mesh events can only be read by their target device')
    }
    const deviceToken = await apiRequest<{ token: string }>(
      apiBaseUrl,
      `/api/devices/${encodeURIComponent(String(state.device.id))}/signaling-token`,
      {},
      state.token
    )
    const result = await apiRequest<{ events: MeshTaskReceiptDelivery[] }>(
      apiBaseUrl,
      `/api/mesh/v1/events?targetNodeId=${encodeURIComponent(targetNodeID)}&after=${Number(after)}`,
      undefined,
      state.token,
      deviceToken.token
    )
    const events = result.events ?? []
    const nextCursor = events.reduce(
      (cursor, event) => Math.max(cursor, event.cursor),
      Number(after)
    )
    if (events.length === 0) return { events: [], nextCursor }

    const [nodeResponse, keyResponse] = await Promise.all([
      apiRequest<{ nodes: MeshVerificationNode[] }>(
        apiBaseUrl,
        '/api/mesh/v1/nodes',
        undefined,
        state.token
      ),
      apiRequest<{ publicKey: string }>(apiBaseUrl, '/api/mesh/v1/control-plane-key', undefined)
    ])
    if (keyResponse?.publicKey) {
      cachedControlPlanePublicKey = keyResponse.publicKey
    }
    const verifiedEvents: MeshTaskReceiptDelivery[] = []
    for (const event of events) {
      try {
        if (event.type === 'task.requested') {
          // An inbound request is verified against task.execute and lands in the
          // main-process inbox. It is deliberately not returned as a receipt:
          // the renderer may only decide on a task this process authenticated.
          recordVerifiedMeshTask(
            verifyMeshTaskDispatch(
              event,
              nodeResponse.nodes,
              keyResponse.publicKey,
              String(state.account.id),
              targetNodeID
            )
          )
          continue
        }
        verifiedEvents.push(
          verifyMeshTaskReceiptDelivery(
            event,
            nodeResponse.nodes,
            keyResponse.publicKey,
            String(state.account.id),
            targetNodeID
          )
        )
      } catch {
        // Invalid or unrelated events must never reach the renderer as receipts.
      }
    }
    return { events: verifiedEvents, nextCursor }
  }
  if (request.operation === 'device-list')
    return apiRequest(apiBaseUrl, '/api/devices', undefined, state.token)
  if (request.operation === 'session-list')
    return apiRequest(apiBaseUrl, '/api/sessions', undefined, state.token)
  if (request.operation === 'pairing-auto-resolve') {
    const result = await apiRequest(
      apiBaseUrl,
      '/api/pairing/auto-resolve',
      {
        controllerDeviceId: requiredString(payload, 'controllerDeviceId'),
        controlledDeviceId: requiredString(payload, 'controlledDeviceId'),
        sessionId: requiredString(payload, 'sessionId')
      },
      state.token
    )
    setRemoteControlAllowed(true)
    return result
  }
  if (request.operation === 'session-end') {
    const sessionID = requiredString(payload, 'sessionId')
    return apiRequest(
      apiBaseUrl,
      `/api/sessions/${encodeURIComponent(sessionID)}/end`,
      {},
      state.token
    )
  }
  if (request.operation === 'auto-approval-report') {
    const deviceID = requiredString(payload, 'deviceId')
    return apiRequest(
      apiBaseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/auto-approvals`,
      {
        sessionId: requiredString(payload, 'sessionId'),
        runId: requiredString(payload, 'runId'),
        toolName: requiredString(payload, 'toolName'),
        decision: requiredString(payload, 'decision')
      },
      state.token
    )
  }
  if (request.operation === 'device-task-publish') {
    const deviceID = requiredString(payload, 'deviceId')
    const task = payload.task
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw new Error('task must be an object')
    }
    // Progress is time-sensitive and tiny: a long timeout would only pile up
    // retries behind a network that is already failing.
    return apiRequest(
      apiBaseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/task`,
      task as Record<string, unknown>,
      state.token,
      undefined,
      8_000
    )
  }
  const deviceID = requiredString(payload, 'deviceId')
  if (request.operation === 'device-access-get') {
    const result = await apiRequest<RemoteAccessState>(
      apiBaseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/remote-access`,
      undefined,
      state.token
    )
    // The control plane is the source of truth: mirror what it reports so the
    // local approval chain and the settings control cannot drift from it.
    applyAccessMode(normalizeRemoteAccessMode(result.remoteAccessMode))
    return result
  }
  if (request.operation === 'device-access-set') {
    const rawMode = requiredString(payload, 'mode')
    if (rawMode !== 'none' && rawMode !== 'attended' && rawMode !== 'unattended') {
      throw new Error('mode must be none, attended or unattended')
    }
    const confirm = typeof payload.confirm === 'string' ? payload.confirm.trim() : ''
    const result = await apiRequest<RemoteAccessState>(
      apiBaseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/remote-access`,
      { mode: rawMode, ...(confirm ? { confirm } : {}) },
      state.token,
      undefined,
      30_000,
      'PUT'
    )
    applyAccessMode(normalizeRemoteAccessMode(result.remoteAccessMode))
    return result
  }
  if (request.operation === 'device-heartbeat') {
    const result = await apiRequest<{ device: Record<string, unknown> }>(
      apiBaseUrl,
      `/api/devices/${deviceID}/heartbeat`,
      {},
      state.token
    )
    // Heartbeat echoes the persisted mode, so a change made in the console
    // reaches this machine within one beacon.
    if (result.device && 'remoteAccessMode' in result.device) {
      applyAccessMode(normalizeRemoteAccessMode(result.device.remoteAccessMode))
    }
    return result
  }
  if (request.operation === 'device-signaling-token') {
    return apiRequest(apiBaseUrl, `/api/devices/${deviceID}/signaling-token`, {}, state.token)
  }
  if (request.operation === 'pairing-create') {
    const result = await apiRequest(
      apiBaseUrl,
      '/api/pairing/create',
      { deviceId: deviceID },
      state.token
    )
    // A pairing code is attended access by definition: somebody is at the
    // machine to read it. Never let the legacy path widen an existing mode.
    if (currentAccessMode() === 'none') applyAccessMode('attended')
    return result
  }
  if (request.operation === 'pairing-revoke') {
    // Revoking codes withdraws the pairing window, not the durable permission.
    // Downgrading the mode is an explicit action through device-access-set.
    return apiRequest(apiBaseUrl, '/api/pairing/revoke', { deviceId: deviceID }, state.token)
  }
  if (request.operation === 'pairing-resolve') {
    return apiRequest(
      apiBaseUrl,
      '/api/pairing/resolve',
      {
        code: requiredString(payload, 'code'),
        controllerDeviceId: deviceID,
        sessionId: requiredString(payload, 'sessionId')
      },
      state.token
    )
  }
  throw new Error('Unsupported remote account operation')
}

/**
 * Records one automatic approval on the control plane. Unattended access is a
 * privilege granted to nobody-in-particular, so every decision it makes is
 * attributed to the session and the run that caused it. Failure is logged by
 * the caller and never blocks the run: the local audit ring buffer still holds
 * the entry.
 */
export async function reportRemoteAutoApproval(input: {
  sessionId: string
  runId: string
  toolName: string
  decision: 'approved' | 'denied'
}): Promise<boolean> {
  const state = memoryState
  const deviceID = state?.device?.id
  if (!state?.token || typeof deviceID !== 'string' || !deviceID) return false
  try {
    await apiRequest(
      state.apiBaseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/auto-approvals`,
      { ...input },
      state.token
    )
    return true
  } catch {
    return false
  }
}

/**
 * Sends one task receipt back to the node that dispatched it.
 *
 * The receipt travels under `mesh.event.receive`, not `task.execute`: running a
 * task and reporting on it are different capabilities, and a dispatch ticket
 * must not be reusable as a receipt ticket. Best effort by design — a task that
 * ran locally did run, whether or not the peer can be reached.
 */
export async function reportMeshTaskReceipt(input: {
  targetNodeId: string
  sessionId: string
  taskId: string
  state: MeshTaskReceiptState
  sequence: number
  resultText?: string
}): Promise<boolean> {
  const state = memoryState
  const deviceID = state?.device?.id
  if (!state?.token || typeof deviceID !== 'string' || !deviceID) return false
  const subjectNodeId = `node-${deviceID}`
  if (!input.targetNodeId || input.targetNodeId === subjectNodeId) return false
  try {
    const ticket = (await invokeRemoteAccount({
      apiBaseUrl: state.apiBaseUrl,
      operation: 'mesh-capability-ticket',
      payload: {
        subjectNodeId,
        targetNodeId: input.targetNodeId,
        sessionId: input.sessionId,
        capabilities: ['mesh.event.receive']
      }
    })) as { ticket?: string }
    if (!ticket?.ticket) return false
    await invokeRemoteAccount({
      apiBaseUrl: state.apiBaseUrl,
      operation: 'mesh-event-publish',
      payload: {
        ticket: ticket.ticket,
        eventId: `event-${randomUUID()}`,
        subjectNodeId,
        targetNodeId: input.targetNodeId,
        sessionId: input.sessionId,
        sequence: input.sequence,
        type: `task.${input.state}`,
        payload: {
          task_id: input.taskId,
          task_state: input.state,
          ...(input.state === 'completed' && input.resultText
            ? { result_text: input.resultText }
            : {})
        }
      }
    })
    return true
  } catch {
    return false
  }
}

export async function handleRemoteOAuthCallback(callbackUrl: string): Promise<unknown> {
  if (!pendingOAuthState) throw new Error('No pending Ola authorization request')
  return invokeRemoteAccount({
    apiBaseUrl: pendingOAuthState.apiBaseUrl,
    operation: 'oauth-callback',
    payload: { callbackUrl }
  })
}

// This is deliberately main-only: account tokens and model tickets never cross IPC.
export async function openManagedModelRequest(input: {
  workspaceId: string
  resourceId: string
  sessionId: string
  endpoint: string
  body: Uint8Array
  contentType: string
  signal: AbortSignal
}): Promise<Response> {
  // This function is the last capability boundary before a short-lived
  // account ticket is attached. Do not rely on a renderer or future
  // TS runtime adapter to have already constrained the endpoint or payload.
  if (!MANAGED_MODEL_ENDPOINTS.has(input.endpoint))
    throw new Error('Unsupported Ola model endpoint')
  if (input.body.byteLength > 32 * 1024 * 1024)
    throw new Error('Ola model request exceeds the size limit')
  const state = await loadState()
  if (!state?.token || !state.device?.id)
    throw new Error('Sign in to Ola and register this device, or select a local model.')
  const baseUrl = validateBaseUrl(state.apiBaseUrl)
  const signal = AbortSignal.any([
    input.signal,
    modelAuthorization.signal,
    AbortSignal.timeout(10 * 60_000)
  ])
  const ticketResponse = await fetch(`${baseUrl}/api/account/model-access-ticket`, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${state.token}` },
    body: JSON.stringify({
      workspaceId: input.workspaceId,
      resourceId: input.resourceId,
      sessionId: input.sessionId,
      deviceId: state.device.id
    })
  })
  if (!ticketResponse.ok)
    throw new Error(
      `Ola model authorization unavailable (${ticketResponse.status}). Refresh your workspace or select a local model.`
    )
  const ticket = (await ticketResponse.json()) as { ticket?: unknown }
  if (typeof ticket.ticket !== 'string' || !ticket.ticket || ticket.ticket.length > 16384)
    throw new Error('Ola returned an invalid model ticket')
  signal.throwIfAborted()
  const response = await fetch(`${baseUrl}/v1/${input.endpoint}`, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'content-type': input.contentType, authorization: `Bearer ${ticket.ticket}` },
    body: Buffer.from(input.body)
  })
  if (!response.ok) {
    const bodyText = await readBoundedErrorBody(response, 8 * 1024)
    const parsed = parseManagedGatewayErrorBody(bodyText)
    const friendly = formatManagedGatewayError(response.status, parsed.code, parsed.message)
    throw new ManagedModelGatewayError(friendly, response.status, parsed.code)
  }
  return response
}

export class ManagedModelGatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message)
    this.name = 'ManagedModelGatewayError'
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeAccountUsage(raw: Record<string, unknown>): AccountUsageSummary {
  const used = Math.max(0, finiteNumber(raw.used) ?? 0)
  const limit = Math.max(0, finiteNumber(raw.limit) ?? 0)
  const remaining = Math.max(0, finiteNumber(raw.remaining) ?? Math.max(0, limit - used))
  const bonusRemaining = Math.max(0, finiteNumber(raw.bonusRemaining) ?? 0)
  const overrideRaw = finiteNumber(raw.monthlyLimitOverride)
  const period = typeof raw.period === 'string' && raw.period.trim() ? raw.period.trim() : undefined
  const scope = typeof raw.scope === 'string' && raw.scope.trim() ? raw.scope.trim() : undefined
  const unlimited = raw.unlimited === true
  return {
    ...(period ? { period } : {}),
    ...(scope ? { scope } : {}),
    used,
    limit,
    remaining,
    bonusRemaining,
    monthlyLimitOverride: overrideRaw !== null ? overrideRaw : null,
    unlimited
  }
}

async function readBoundedErrorBody(response: Response, maxBytes: number): Promise<string> {
  const body = response.body
  if (!body) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value) break
      const remaining = maxBytes - total
      if (value.byteLength <= remaining) {
        chunks.push(value)
        total += value.byteLength
      } else {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        break
      }
    }
  } catch {
    // Ignore stream errors while reading an error response body.
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

function parseManagedGatewayErrorBody(text: string): { code?: string; message?: string } {
  if (!text) return {}
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    let code = typeof parsed.code === 'string' ? parsed.code.trim() : undefined
    let message = typeof parsed.message === 'string' ? parsed.message.trim() : undefined
    const errField = parsed.error
    if (typeof errField === 'string' && errField.trim()) {
      if (!message) message = errField.trim()
    } else if (errField && typeof errField === 'object' && !Array.isArray(errField)) {
      const nested = errField as Record<string, unknown>
      if (!code && typeof nested.code === 'string' && nested.code.trim()) {
        code = nested.code.trim()
      }
      if (!message && typeof nested.message === 'string' && nested.message.trim()) {
        message = nested.message.trim()
      }
    }
    return { code, message }
  } catch {
    return { message: text.length <= 240 && !/^[{[<]/.test(text) ? text : undefined }
  }
}

function formatManagedGatewayError(status: number, code?: string, message?: string): string {
  const normalizedCode = (code ?? '').toLowerCase()
  const normalizedMessage = (message ?? '').toLowerCase()
  if (status === 429) {
    if (
      normalizedCode === 'quota_exhausted' ||
      normalizedMessage.includes('monthly model request allowance is exhausted')
    ) {
      return '本月平台模型免费额度已用完，请联系管理员追加额度或切换为个人 API Key。'
    }
    if (
      normalizedCode === 'rate_limit_exceeded' ||
      normalizedCode === 'concurrency_limit_exceeded'
    ) {
      return '请求过于频繁，请稍后再试。'
    }
    return '当前平台模型请求受限，请稍后再试或切换为个人 API Key。'
  }
  if (status === 403 && normalizedCode === 'email_verification_required') {
    return '请先完成邮箱验证后再使用平台默认模型。'
  }
  if (status === 403 && normalizedCode === 'account_not_approved') {
    return '当前账号尚未通过审核，暂时无法使用平台默认模型。'
  }
  if (status === 400 && normalizedCode === 'request_too_large') {
    return '当前对话内容或附件超出单次请求上限，请精简后重试。'
  }
  if (message) {
    return `${message} (${status})`
  }
  return `Ola model unavailable (${status}). Refresh your workspace or select a local model.`
}

/** Main-only public metadata lookup; it never returns account credentials or tickets. */
export async function loadManagedModelResources(workspaceId: string): Promise<unknown[]> {
  if (!workspaceId || workspaceId.length > 1024) throw new Error('Invalid Ola workspace')
  const state = await loadState()
  if (!state?.token) throw new Error('Sign in to Ola and select a local model.')
  const directory = publicModelDirectory(
    await apiRequest(
      validateBaseUrl(state.apiBaseUrl),
      `/api/account/workspaces/${encodeURIComponent(workspaceId)}/model-resources`,
      undefined,
      state.token
    )
  )
  return directory.resources
}

/** Main-only workspace authorization directory for runtime hosts. */
export async function loadManagedWorkspaceIds(): Promise<Set<string>> {
  const state = await loadState()
  if (!state?.token) return new Set()
  const directory = await fetchWorkspaceDirectory(state)
  return new Set(directory.workspaces.map((workspace) => workspace.id))
}

/** Resolve the authenticated, offline-capable identity used by v2 workspace sync. */
export async function loadWorkspaceSyncScope(workspaceId: string): Promise<WorkspaceSyncScope> {
  if (!workspaceId || workspaceId.length > 1024) throw new Error('Invalid Ola workspace')
  const state = await loadState()
  if (!state?.token || typeof state.account.id !== 'string' || !state.account.id)
    throw new Error('Remote login is required for workspace sync')
  if (workspaceId === 'local-personal') {
    return { accountId: state.account.id, apiBaseUrl: state.apiBaseUrl, workspaceId }
  }
  const directory = await offlineCapableWorkspaceDirectory(state)
  if (!directory.workspaces.some((workspace) => workspace.id === workspaceId))
    throw new Error('SYNC_WORKSPACE_UNAVAILABLE')
  return { accountId: state.account.id, apiBaseUrl: state.apiBaseUrl, workspaceId }
}

/** Local-only workspace data may use a recent encrypted, account-bound directory while offline. */
export async function loadOfflineWorkspaceIds(): Promise<Set<string>> {
  const state = await loadState()
  if (!state?.token) return new Set()
  const directory = await offlineCapableWorkspaceDirectory(state)
  const ids = new Set(directory.workspaces.map((workspace) => workspace.id))
  await notifyWorkspaceDirectoryChanged(ids)
  return ids
}

/** Main-only timestamp for proactively expiring offline team authorization. */
export async function loadOfflineWorkspaceExpiresAt(): Promise<number | null> {
  const state = await loadState()
  if (!state?.token) return null
  return cachedWorkspaceExpiresAt(state.account.id, state.apiBaseUrl, state.workspaceDirectoryCache)
}

/**
 * Publishes redacted desktop agent session summaries to the control-plane
 * multi-device directory (T16/T17). Requires an authenticated device token.
 */
export async function publishNodeAgentSessions(
  nodeId: string,
  payload: {
    revision: number
    ttlSeconds: number
    sessions: Array<Record<string, unknown>>
    deletedSessionIds: string[]
  }
): Promise<boolean> {
  const state = await loadState()
  const deviceID = state?.device?.id
  if (!state?.token || typeof deviceID !== 'string' || !deviceID) return false
  if (nodeId !== `node-${deviceID}`) return false
  try {
    const baseUrl = validateBaseUrl(state.apiBaseUrl)
    const deviceToken = await apiRequest<{ token: string }>(
      baseUrl,
      `/api/devices/${encodeURIComponent(deviceID)}/signaling-token`,
      {},
      state.token
    )
    await apiRequest(
      baseUrl,
      `/api/mesh/v1/nodes/${encodeURIComponent(nodeId)}/agent-sessions`,
      payload as unknown as Record<string, unknown>,
      state.token,
      deviceToken.token,
      8_000,
      'PUT'
    )
    return true
  } catch {
    return false
  }
}

export function getCachedControlPlanePublicKey(): string | null {
  return cachedControlPlanePublicKey
}

export async function ensureControlPlanePublicKey(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh && cachedControlPlanePublicKey) {
    return cachedControlPlanePublicKey
  }
  if (!forceRefresh && controlPlanePublicKeyInFlight) {
    return controlPlanePublicKeyInFlight
  }
  const state = memoryState ?? (await loadState().catch(() => null))
  if (!state?.apiBaseUrl) return cachedControlPlanePublicKey
  let baseUrl: string
  try {
    baseUrl = validateBaseUrl(state.apiBaseUrl)
  } catch {
    return cachedControlPlanePublicKey
  }
  const pending = apiRequest<{ publicKey?: string }>(
    baseUrl,
    '/api/mesh/v1/control-plane-key',
    undefined,
    undefined,
    undefined,
    5_000
  )
    .then((keyResponse) => {
      const nextKey = typeof keyResponse?.publicKey === 'string' ? keyResponse.publicKey.trim() : ''
      if (nextKey && memoryState === state) {
        cachedControlPlanePublicKey = nextKey
      }
      return cachedControlPlanePublicKey
    })
    .catch(() => cachedControlPlanePublicKey)
    .finally(() => {
      if (controlPlanePublicKeyInFlight === pending) {
        controlPlanePublicKeyInFlight = null
      }
    })
  controlPlanePublicKeyInFlight = pending
  return pending
}

export function getActiveRemoteNodeId(): string {
  const deviceId = memoryState?.device?.id
  return typeof deviceId === 'string' && deviceId.trim()
    ? `node-${deviceId.trim()}`
    : 'node-desktop-local'
}

export function getRemoteApiBaseUrl(): string {
  const configured = memoryState?.apiBaseUrl?.trim()
  if (configured) {
    return migrateLegacyRemoteApiBaseUrl(configured).replace(/\/+$/, '')
  }
  return DEFAULT_REMOTE_ACCOUNT_API_BASE_URL
}

export async function acknowledgeRemoteAgentNotification(notificationId: string): Promise<boolean> {
  const state = memoryState
  if (!state?.token) return false
  try {
    const baseUrl = validateBaseUrl(state.apiBaseUrl)
    await apiRequest(
      baseUrl,
      `/api/mesh/v1/agent-notifications/${encodeURIComponent(notificationId)}/ack`,
      {},
      state.token,
      undefined,
      5_000,
      'POST'
    )
    return true
  } catch {
    return false
  }
}

export interface PublishRemoteAgentNotificationInput {
  notificationId?: string
  nodeId?: string
  sessionId?: string
  taskId?: string
  approvalId?: string
  eventType: 'approval.pending' | 'run.completed' | 'run.failed' | 'task.completed' | 'task.failed'
  expiresAt?: string
}

export interface PublishRemoteAgentNotificationResult {
  ok: boolean
  retryable?: boolean
  status?: number
}

/**
 * Publishes a strictly redacted remote agent notification to the control plane
 * (`POST /api/mesh/v1/agent-notifications`). Never sends prompts, outputs, or paths.
 */
export async function publishRemoteAgentNotification(
  input: PublishRemoteAgentNotificationInput
): Promise<PublishRemoteAgentNotificationResult> {
  const state = memoryState ?? (await loadState().catch(() => null))
  const deviceID = state?.device?.id
  if (!state?.token || typeof deviceID !== 'string' || !deviceID.trim()) {
    return { ok: false, retryable: false }
  }

  const expectedNodeId = `node-${deviceID.trim()}`
  const nodeId = input.nodeId?.trim() || expectedNodeId
  if (nodeId !== expectedNodeId) {
    return { ok: false, retryable: false }
  }

  const body: Record<string, unknown> = {
    nodeId,
    eventType: input.eventType
  }
  if (input.notificationId?.trim()) body.notificationId = input.notificationId.trim()
  if (input.sessionId?.trim()) body.sessionId = input.sessionId.trim()
  if (input.taskId?.trim()) body.taskId = input.taskId.trim()
  if (input.approvalId?.trim()) body.approvalId = input.approvalId.trim()
  if (input.expiresAt?.trim()) body.expiresAt = input.expiresAt.trim()

  try {
    const baseUrl = validateBaseUrl(state.apiBaseUrl)
    const deviceToken = await apiRequest<{ token: string }>(
      baseUrl,
      `/api/devices/${encodeURIComponent(deviceID.trim())}/signaling-token`,
      {},
      state.token,
      undefined,
      5_000,
      'POST'
    )
    await apiRequest(
      baseUrl,
      '/api/mesh/v1/agent-notifications',
      body,
      state.token,
      deviceToken.token,
      8_000,
      'POST'
    )
    return { ok: true }
  } catch (error) {
    if (error instanceof RemoteApiError) {
      const retryable = error.status >= 500 || error.status === 429 || error.status === 408
      return { ok: false, retryable, status: error.status }
    }
    return { ok: false, retryable: true }
  }
}

export interface RemoteAccountSyncAuthContext {
  baseUrl: string
  accessToken: string
  deviceToken?: string
  accountId: string
  deviceId: string
}

/**
 * Resolves authenticated account + device credentials for Account Sync and Cron Lease APIs.
 * Returns null when the user is signed out or the device is not registered.
 */
export async function getAccountSyncAuthContext(): Promise<RemoteAccountSyncAuthContext | null> {
  const state = memoryState ?? (await loadState().catch(() => null))
  const accountId = typeof state?.account?.id === 'string' ? state.account.id.trim() : ''
  const deviceId = typeof state?.device?.id === 'string' ? state.device.id.trim() : ''
  if (!state?.token || !accountId || !deviceId) {
    return null
  }
  const baseUrl = validateBaseUrl(state.apiBaseUrl)
  let deviceToken: string | undefined
  try {
    const res = await apiRequest<{ token?: string }>(
      baseUrl,
      `/api/devices/${encodeURIComponent(deviceId)}/signaling-token`,
      {},
      state.token,
      undefined,
      5_000,
      'POST'
    )
    if (typeof res?.token === 'string' && res.token.trim()) {
      deviceToken = res.token.trim()
    }
  } catch {
    // Allow offline callers to handle missing deviceToken cleanly.
  }
  return {
    baseUrl,
    accessToken: state.token,
    deviceToken,
    accountId,
    deviceId
  }
}

/**
 * Authenticated JSON request helper for `/api/sync/v1/*` endpoints (including Cron Leases).
 */
export async function requestAccountSyncApi<T = Record<string, unknown>>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: Record<string, unknown>
): Promise<T> {
  const auth = await getAccountSyncAuthContext()
  if (!auth) {
    throw new RemoteApiError('Account sync requires an authenticated device session', 401)
  }
  return await apiRequest<T>(
    auth.baseUrl,
    path,
    body,
    auth.accessToken,
    auth.deviceToken,
    10_000,
    method
  )
}
