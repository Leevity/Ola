import * as fs from 'fs'
import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import {
  currentSshWorkspaceId,
  getOpenSshHostConfig,
  getSshConnection,
  type OpenSshHostConfig,
  type SshConfigConnection,
  type SshConfigGroup,
  withSshWorkspace
} from './ssh-config'

export interface ResolvedJumpTarget {
  source: 'alias' | 'connectionId' | 'string'
  label: string
  connection: SshConfigConnection
}

export interface LayeredSshError {
  stage: 'jump_connect' | 'jump_auth' | 'target_connect' | 'target_auth' | 'config'
  message: string
  cause?: unknown
}

export interface SshGroupRow {
  id: string
  name: string
  sort_order: number
  created_at: number
  updated_at: number
}

export interface SshConnectionRow {
  id: string
  group_id: string | null
  name: string
  host: string
  port: number
  username: string
  auth_type: string
  private_key_path: string | null
  startup_command: string | null
  default_directory: string | null
  proxy_jump: string | null
  keep_alive_interval: number
  sort_order: number
  last_connected_at: number | null
  created_at: number
  updated_at: number
}

export function toGroupRow(group: SshConfigGroup): SshGroupRow {
  return {
    id: group.id,
    name: group.name,
    sort_order: group.sortOrder,
    created_at: group.createdAt,
    updated_at: group.updatedAt
  }
}

export function toConnectionRow(connection: SshConfigConnection): SshConnectionRow {
  return {
    id: connection.id,
    group_id: connection.groupId,
    name: connection.name,
    host: connection.host,
    port: connection.port,
    username: connection.username,
    auth_type: connection.authType,
    private_key_path: connection.privateKeyPath,
    startup_command: connection.startupCommand,
    default_directory: connection.defaultDirectory,
    proxy_jump: connection.proxyJump,
    keep_alive_interval: connection.keepAliveInterval,
    sort_order: connection.sortOrder,
    last_connected_at: connection.lastConnectedAt,
    created_at: connection.createdAt,
    updated_at: connection.updatedAt
  }
}

export function buildConnectConfig(connection: SshConfigConnection): ConnectConfig {
  if (!connection) throw new Error('Connection not found')

  const config: ConnectConfig = {
    host: connection.host,
    port: connection.port,
    username: connection.username,
    keepaliveInterval: (connection.keepAliveInterval ?? 60) * 1000,
    keepaliveCountMax: 3,
    readyTimeout: 30000
  }

  if (connection.authType === 'password') {
    if (!connection.password) {
      throw new Error('Password is required for password authentication')
    }
    config.password = connection.password
  } else if (connection.authType === 'privateKey') {
    if (!connection.privateKeyPath) {
      throw new Error('Private key path is required for private key authentication')
    }
    try {
      config.privateKey = fs.readFileSync(connection.privateKeyPath, 'utf-8')
    } catch (err) {
      throw new Error(`Failed to read private key: ${err}`)
    }
    if (connection.passphrase) {
      config.passphrase = connection.passphrase
    }
  } else if (connection.authType === 'agent') {
    config.agent =
      process.platform === 'win32'
        ? '\\\\.\\pipe\\openssh-ssh-agent'
        : process.env.SSH_AUTH_SOCK || undefined
  } else {
    throw new Error(`Unsupported authentication type: ${connection.authType}`)
  }

  return config
}

export function toLayeredError(
  stage: LayeredSshError['stage'],
  message: string,
  cause?: unknown
): LayeredSshError {
  return { stage, message, cause }
}

export function isAuthFailureMessage(message: string): boolean {
  return message.includes('All configured authentication methods failed')
}

export function formatLayeredError(
  err: unknown,
  fallbackAuthType?: SshConfigConnection['authType']
): string {
  if (err && typeof err === 'object' && 'stage' in err && 'message' in err) {
    const layered = err as LayeredSshError
    const raw = layered.message || ''
    if (layered.stage === 'jump_auth') {
      return `Jump host authentication failed: ${raw}`
    }
    if (layered.stage === 'jump_connect') {
      return `Jump host connection failed: ${raw}`
    }
    if (layered.stage === 'target_auth') {
      if (fallbackAuthType === 'password')
        return 'Target host password authentication failed, please check your password.'
      if (fallbackAuthType === 'privateKey')
        return 'Target host private key authentication failed, please check key or passphrase.'
      if (fallbackAuthType === 'agent')
        return 'Target host SSH Agent authentication failed, please check Agent status.'
      return `Target host authentication failed: ${raw}`
    }
    if (layered.stage === 'target_connect') {
      return `Target host connection failed: ${raw}`
    }
    return raw
  }

  const message = err instanceof Error ? err.message : String(err)
  if (message.includes('ECONNREFUSED')) return 'Connection refused, please check host and port.'
  if (message.includes('ETIMEDOUT') || message.includes('timeout'))
    return 'Connection timed out, please check network reachability.'
  if (message.includes('ENOTFOUND') || message.includes('getaddrinfo'))
    return 'Host not resolvable, please check hostname or IP.'
  if (isAuthFailureMessage(message)) {
    if (fallbackAuthType === 'password')
      return 'Password authentication failed, please check password.'
    if (fallbackAuthType === 'privateKey')
      return 'Private key authentication failed, please check key file and passphrase.'
    if (fallbackAuthType === 'agent')
      return 'SSH Agent authentication failed, please check Agent availability.'
  }
  return message
}

export function createDerivedConnection(
  base: SshConfigConnection,
  patch: Partial<SshConfigConnection>
): SshConfigConnection {
  return {
    ...base,
    ...patch,
    id: patch.id ?? base.id,
    name: patch.name ?? base.name,
    host: patch.host ?? base.host,
    port: patch.port ?? base.port,
    username: patch.username ?? base.username,
    authType: patch.authType ?? base.authType,
    password: patch.password ?? base.password,
    privateKeyPath: patch.privateKeyPath ?? base.privateKeyPath,
    passphrase: patch.passphrase ?? base.passphrase,
    keepAliveInterval: patch.keepAliveInterval ?? base.keepAliveInterval,
    proxyJump: patch.proxyJump ?? base.proxyJump
  }
}

export function parseOpenSshJumpString(
  raw: string
): { username?: string; host: string; port?: number } | null {
  const value = raw.trim()
  if (!value) return null
  const match = value.match(/^(?:(?<username>[^@]+)@)?(?<host>[^:]+?)(?::(?<port>\d+))?$/)
  if (!match?.groups?.host) return null
  const port = match.groups.port ? Number.parseInt(match.groups.port, 10) : undefined
  return {
    username: match.groups.username,
    host: match.groups.host,
    port: Number.isFinite(port) ? port : undefined
  }
}

export function openSshHostToConnection(
  alias: string,
  hostConfig: OpenSshHostConfig,
  target: SshConfigConnection
): SshConfigConnection {
  return createDerivedConnection(target, {
    id: `alias:${alias}`,
    name: alias,
    host: hostConfig.hostName ?? alias,
    port: hostConfig.port ?? 22,
    username: hostConfig.user ?? target.username,
    authType: hostConfig.identityFile ? 'privateKey' : target.authType,
    privateKeyPath: hostConfig.identityFile ?? target.privateKeyPath,
    password: hostConfig.identityFile ? null : target.password,
    passphrase: hostConfig.identityFile ? target.passphrase : target.passphrase,
    proxyJump: null
  })
}

export async function resolveProxyJumpTarget(
  target: SshConfigConnection
): Promise<ResolvedJumpTarget | null> {
  const raw = target.proxyJump?.trim()
  if (!raw) return null

  const aliasConfig = await getOpenSshHostConfig(raw)
  if (aliasConfig) {
    return {
      source: 'alias',
      label: raw,
      connection: openSshHostToConnection(raw, aliasConfig, target)
    }
  }

  const saved = getSshConnection(raw)
  if (saved) {
    return {
      source: 'connectionId',
      label: saved.name || saved.id,
      connection: createDerivedConnection(saved, { proxyJump: null })
    }
  }

  const parsed = parseOpenSshJumpString(raw)
  if (!parsed) return null
  return {
    source: 'string',
    label: raw,
    connection: createDerivedConnection(target, {
      id: `jump:${raw}`,
      name: raw,
      host: parsed.host,
      port: parsed.port ?? 22,
      username: parsed.username ?? target.username,
      proxyJump: null
    })
  }
}

export function formatProxyJumpConnection(connection: SshConfigConnection): string {
  const host = connection.host.includes(':') ? `[${connection.host}]` : connection.host
  const prefix = connection.username ? `${connection.username}@` : ''
  return connection.port && connection.port !== 22
    ? `${prefix}${host}:${connection.port}`
    : `${prefix}${host}`
}

export function resolveNativeProxyJump(target: SshConfigConnection): string | null {
  const raw = target.proxyJump?.trim()
  if (!raw) return null

  const saved = getSshConnection(raw)
  if (saved) {
    return formatProxyJumpConnection(createDerivedConnection(saved, { proxyJump: null }))
  }

  const parsed = parseOpenSshJumpString(raw)
  if (!parsed || (!raw.includes('@') && !raw.includes(':'))) return raw
  return formatProxyJumpConnection(
    createDerivedConnection(target, {
      id: `jump:${raw}`,
      name: raw,
      host: parsed.host,
      port: parsed.port ?? 22,
      username: parsed.username ?? target.username,
      proxyJump: null
    })
  )
}

export function toSshConnectionPayload(connection: SshConfigConnection): Record<string, unknown> {
  const authFields: Record<string, unknown> = {}
  if (connection.authType === 'password') {
    authFields.password = connection.password
  } else if (connection.authType === 'privateKey') {
    authFields.privateKeyPath = connection.privateKeyPath
    authFields.passphrase = connection.passphrase
  }

  return {
    id: connection.id,
    host: connection.host,
    port: connection.port,
    username: connection.username,
    authType: connection.authType,
    proxyJump: resolveNativeProxyJump(connection),
    ...authFields
  }
}

export function getSshConnectionPayload(connectionId: string): Record<string, unknown> | null {
  const connection = getSshConnection(connectionId)
  return connection ? toSshConnectionPayload(connection) : null
}

export async function connectClient(client: Client, config: ConnectConfig): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    client
      .once('ready', () => resolve())
      .once('error', (err) => reject(err))
      .connect(config)
  })
}

export async function connectWithProxyJump(
  connection: SshConfigConnection
): Promise<{ client: Client; jumpClient?: Client }> {
  const targetConfig = buildConnectConfig(connection)
  const jumpTarget = await resolveProxyJumpTarget(connection)
  if (!jumpTarget) {
    const client = new Client()
    await connectClient(client, targetConfig)
    return { client }
  }

  const jumpClient = new Client()
  try {
    await connectClient(jumpClient, buildConnectConfig(jumpTarget.connection))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw isAuthFailureMessage(message)
      ? toLayeredError('jump_auth', message, err)
      : toLayeredError('jump_connect', message, err)
  }

  const targetClient = new Client()
  try {
    const stream = await new Promise<ClientChannel>((resolve, reject) => {
      jumpClient.forwardOut('127.0.0.1', 0, connection.host, connection.port, (err, channel) => {
        if (err) return reject(err)
        resolve(channel)
      })
    })

    await connectClient(targetClient, { ...targetConfig, sock: stream })
    return { client: targetClient, jumpClient }
  } catch (err) {
    try {
      jumpClient.end()
    } catch {
      // ignore
    }
    const message = err instanceof Error ? err.message : String(err)
    throw isAuthFailureMessage(message)
      ? toLayeredError('target_auth', message, err)
      : toLayeredError('target_connect', message, err)
  }
}

export async function withSftp<T>(
  connectionId: string,
  operation: (sftp: SFTPWrapper) => Promise<T>
): Promise<T> {
  const connection = getSshConnection(connectionId)
  if (!connection) throw new Error('Connection not found')
  const connected = await withSshWorkspace(currentSshWorkspaceId(), () =>
    connectWithProxyJump(connection)
  )
  try {
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
      connected.client.sftp((error, value) => (error ? reject(error) : resolve(value)))
    })
    return await operation(sftp)
  } finally {
    connected.client.end()
    connected.jumpClient?.end()
  }
}
