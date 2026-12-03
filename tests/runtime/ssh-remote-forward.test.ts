import { EventEmitter } from 'node:events'
import type { Client } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listRemoteForwards,
  startRemoteForward,
  stopAllRemoteForwards,
  stopRemoteForward
} from '../../src/main/ssh/remote-forward'

const clients: FakeSshClient[] = []

class FakeSshClient extends EventEmitter {
  bound: Array<{ address: string; port: number }> = []
  unbound: Array<{ address: string; port: number }> = []

  forwardIn(
    address: string,
    port: number,
    callback: (error?: Error, boundPort?: number) => void
  ): this {
    this.bound.push({ address, port })
    callback(undefined, port || 43210)
    return this
  }

  unforwardIn(address: string, port: number, callback: (error?: Error) => void): this {
    this.unbound.push({ address, port })
    callback()
    return this
  }
}

function fakeClient(): FakeSshClient {
  const client = new FakeSshClient()
  clients.push(client)
  return client
}

afterEach(async () => {
  await Promise.all(
    clients.splice(0).map((client) => stopAllRemoteForwards(client as unknown as Client))
  )
})

describe('SSH remote forwarding', () => {
  it('allocates dynamic remote ports and removes forwarding by session owner', async () => {
    const client = fakeClient()
    const forward = await startRemoteForward(client as unknown as Client, {
      remoteAddress: '127.0.0.1',
      remotePort: 0,
      localHost: 'localhost',
      localPort: 3000
    })
    expect(forward.remotePort).toBe(43210)
    expect(listRemoteForwards(client as unknown as Client)).toEqual([forward])
    await stopRemoteForward(client as unknown as Client, forward.id)
    expect(client.unbound).toEqual([{ address: '127.0.0.1', port: 43210 }])
    expect(listRemoteForwards(client as unknown as Client)).toEqual([])
  })

  it('rejects non-loopback listeners and destinations before opening a tunnel', async () => {
    const client = fakeClient()
    await expect(
      startRemoteForward(client as unknown as Client, {
        remoteAddress: '0.0.0.0' as '127.0.0.1',
        remotePort: 3000,
        localHost: '127.0.0.1',
        localPort: 3000
      })
    ).rejects.toThrow('remote loopback')
    await expect(
      startRemoteForward(client as unknown as Client, {
        remoteAddress: '127.0.0.1',
        remotePort: 3000,
        localHost: '192.168.1.2',
        localPort: 3000
      })
    ).rejects.toThrow('local loopback')
    expect(client.bound).toEqual([])
  })
})
