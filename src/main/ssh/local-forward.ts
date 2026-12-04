import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import type { Client } from 'ssh2'
import { bridgeSocketToChannel, closeTcpServer, listenLoopbackServer } from './forward-socket-utils'

export interface LocalForwardSpec {
  id: string
  localAddress: '127.0.0.1'
  localPort: number
  remoteHost: string
  remotePort: number
}

const MAX_ACTIVE_FORWARDS_PER_SESSION = 16
const MAX_CHANNELS_PER_FORWARD = 32

const activeForwardCounts = new WeakMap<Client, number>()
const clientCloseHooks = new WeakMap<Client, () => void>()
const forwardHandles = new Map<
  string,
  { client: Client; actual: LocalForwardSpec; stop: () => Promise<void> }
>()

/** Ensure all local forwards for a client are closed when the SSH client closes. */
function attachClientCloseHook(client: Client): void {
  if (clientCloseHooks.has(client) || typeof client.once !== 'function') return
  const onClose = (): void => {
    void stopAllLocalForwardsForClient(client)
  }
  clientCloseHooks.set(client, onClose)
  client.once('close', onClose)
}

function detachClientCloseHookIfIdle(client: Client): void {
  if ((activeForwardCounts.get(client) ?? 0) > 0) return
  const onClose = clientCloseHooks.get(client)
  if (onClose && typeof client.off === 'function') {
    client.off('close', onClose)
  }
  clientCloseHooks.delete(client)
}

function validateLocalForwardSpec(spec: Omit<LocalForwardSpec, 'id'>): void {
  if (spec.localAddress !== '127.0.0.1') {
    throw new Error('Local forwards must bind to local loopback')
  }
  if (!Number.isInteger(spec.localPort) || spec.localPort < 0 || spec.localPort > 65535) {
    throw new Error('Local forward port is invalid')
  }
  if (!Number.isInteger(spec.remotePort) || spec.remotePort < 1 || spec.remotePort > 65535) {
    throw new Error('Remote target port is invalid')
  }
  const remoteHost = spec.remoteHost.trim()
  if (!remoteHost || /\s/.test(remoteHost)) {
    throw new Error('Remote target host is invalid')
  }
}

/**
 * Start an SSH local port forward (-L): listens on 127.0.0.1:localPort and tunnels
 * connections via client.forwardOut to remoteHost:remotePort.
 */
export async function startLocalForward(
  client: Client,
  spec: Omit<LocalForwardSpec, 'id'>
): Promise<LocalForwardSpec> {
  validateLocalForwardSpec(spec)
  const remoteHost = spec.remoteHost.trim()
  const count = activeForwardCounts.get(client) ?? 0
  if (count >= MAX_ACTIVE_FORWARDS_PER_SESSION) {
    throw new Error('Too many local forwards on this SSH session')
  }

  let activeChannels = 0
  let stopped = false
  const activeSockets = new Set<Socket>()
  const forwardId = randomUUID()

  const server = createServer((socket) => {
    if (stopped || activeChannels >= MAX_CHANNELS_PER_FORWARD) {
      socket.destroy()
      return
    }
    activeChannels++
    activeSockets.add(socket)

    let released = false
    const release = (): void => {
      if (released) return
      released = true
      activeSockets.delete(socket)
      activeChannels = Math.max(0, activeChannels - 1)
    }

    socket.once('close', release)
    socket.once('error', () => {
      release()
      if (!socket.destroyed) socket.destroy()
    })

    client.forwardOut(
      socket.remoteAddress || '127.0.0.1',
      socket.remotePort || 0,
      remoteHost,
      spec.remotePort,
      (error, channel) => {
        if (error || !channel || stopped || socket.destroyed) {
          release()
          if (channel && !channel.destroyed) channel.destroy()
          if (!socket.destroyed) socket.destroy()
          return
        }
        bridgeSocketToChannel(socket, channel, release)
      }
    )
  })

  const boundPort = await listenLoopbackServer(server, spec.localPort)
  activeForwardCounts.set(client, count + 1)
  attachClientCloseHook(client)

  const actual: LocalForwardSpec = {
    id: forwardId,
    localAddress: '127.0.0.1',
    localPort: boundPort,
    remoteHost,
    remotePort: spec.remotePort
  }

  forwardHandles.set(forwardId, {
    client,
    actual,
    stop: async () => {
      if (stopped) return
      stopped = true
      const currentCount = activeForwardCounts.get(client) ?? 1
      activeForwardCounts.set(client, Math.max(0, currentCount - 1))
      detachClientCloseHookIfIdle(client)
      await closeTcpServer(server, activeSockets)
    }
  })

  return actual
}

/** List active local forwards (-L) belonging to an SSH client. */
export function listLocalForwards(client: Client): LocalForwardSpec[] {
  return [...forwardHandles.values()]
    .filter((forward) => forward.client === client)
    .map((forward) => forward.actual)
}

/** Stop a specific local forward (-L) owned by an SSH client. */
export async function stopLocalForward(client: Client, forwardId: string): Promise<void> {
  const handle = forwardHandles.get(forwardId)
  if (!handle || handle.client !== client) {
    throw new Error('Local forward not found for this SSH session')
  }
  try {
    await handle.stop()
  } finally {
    forwardHandles.delete(forwardId)
  }
}

/** Stop all local forwards (-L) associated with an SSH client. */
export async function stopAllLocalForwardsForClient(client: Client): Promise<void> {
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
