import type { IpcMainInvokeEvent } from 'electron'
import type { Client } from 'ssh2'
import {
  listDynamicForwards,
  startDynamicForward,
  stopDynamicForward
} from '../ssh/dynamic-forward'
import { listLocalForwards, startLocalForward, stopLocalForward } from '../ssh/local-forward'
import { listRemoteForwards, startRemoteForward, stopRemoteForward } from '../ssh/remote-forward'

export interface SshForwardSessionLike {
  status: string
  client: Client
}

export interface SshForwardHandlerDeps {
  registerHandler: <TArgs>(
    channel: string,
    handler: (args: TArgs, event: IpcMainInvokeEvent) => Promise<unknown>
  ) => void
  getSession: (sessionId: string) => SshForwardSessionLike | undefined
  isSessionOwnedBy: (event: IpcMainInvokeEvent, sessionId: string) => boolean
}

function getConnectedOwnedClient(
  deps: SshForwardHandlerDeps,
  sessionId: string,
  event: IpcMainInvokeEvent
): { client: Client } | { error: string } {
  const session = deps.getSession(sessionId)
  if (!session || session.status !== 'connected') {
    return { error: 'SSH session is not connected' }
  }
  if (!deps.isSessionOwnedBy(event, sessionId)) {
    return { error: 'SSH session is owned by another window' }
  }
  return { client: session.client }
}

function getOwnedClient(
  deps: SshForwardHandlerDeps,
  sessionId: string,
  event: IpcMainInvokeEvent
): { client: Client } | { error: string } {
  const session = deps.getSession(sessionId)
  if (!session || !deps.isSessionOwnedBy(event, sessionId)) {
    return { error: 'SSH session is unavailable to this window' }
  }
  return { client: session.client }
}

/**
 * Register IPC handlers for SSH remote (-R), local (-L), and dynamic (-D) port forwards.
 */
export function registerSshForwardHandlers(deps: SshForwardHandlerDeps): void {
  // ── Remote Forward (-R) ──

  deps.registerHandler<{
    sessionId: string
    remotePort: number
    localHost: string
    localPort: number
  }>('ssh:remote-forward:start', async (args, event) => {
    const resolved = getConnectedOwnedClient(deps, args.sessionId, event)
    if ('error' in resolved) return resolved
    try {
      return await startRemoteForward(resolved.client, {
        remoteAddress: '127.0.0.1',
        remotePort: args.remotePort,
        localHost: args.localHost,
        localPort: args.localPort
      })
    } catch (error) {
      return { error: String(error) }
    }
  })

  deps.registerHandler<{ sessionId: string; forwardId: string }>(
    'ssh:remote-forward:stop',
    async (args, event) => {
      const resolved = getOwnedClient(deps, args.sessionId, event)
      if ('error' in resolved) return resolved
      try {
        await stopRemoteForward(resolved.client, args.forwardId)
        return { success: true }
      } catch (error) {
        return { error: String(error) }
      }
    }
  )

  deps.registerHandler<{ sessionId: string }>('ssh:remote-forward:list', async (args, event) => {
    const resolved = getOwnedClient(deps, args.sessionId, event)
    if ('error' in resolved) return []
    return listRemoteForwards(resolved.client)
  })

  // ── Local Forward (-L) ──

  deps.registerHandler<{
    sessionId: string
    localPort: number
    remoteHost: string
    remotePort: number
  }>('ssh:local-forward:start', async (args, event) => {
    const resolved = getConnectedOwnedClient(deps, args.sessionId, event)
    if ('error' in resolved) return resolved
    try {
      return await startLocalForward(resolved.client, {
        localAddress: '127.0.0.1',
        localPort: args.localPort,
        remoteHost: args.remoteHost,
        remotePort: args.remotePort
      })
    } catch (error) {
      return { error: String(error) }
    }
  })

  deps.registerHandler<{ sessionId: string; forwardId: string }>(
    'ssh:local-forward:stop',
    async (args, event) => {
      const resolved = getOwnedClient(deps, args.sessionId, event)
      if ('error' in resolved) return resolved
      try {
        await stopLocalForward(resolved.client, args.forwardId)
        return { success: true }
      } catch (error) {
        return { error: String(error) }
      }
    }
  )

  deps.registerHandler<{ sessionId: string }>('ssh:local-forward:list', async (args, event) => {
    const resolved = getOwnedClient(deps, args.sessionId, event)
    if ('error' in resolved) return []
    return listLocalForwards(resolved.client)
  })

  // ── Dynamic SOCKS5 Forward (-D) ──

  deps.registerHandler<{ sessionId: string; localPort: number }>(
    'ssh:dynamic-forward:start',
    async (args, event) => {
      const resolved = getConnectedOwnedClient(deps, args.sessionId, event)
      if ('error' in resolved) return resolved
      try {
        return await startDynamicForward(resolved.client, {
          localAddress: '127.0.0.1',
          localPort: args.localPort
        })
      } catch (error) {
        return { error: String(error) }
      }
    }
  )

  deps.registerHandler<{ sessionId: string; forwardId: string }>(
    'ssh:dynamic-forward:stop',
    async (args, event) => {
      const resolved = getOwnedClient(deps, args.sessionId, event)
      if ('error' in resolved) return resolved
      try {
        await stopDynamicForward(resolved.client, args.forwardId)
        return { success: true }
      } catch (error) {
        return { error: String(error) }
      }
    }
  )

  deps.registerHandler<{ sessionId: string }>('ssh:dynamic-forward:list', async (args, event) => {
    const resolved = getOwnedClient(deps, args.sessionId, event)
    if ('error' in resolved) return []
    return listDynamicForwards(resolved.client)
  })
}
