import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import type { Client, ClientChannel, TcpConnectionDetails } from 'ssh2'

export interface RemoteForwardSpec {
  id: string
  remoteAddress: '127.0.0.1'
  remotePort: number
  localHost: string
  localPort: number
}

const MAX_ACTIVE_FORWARDS_PER_SESSION = 16
const MAX_CHANNELS_PER_FORWARD = 32
const activeForwardCounts = new WeakMap<Client, number>()

export async function startRemoteForward(
  client: Client,
  spec: Omit<RemoteForwardSpec, 'id'>
): Promise<RemoteForwardSpec> {
  validateForwardSpec(spec)
  const count = activeForwardCounts.get(client) ?? 0
  if (count >= MAX_ACTIVE_FORWARDS_PER_SESSION)
    throw new Error('Too many remote forwards on this SSH session')
  let activeChannels = 0
  let boundPort = spec.remotePort
  let stopped = false
  const forwardId = randomUUID()
  const onTcpip = (
    info: TcpConnectionDetails,
    accept: () => ClientChannel,
    reject: () => void
  ): void => {
    if (stopped || info.destPort !== boundPort || info.destIP !== spec.remoteAddress) {
      reject()
      return
    }
    if (activeChannels >= MAX_CHANNELS_PER_FORWARD) {
      reject()
      return
    }
    activeChannels++
    const channel = accept()
    const socket = createConnection({ host: spec.localHost, port: spec.localPort })
    const finish = (): void => {
      activeChannels = Math.max(0, activeChannels - 1)
      channel.destroy()
      socket.destroy()
    }
    channel.once('close', finish)
    socket.once('close', finish)
    channel.once('error', finish)
    socket.once('error', finish)
    socket.pipe(channel).pipe(socket)
  }

  client.on('tcp connection', onTcpip)
  try {
    boundPort = await new Promise<number>((resolve, reject) => {
      client.forwardIn(spec.remoteAddress, spec.remotePort, (error, port) => {
        if (error) reject(error)
        else resolve(port || spec.remotePort)
      })
    })
  } catch (error) {
    client.off('tcp connection', onTcpip)
    throw error
  }
  activeForwardCounts.set(client, count + 1)
  const actual = { ...spec, id: forwardId, remotePort: boundPort }
  forwardHandles.set(forwardId, {
    client,
    actual,
    stop: () => {
      if (stopped) return Promise.resolve()
      stopped = true
      client.off('tcp connection', onTcpip)
      const currentCount = activeForwardCounts.get(client) ?? 1
      activeForwardCounts.set(client, Math.max(0, currentCount - 1))
      return new Promise<void>((resolve, reject) => {
        client.unforwardIn(actual.remoteAddress, actual.remotePort, (error) =>
          error ? reject(error) : resolve()
        )
      })
    }
  })
  return actual
}

const forwardHandles = new Map<
  string,
  { client: Client; actual: RemoteForwardSpec; stop: () => Promise<void> }
>()

export function listRemoteForwards(client: Client): RemoteForwardSpec[] {
  return [...forwardHandles.values()]
    .filter((forward) => forward.client === client)
    .map((forward) => forward.actual)
}

export async function stopRemoteForward(client: Client, forwardId: string): Promise<void> {
  const handle = forwardHandles.get(forwardId)
  if (!handle || handle.client !== client)
    throw new Error('Remote forward not found for this SSH session')
  try {
    await handle.stop()
  } finally {
    forwardHandles.delete(forwardId)
  }
}

export async function stopAllRemoteForwards(client: Client): Promise<void> {
  const forwards = [...forwardHandles.entries()].filter(([, forward]) => forward.client === client)
  await Promise.allSettled(
    forwards.map(async ([id, forward]) => {
      try {
        await forward.stop()
      } finally {
        forwardHandles.delete(id)
      }
    })
  )
}

export function forgetRemoteForwards(client: Client): void {
  for (const [id, forward] of forwardHandles) {
    if (forward.client === client) forwardHandles.delete(id)
  }
  activeForwardCounts.delete(client)
}

function validateForwardSpec(spec: Omit<RemoteForwardSpec, 'id'>): void {
  if (spec.remoteAddress !== '127.0.0.1')
    throw new Error('Remote forwards must bind to remote loopback')
  for (const port of [spec.remotePort, spec.localPort]) {
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new Error('Forward port is invalid')
  }
  if (spec.remotePort === 0 && !spec.remoteAddress.startsWith('127.')) {
    throw new Error('Dynamic remote forwards must bind to loopback')
  }
  if (!['127.0.0.1', '::1', 'localhost'].includes(spec.localHost)) {
    throw new Error('Forward destination must be a local loopback host')
  }
}
