import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RdpCertTrustStore, sha256Fingerprint } from '../../src/main/remote/rdp/rdp-cert-trust'

describe('RDP TOFU certificate trust store', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pins a certificate on first connect, matches on repeat, and rejects mismatch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ola-rdp-trust-'))
    tempDirs.push(dir)
    const store = new RdpCertTrustStore(join(dir, 'trusted.json'))

    const certA = Buffer.from('mock-rdp-cert-a')
    const certB = Buffer.from('mock-rdp-cert-b')

    const first = await store.verifyOrPin('192.168.1.20:3389', certA)
    expect(first).toEqual({ status: 'pinned', fingerprint: sha256Fingerprint(certA) })

    const second = await store.verifyOrPin('192.168.1.20:3389', certA)
    expect(second).toEqual({ status: 'matched', fingerprint: sha256Fingerprint(certA) })

    await expect(store.verifyOrPin('192.168.1.20:3389', certB)).rejects.toThrow(
      'fingerprint mismatch'
    )
  })
})
