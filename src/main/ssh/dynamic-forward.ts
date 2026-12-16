import { randomUUID } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import type { Client } from 'ssh2'
import { bridgeSocketToChannel, closeTcpServer, listenLoopbackServer } from './forward-socket-utils'

import type { DynamicForwardSpec } from '../../shared/ssh/forward-types'

export type { DynamicForwardSpec }

const MAX_ACTIVE_FORWARDS_PER_SESSION = 16
const MAX_CHANNELS_PER_FORWARD = 32
const SOCKS_VERSION = 0x05
const AUTH_NONE = 0x00
const AUTH_NO_ACCEPTABLE = 0xff
const CMD_CONNECT = 0x01
const ATYP_IPV4 = 0x01
const ATYP_DOMAIN = 0x03
const ATYP_IPV6 = 0x04
const REPLY_SUCCEEDED = 0x00
const REPLY_GENERAL_FAILURE = 0x01
const REPLY_CONNECTION_REFUSED = 0x05
const REPLY_COMMAND_NOT_SUPPORTED = 0x07
const REPLY_ADDRESS_NOT_SUPPORTED = 0x08

const activeForwardCounts = new WeakMap<Client, number>()
const clientCloseHooks = new WeakMap<Client, () => void>()
const forwardHandles = new Map<
  string,
  { client: Client; actual: DynamicForwardSpec; stop: () => Promise<void> }
>()

/** Ensure all dynamic forwards for a client are closed when the SSH client closes. */
function attachClientCloseHook(client: Client): void {
  if (clientCloseHooks.has(client) || typeof client.once !== 'function') return
  const onClose = (): void => {
    void stopAllDynamicForwardsForClient(client)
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

function buildSocksReply(rep: number): Buffer {
  return Buffer.from([SOCKS_VERSION, rep, 0x00, ATYP_IPV4, 0, 0, 0, 0, 0, 0])
}

function formatIpv6(bytes: Buffer): string {
  const groups: string[] = []
  for (let i = 0; i < 16; i += 2) {
    groups.push(bytes.readUInt16BE(i).toString(16))
  }
  return groups.join(':')
}

interface ParsedSocksRequest {
  host: string
  port: number
  consumed: number
}

function tryParseSocksRequest(
  buffer: Buffer
):
  | { status: 'incomplete' }
  | { status: 'error'; rep: number }
  | { status: 'ok'; req: ParsedSocksRequest } {
  if (buffer.length < 4) return { status: 'incomplete' }
  if (buffer[0] !== SOCKS_VERSION) return { status: 'error', rep: REPLY_GENERAL_FAILURE }
  if (buffer[1] !== CMD_CONNECT) return { status: 'error', rep: REPLY_COMMAND_NOT_SUPPORTED }

  const atyp = buffer[3]
  if (atyp === ATYP_IPV4) {
    if (buffer.length < 10) return { status: 'incomplete' }
    const host = `${buffer[4]}.${buffer[5]}.${buffer[6]}.${buffer[7]}`
    const port = buffer.readUInt16BE(8)
    return { status: 'ok', req: { host, port, consumed: 10 } }
  }
  if (atyp === ATYP_DOMAIN) {
    if (buffer.length < 5) return { status: 'incomplete' }
    const domainLen = buffer[4]
    const totalLen = 5 + domainLen + 2
    if (buffer.length < totalLen) return { status: 'incomplete' }
    const host = buffer.subarray(5, 5 + domainLen).toString('utf8')
    const port = buffer.readUInt16BE(5 + domainLen)
    return { status: 'ok', req: { host, port, consumed: totalLen } }
  }
  if (atyp === ATYP_IPV6) {
    if (buffer.length < 22) return { status: 'incomplete' }
    const host = formatIpv6(buffer.subarray(4, 20))
    const port = buffer.readUInt16BE(20)
    return { status: 'ok', req: { host, port, consumed: 22 } }
  }
  return { status: 'error', rep: REPLY_ADDRESS_NOT_SUPPORTED }
}

function validateDynamicForwardSpec(spec: Omit<DynamicForwardSpec, 'id'>): void {
  if (spec.localAddress !== '127.0.0.1') {
    throw new Error('Dynamic forwards must bind to local loopback')
  }
  if (!Number.isInteger(spec.localPort) || spec.localPort < 0 || spec.localPort > 65535) {
    throw new Error('Dynamic forward port is invalid')
  }
}

/**
 * Start an SSH dynamic SOCKS5 forward (-D): listens on 127.0.0.1:localPort and tunnels
 * RFC 1928 SOCKS5 CONNECT requests via client.forwardOut.
 */
export async function startDynamicForward(
  client: Client,
  spec: Omit<DynamicForwardSpec, 'id'>
): Promise<DynamicForwardSpec> {
  validateDynamicForwardSpec(spec)
  const count = activeForwardCounts.get(client) ?? 0
  if (count >= MAX_ACTIVE_FORWARDS_PER_SESSION) {
    throw new Error('Too many dynamic forwards on this SSH session')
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

    let phase: 'greeting' | 'request' | 'connecting' = 'greeting'
    let pending: Buffer = Buffer.alloc(0)

    const failAndClose = (reply?: Buffer): void => {
      socket.off('data', onHandshakeData)
      release()
      if (reply && !socket.destroyed) {
        socket.end(reply, () => {
          if (!socket.destroyed) socket.destroy()
        })
      } else if (!socket.destroyed) {
        socket.destroy()
      }
    }

    const onHandshakeData = (chunk: Buffer): void => {
      pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk
      if (pending.length > 1024) {
        failAndClose()
        return
      }

      if (phase === 'greeting') {
        if (pending.length < 2) return
        if (pending[0] !== SOCKS_VERSION) {
          failAndClose()
          return
        }
        const nmethods = pending[1]
        if (pending.length < 2 + nmethods) return
        const methods = pending.subarray(2, 2 + nmethods)
        if (!methods.includes(AUTH_NONE)) {
          failAndClose(Buffer.from([SOCKS_VERSION, AUTH_NO_ACCEPTABLE]))
          return
        }
        pending = pending.subarray(2 + nmethods)
        phase = 'request'
        socket.write(Buffer.from([SOCKS_VERSION, AUTH_NONE]))
      }

      if (phase === 'request') {
        const parsed = tryParseSocksRequest(pending)
        if (parsed.status === 'incomplete') return
        if (parsed.status === 'error') {
          failAndClose(buildSocksReply(parsed.rep))
          return
        }

        const { host, port, consumed } = parsed.req
        const trailing = pending.subarray(consumed)
        pending = Buffer.alloc(0)
        phase = 'connecting'
        socket.off('data', onHandshakeData)
        socket.pause()

        client.forwardOut(
          socket.remoteAddress || '127.0.0.1',
          socket.remotePort || 0,
          host,
          port,
          (error, channel) => {
            if (error || !channel || stopped || socket.destroyed) {
              if (channel && !channel.destroyed) channel.destroy()
              failAndClose(buildSocksReply(REPLY_CONNECTION_REFUSED))
              return
            }
            socket.write(buildSocksReply(REPLY_SUCCEEDED))
            if (trailing.length > 0) {
              channel.write(trailing)
            }
            bridgeSocketToChannel(socket, channel, release)
            socket.resume()
          }
        )
      }
    }

    socket.on('data', onHandshakeData)
  })

  const boundPort = await listenLoopbackServer(server, spec.localPort)
  activeForwardCounts.set(client, count + 1)
  attachClientCloseHook(client)

  const actual: DynamicForwardSpec = {
    id: forwardId,
    localAddress: '127.0.0.1',
    localPort: boundPort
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

/** List active dynamic SOCKS5 forwards (-D) belonging to an SSH client. */
export function listDynamicForwards(client: Client): DynamicForwardSpec[] {
  return [...forwardHandles.values()]
    .filter((forward) => forward.client === client)
    .map((forward) => forward.actual)
}

/** Stop a specific dynamic SOCKS5 forward (-D) owned by an SSH client. */
export async function stopDynamicForward(client: Client, forwardId: string): Promise<void> {
  const handle = forwardHandles.get(forwardId)
  if (!handle || handle.client !== client) {
    throw new Error('Dynamic forward not found for this SSH session')
  }
  try {
    await handle.stop()
  } finally {
    forwardHandles.delete(forwardId)
  }
}

/** Stop all dynamic SOCKS5 forwards (-D) associated with an SSH client. */
export async function stopAllDynamicForwardsForClient(client: Client): Promise<void> {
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
