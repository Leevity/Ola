import { EventEmitter } from 'node:events'
import { createConnection } from 'node:net'
import { Duplex } from 'node:stream'
import type { Client, ClientChannel } from 'ssh2'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listDynamicForwards,
  startDynamicForward,
  stopAllDynamicForwardsForClient,
  stopDynamicForward
} from '../../src/main/ssh/dynamic-forward'
import {
  listLocalForwards,
  startLocalForward,
  stopAllLocalForwardsForClient,
  stopLocalForward
} from '../../src/main/ssh/local-forward'

class EchoChannel extends Duplex {
  override _read(): void {}

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    this.push(Buffer.from(`echo:${chunk.toString('utf8')}`, 'utf8'))
    callback()
  }
}

class FakeForwardOutClient extends EventEmitter {
  calls: Array<{ srcIP: string; srcPort: number; dstIP: string; dstPort: number }> = []

  forwardOut(
    srcIP: string,
    srcPort: number,
    dstIP: string,
    dstPort: number,
    callback: (error?: Error, channel?: ClientChannel) => void
  ): this {
    this.calls.push({ srcIP, srcPort, dstIP, dstPort })
    const channel = new EchoChannel()
    queueMicrotask(() => callback(undefined, channel as unknown as ClientChannel))
    return this
  }
}

const clients: FakeForwardOutClient[] = []

function makeClient(): FakeForwardOutClient {
  const client = new FakeForwardOutClient()
  clients.push(client)
  return client
}

afterEach(async () => {
  await Promise.all(
    clients.splice(0).map(async (client) => {
      await stopAllLocalForwardsForClient(client as unknown as Client)
      await stopAllDynamicForwardsForClient(client as unknown as Client)
    })
  )
})

describe('SSH local forwarding (-L)', () => {
  it('rejects invalid ports and non-loopback bind addresses', async () => {
    const client = makeClient()
    await expect(
      startLocalForward(client as unknown as Client, {
        localAddress: '0.0.0.0' as '127.0.0.1',
        localPort: 0,
        remoteHost: '10.0.0.5',
        remotePort: 5432
      })
    ).rejects.toThrow('loopback')

    await expect(
      startLocalForward(client as unknown as Client, {
        localAddress: '127.0.0.1',
        localPort: 70000,
        remoteHost: '10.0.0.5',
        remotePort: 5432
      })
    ).rejects.toThrow('port')

    await expect(
      startLocalForward(client as unknown as Client, {
        localAddress: '127.0.0.1',
        localPort: 0,
        remoteHost: '10.0.0.5',
        remotePort: 0
      })
    ).rejects.toThrow('port')
  })

  it('tunnels TCP traffic through client.forwardOut and cleans up on stop or client close', async () => {
    const client = makeClient()
    const forward = await startLocalForward(client as unknown as Client, {
      localAddress: '127.0.0.1',
      localPort: 0,
      remoteHost: 'db.internal',
      remotePort: 5432
    })

    expect(forward.localPort).toBeGreaterThan(0)
    expect(listLocalForwards(client as unknown as Client)).toEqual([forward])

    const echoed = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port: forward.localPort }, () => {
        socket.write('ping')
      })
      socket.on('data', (chunk) => {
        resolve(chunk.toString('utf8'))
        socket.destroy()
      })
      socket.once('error', reject)
    })

    expect(echoed).toBe('echo:ping')
    expect(client.calls[0]?.dstIP).toBe('db.internal')
    expect(client.calls[0]?.dstPort).toBe(5432)

    await stopLocalForward(client as unknown as Client, forward.id)
    expect(listLocalForwards(client as unknown as Client)).toEqual([])

    const autoStopForward = await startLocalForward(client as unknown as Client, {
      localAddress: '127.0.0.1',
      localPort: 0,
      remoteHost: 'redis.internal',
      remotePort: 6379
    })
    expect(listLocalForwards(client as unknown as Client)).toEqual([autoStopForward])

    client.emit('close')
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(listLocalForwards(client as unknown as Client)).toEqual([])
  })
})

describe('SSH dynamic SOCKS5 forwarding (-D)', () => {
  it('completes SOCKS5 NO AUTH + domain CONNECT and tunnels via client.forwardOut', async () => {
    const client = makeClient()
    const forward = await startDynamicForward(client as unknown as Client, {
      localAddress: '127.0.0.1',
      localPort: 0
    })

    expect(forward.localPort).toBeGreaterThan(0)
    expect(listDynamicForwards(client as unknown as Client)).toEqual([forward])

    const domain = Buffer.from('api.internal', 'utf8')
    const portBuf = Buffer.alloc(2)
    portBuf.writeUInt16BE(8443, 0)
    const connectReq = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, domain.length]),
      domain,
      portBuf
    ])

    const payload = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: '127.0.0.1', port: forward.localPort }, () => {
        socket.write(Buffer.from([0x05, 0x01, 0x00]))
      })
      let stage: 'greeting' | 'connect' | 'data' = 'greeting'
      let rx = Buffer.alloc(0)
      socket.on('data', (chunk) => {
        rx = Buffer.concat([rx, chunk])
        if (stage === 'greeting' && rx.length >= 2) {
          expect(rx[0]).toBe(0x05)
          expect(rx[1]).toBe(0x00)
          rx = rx.subarray(2)
          stage = 'connect'
          socket.write(connectReq)
          return
        }
        if (stage === 'connect' && rx.length >= 10) {
          expect(rx[0]).toBe(0x05)
          expect(rx[1]).toBe(0x00)
          rx = rx.subarray(10)
          stage = 'data'
          socket.write('hello-socks')
          return
        }
        if (stage === 'data' && rx.length >= 'echo:hello-socks'.length) {
          resolve(rx.toString('utf8'))
          socket.destroy()
        }
      })
      socket.once('error', reject)
    })

    expect(payload).toBe('echo:hello-socks')
    expect(client.calls[0]?.dstIP).toBe('api.internal')
    expect(client.calls[0]?.dstPort).toBe(8443)

    await stopDynamicForward(client as unknown as Client, forward.id)
    expect(listDynamicForwards(client as unknown as Client)).toEqual([])
  })
})
