import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PairedPeersStore } from '../../../src/main/remote/e2e/paired-peers'

function createPublicPoint(): Buffer {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  if (!jwk.x || !jwk.y) throw new Error('JWK export failed')
  return Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url')
  ])
}

describe('E2E paired peers store', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('adds, checks, lists, and revokes paired peers atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ola-e2e-peers-'))
    tempDirs.push(dir)
    const store = new PairedPeersStore(join(dir, 'peers.json'))

    const pointA = createPublicPoint()
    const pointB = createPublicPoint()

    expect(await store.list()).toEqual([])
    expect(await store.isPaired(pointA)).toBe(false)

    const addedA = await store.add({ publicPoint: pointA, name: 'MacBook Pro', pairedAt: 1000 })
    await store.add({ publicPoint: pointB, name: 'iPhone', pairedAt: 2000 })

    expect(await store.isPaired(pointA)).toBe(true)
    expect(await store.isPaired(pointB)).toBe(true)
    expect((await store.list()).map((peer) => peer.name)).toEqual(['MacBook Pro', 'iPhone'])

    expect(await store.revoke(addedA.deviceId)).toBe(true)
    expect(await store.revoke(addedA.deviceId)).toBe(false)
    expect(await store.isPaired(pointA)).toBe(false)
    expect(await store.isPaired(pointB)).toBe(true)
  })
})
