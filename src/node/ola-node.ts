/**
 * WP-4.4: Headless Linux/Server `ola-node` Entrypoint & Runtime Loop (zero Electron imports).
 *
 * Usage:
 *   node dist/node/ola-node.js \
 *     --node-id <id> \
 *     --device-id <uuid> \
 *     --api-url https://lbxai.cn \
 *     --token <account_jwt> \
 *     --device-token <device_jwt> \
 *     --data-dir ~/.ola-node \
 *     --workspace /srv/repo \
 *     [--print-capabilities]
 */

import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { HeadlessNodeCoordinator } from './node-coordinator'
import { assertStrictKeyFilePermissions, loadNodeCredential } from './node-secret-loader'
import type { MeshRedactedCapabilityTag } from '../main/remote/mesh-capability-tags'

export interface OlaNodeCliOptions {
  nodeId: string
  deviceId?: string
  apiUrl?: string
  accessToken?: string
  deviceToken?: string
  dataDir: string
  workspacePaths: string[]
  heartbeatIntervalMs: number
  reconnectBaseDelayMs: number
  reconnectMaxDelayMs: number
  runtimeVersion: string
  printCapabilities: boolean
}

export interface NodeIdentityKeypair {
  publicKey: string
  privateKey: string
}

export interface OlaNodeWebSocketLike {
  readyState: number
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data?: unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: { code?: number; reason?: string }) => void) | null
  send(data: string): void
  close(code?: number, reason?: string): void
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>
export type WebSocketFactory = (url: string) => OlaNodeWebSocketLike

export interface OlaNodeRuntimeOptions extends OlaNodeCliOptions {
  fetchImpl?: FetchLike
  webSocketFactory?: WebSocketFactory
  onSignalingMessage?: (payload: unknown) => void
  logger?: Pick<Console, 'info' | 'warn' | 'error'>
}

export function parseOlaNodeArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env
): OlaNodeCliOptions {
  let nodeId = env.OLA_NODE_ID || `ola-node-${os.hostname()}`
  let deviceId = env.OLA_DEVICE_ID || undefined
  let apiUrl = env.OLA_API_URL || undefined
  let cliAccessToken: string | undefined
  let cliDeviceToken: string | undefined
  let tokenFile: string | undefined
  let deviceTokenFile: string | undefined
  let dataDir = env.OLA_NODE_DATA_DIR || path.join(os.homedir(), '.ola-node')
  const workspacePaths: string[] = []
  let heartbeatIntervalMs = 30_000
  let reconnectBaseDelayMs = 1_000
  let reconnectMaxDelayMs = 30_000
  let runtimeVersion = env.OLA_NODE_VERSION || '0.4.0'
  let printCapabilities = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--node-id' && argv[i + 1]) {
      nodeId = argv[++i]
    } else if (arg === '--device-id' && argv[i + 1]) {
      deviceId = argv[++i]
    } else if (arg === '--api-url' && argv[i + 1]) {
      apiUrl = argv[++i]
    } else if (arg === '--token' && argv[i + 1]) {
      cliAccessToken = argv[++i]
    } else if (arg === '--token-file' && argv[i + 1]) {
      tokenFile = argv[++i]
    } else if (arg === '--device-token' && argv[i + 1]) {
      cliDeviceToken = argv[++i]
    } else if (arg === '--device-token-file' && argv[i + 1]) {
      deviceTokenFile = argv[++i]
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i]
    } else if (arg === '--workspace' && argv[i + 1]) {
      workspacePaths.push(argv[++i])
    } else if (arg === '--heartbeat-ms' && argv[i + 1]) {
      const parsed = Number(argv[++i])
      if (Number.isFinite(parsed) && parsed >= 1_000) heartbeatIntervalMs = Math.floor(parsed)
    } else if (arg === '--reconnect-ms' && argv[i + 1]) {
      const parsed = Number(argv[++i])
      if (Number.isFinite(parsed) && parsed >= 100) reconnectBaseDelayMs = Math.floor(parsed)
    } else if (arg === '--runtime-version' && argv[i + 1]) {
      runtimeVersion = argv[++i]
    } else if (arg === '--print-capabilities') {
      printCapabilities = true
    }
  }

  const accessToken = loadNodeCredential(
    {
      credentialName: 'ola-access-token',
      envVar: 'OLA_ACCESS_TOKEN',
      filePath: tokenFile,
      cliValue: cliAccessToken
    },
    env
  ).value
  const deviceToken = loadNodeCredential(
    {
      credentialName: 'ola-device-token',
      envVar: 'OLA_DEVICE_TOKEN',
      filePath: deviceTokenFile,
      cliValue: cliDeviceToken
    },
    env
  ).value

  return {
    nodeId,
    deviceId,
    apiUrl,
    accessToken,
    deviceToken,
    dataDir,
    workspacePaths,
    heartbeatIntervalMs,
    reconnectBaseDelayMs,
    reconnectMaxDelayMs,
    runtimeVersion,
    printCapabilities
  }
}

export function loadOrCreateNodeIdentity(dataDir: string): NodeIdentityKeypair {
  const identityPath = path.join(dataDir, 'node-identity.json')
  if (fs.existsSync(identityPath)) {
    // WP-SEC-5: Refuse startup if identity key file has overly broad permissions (non-0600).
    assertStrictKeyFilePermissions(identityPath)
    try {
      const parsed = JSON.parse(fs.readFileSync(identityPath, 'utf8')) as Partial<NodeIdentityKeypair>
      if (typeof parsed.publicKey === 'string' && typeof parsed.privateKey === 'string') {
        return { publicKey: parsed.publicKey, privateKey: parsed.privateKey }
      }
    } catch {
      // Fall through to regenerate identity if JSON is corrupted.
    }
  }

  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  // Ed25519 SPKI DER is 44 bytes: 12-byte header + 32-byte raw public key.
  const rawPublicKey = spkiDer.subarray(spkiDer.length - 32).toString('base64url')
  const pkcs8PrivateKey = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url')
  const identity: NodeIdentityKeypair = {
    publicKey: rawPublicKey,
    privateKey: pkcs8PrivateKey
  }
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(identityPath, `${JSON.stringify(identity, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  })
  if (process.platform !== 'win32') {
    fs.chmodSync(identityPath, 0o600)
  }
  return identity
}

function normalizeMeshPlatform(platform: NodeJS.Platform): 'linux' | 'macos' | 'windows' {
  if (platform === 'darwin') return 'macos'
  if (platform === 'win32') return 'windows'
  return 'linux'
}

export function buildNodeMeshCapabilities(
  tags: readonly MeshRedactedCapabilityTag[]
): Array<{ id: string; risk: 'low' | 'medium' | 'high' }> {
  const base: Array<{ id: string; risk: 'low' | 'medium' | 'high' }> = [
    { id: 'mesh.event.receive', risk: 'low' },
    { id: 'system.info', risk: 'low' },
    { id: 'task.execute', risk: 'medium' },
    { id: 'acp.attach', risk: 'medium' },
    { id: 'workspace.read', risk: 'low' },
    { id: 'agent.discovery', risk: 'low' }
  ]
  const seen = new Set(base.map((c) => c.id))
  for (const tag of tags) {
    if (!seen.has(tag)) {
      base.push({ id: tag, risk: 'low' })
      seen.add(tag)
    }
  }
  return base
}

function toWebSocketBaseUrl(apiUrl: string): string {
  const trimmed = apiUrl.replace(/\/+$/, '')
  if (trimmed.startsWith('https://')) return `wss://${trimmed.slice('https://'.length)}`
  if (trimmed.startsWith('http://')) return `ws://${trimmed.slice('http://'.length)}`
  return trimmed
}

export class OlaNodeRuntime {
  readonly coordinator: HeadlessNodeCoordinator
  readonly identity: NodeIdentityKeypair
  private readonly options: OlaNodeRuntimeOptions
  private readonly fetchImpl: FetchLike
  private readonly webSocketFactory?: WebSocketFactory
  private readonly logger: Pick<Console, 'info' | 'warn' | 'error'>

  private registeredNodeId: string
  private activeDeviceToken?: string
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private socket: OlaNodeWebSocketLike | null = null
  private reconnectAttempt = 0
  private stopped = false
  private signalCleanup: (() => void) | null = null

  constructor(options: OlaNodeRuntimeOptions) {
    this.options = options
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init))
    this.webSocketFactory =
      options.webSocketFactory ??
      (typeof globalThis.WebSocket === 'function'
        ? (url: string) => new globalThis.WebSocket(url) as unknown as OlaNodeWebSocketLike
        : undefined)
    this.logger = options.logger ?? console

    this.coordinator = new HeadlessNodeCoordinator({
      nodeId: options.nodeId,
      dataDir: options.dataDir,
      workspacePaths: options.workspacePaths
    })
    this.identity = loadOrCreateNodeIdentity(options.dataDir)
    this.registeredNodeId = options.deviceId ? `node-${options.deviceId}` : options.nodeId
    this.activeDeviceToken = options.deviceToken
  }

  get nodeId(): string {
    return this.registeredNodeId
  }

  get isStopped(): boolean {
    return this.stopped
  }

  private async resolveDeviceToken(): Promise<string | undefined> {
    if (this.activeDeviceToken) return this.activeDeviceToken
    if (!this.options.apiUrl || !this.options.accessToken || !this.options.deviceId) {
      return undefined
    }
    const baseUrl = this.options.apiUrl.replace(/\/+$/, '')
    const res = await this.fetchImpl(
      `${baseUrl}/api/devices/${encodeURIComponent(this.options.deviceId)}/signaling-token`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.options.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: '{}'
      }
    )
    if (!res.ok) {
      throw new Error(`Failed to obtain device signaling token (${res.status})`)
    }
    const parsed = (await res.json()) as { token?: string }
    if (parsed.token) {
      this.activeDeviceToken = parsed.token
    }
    return this.activeDeviceToken
  }

  async registerNode(): Promise<{ nodeId: string; registered: boolean }> {
    if (!this.options.apiUrl || !this.options.accessToken || !this.options.deviceId) {
      return { nodeId: this.registeredNodeId, registered: false }
    }
    const baseUrl = this.options.apiUrl.replace(/\/+$/, '')
    const deviceToken = await this.resolveDeviceToken()
    const registration = {
      deviceId: this.options.deviceId,
      platform: normalizeMeshPlatform(process.platform),
      runtime: 'ola-node',
      runtimeVersion: this.options.runtimeVersion,
      publicKey: this.identity.publicKey,
      capabilities: buildNodeMeshCapabilities(this.coordinator.capabilities.tags)
    }
    const digest = createHash('sha256').update(JSON.stringify(registration)).digest()
    const proof = sign(
      null,
      digest,
      createPrivateKey({
        key: Buffer.from(this.identity.privateKey, 'base64url'),
        format: 'der',
        type: 'pkcs8'
      })
    ).toString('base64url')

    const res = await this.fetchImpl(`${baseUrl}/api/mesh/v1/nodes/register`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.accessToken}`,
        'Content-Type': 'application/json',
        ...(deviceToken ? { 'X-Ola-Device-Token': deviceToken } : {})
      },
      body: JSON.stringify({ ...registration, proof })
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Node registration failed (${res.status}): ${text.slice(0, 200)}`)
    }
    const data = (await res.json()) as { node?: { nodeId?: string } }
    if (data.node?.nodeId) {
      this.registeredNodeId = data.node.nodeId
    }
    return { nodeId: this.registeredNodeId, registered: true }
  }

  async sendHeartbeat(): Promise<boolean> {
    if (this.stopped || !this.options.apiUrl || !this.options.accessToken) return false
    const baseUrl = this.options.apiUrl.replace(/\/+$/, '')
    try {
      const res = await this.fetchImpl(
        `${baseUrl}/api/mesh/v1/nodes/${encodeURIComponent(this.registeredNodeId)}/heartbeat`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.options.accessToken}`,
            'Content-Type': 'application/json'
          },
          body: '{}'
        }
      )
      return res.ok
    } catch (error) {
      this.logger.warn('[ola-node] Heartbeat failed:', error)
      return false
    }
  }

  private startHeartbeatLoop(): void {
    if (this.heartbeatTimer || !this.options.apiUrl || !this.options.accessToken) return
    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeat()
    }, this.options.heartbeatIntervalMs)
    if (typeof this.heartbeatTimer.unref === 'function') this.heartbeatTimer.unref()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return
    const delay = Math.min(
      this.options.reconnectMaxDelayMs,
      this.options.reconnectBaseDelayMs * Math.pow(2, Math.min(this.reconnectAttempt, 6))
    )
    this.reconnectAttempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.stopped) {
        void this.connectSignaling()
      }
    }, delay)
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref()
  }

  async connectSignaling(): Promise<boolean> {
    if (
      this.stopped ||
      !this.options.apiUrl ||
      !this.options.deviceId ||
      !this.webSocketFactory
    ) {
      return false
    }
    let token: string | undefined
    try {
      token = await this.resolveDeviceToken()
    } catch (error) {
      this.logger.warn('[ola-node] Failed to fetch signaling token:', error)
      this.scheduleReconnect()
      return false
    }
    if (!token) return false

    const wsBase = toWebSocketBaseUrl(this.options.apiUrl)
    const query = new URLSearchParams({
      token,
      deviceId: this.options.deviceId,
      nodeId: this.registeredNodeId
    }).toString()
    const ws = this.webSocketFactory(`${wsBase}/ws/signaling?${query}`)
    this.socket = ws

    ws.onopen = () => {
      this.reconnectAttempt = 0
      this.logger.info(`[ola-node] Connected to signaling as ${this.registeredNodeId}`)
    }
    ws.onmessage = (ev) => {
      if (!this.options.onSignalingMessage) return
      try {
        const payload =
          typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data
        this.options.onSignalingMessage(payload)
      } catch {
        this.options.onSignalingMessage(ev.data)
      }
    }
    ws.onerror = (err) => {
      this.logger.warn('[ola-node] Signaling error:', err)
    }
    ws.onclose = () => {
      if (this.socket === ws) {
        this.socket = null
      }
      if (!this.stopped) {
        this.scheduleReconnect()
      }
    }
    return true
  }

  async start(): Promise<void> {
    this.stopped = false
    if (this.options.apiUrl && this.options.accessToken && this.options.deviceId) {
      await this.registerNode()
      await this.sendHeartbeat()
      this.startHeartbeatLoop()
      await this.connectSignaling()
    }
  }

  installSignalHandlers(proc: NodeJS.Process = process): void {
    if (this.signalCleanup) return
    const onSignal = (): void => {
      void this.stop()
    }
    proc.on('SIGINT', onSignal)
    proc.on('SIGTERM', onSignal)
    this.signalCleanup = () => {
      proc.off('SIGINT', onSignal)
      proc.off('SIGTERM', onSignal)
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.socket) {
      try {
        this.socket.close(1000, 'ola-node shutdown')
      } catch {
        // Ignore close errors during shutdown.
      }
      this.socket = null
    }
    if (this.signalCleanup) {
      this.signalCleanup()
      this.signalCleanup = null
    }
  }
}

export function startOlaNode(argv: readonly string[] = process.argv.slice(2)): HeadlessNodeCoordinator {
  const opts = parseOlaNodeArgs(argv)
  const coordinator = new HeadlessNodeCoordinator({
    nodeId: opts.nodeId,
    dataDir: opts.dataDir,
    workspacePaths: opts.workspacePaths
  })

  if (opts.printCapabilities) {
    process.stdout.write(`${JSON.stringify(coordinator.capabilities, null, 2)}\n`)
  }
  return coordinator
}

export async function runOlaNodeCli(
  argv: readonly string[] = process.argv.slice(2)
): Promise<OlaNodeRuntime> {
  const opts = parseOlaNodeArgs(argv)
  const runtime = new OlaNodeRuntime(opts)
  if (opts.printCapabilities) {
    process.stdout.write(`${JSON.stringify(runtime.coordinator.capabilities, null, 2)}\n`)
    return runtime
  }
  runtime.installSignalHandlers(process)
  await runtime.start()
  return runtime
}

function isDirectCliInvocation(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href
  } catch {
    return false
  }
}

if (isDirectCliInvocation()) {
  void runOlaNodeCli(process.argv.slice(2)).catch((error) => {
    console.error('[ola-node] Fatal startup error:', error)
    process.exitCode = 1
  })
}
