import { type AddressInfo, type Server, type Socket } from 'node:net'
import type { ClientChannel } from 'ssh2'

/** Pipe a local TCP socket and an SSH channel bidirectionally with single-shot teardown. */
export function bridgeSocketToChannel(
  socket: Socket,
  channel: ClientChannel,
  onDone: () => void
): void {
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    onDone()
    if (!channel.destroyed) channel.destroy()
    if (!socket.destroyed) socket.destroy()
  }
  channel.once('close', finish)
  socket.once('close', finish)
  channel.once('error', finish)
  socket.once('error', finish)
  socket.pipe(channel).pipe(socket)
}

/** Bind a TCP server strictly on 127.0.0.1 and resolve the bound port. */
export async function listenLoopbackServer(server: Server, port: number): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.off('error', onError)
      const addr = server.address() as AddressInfo | null
      resolve(addr?.port ?? port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })
}

/** Destroy all active client sockets and close a listening TCP server. */
export async function closeTcpServer(server: Server, activeSockets: Set<Socket>): Promise<void> {
  for (const socket of activeSockets) {
    if (!socket.destroyed) socket.destroy()
  }
  activeSockets.clear()
  if (!server.listening) return
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
}
