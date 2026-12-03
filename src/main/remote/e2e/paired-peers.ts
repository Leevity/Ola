import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { assertValidP256Point, deriveDeviceId } from './crypto-primitives'

export interface PairedPeerRecord {
  deviceId: string
  name: string
  publicPointBase64Url: string
  pairedAt: number
}

interface PairedPeersFile {
  version: 1
  peers: PairedPeerRecord[]
}

function sanitizeName(name: string): string {
  const trimmed = name.trim()
  return trimmed ? trimmed.slice(0, 128) : 'Unknown device'
}

export class PairedPeersStore {
  constructor(private readonly filePath: string) {}

  async list(): Promise<PairedPeerRecord[]> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PairedPeersFile>
      if (!Array.isArray(parsed.peers)) return []
      return parsed.peers.filter(
        (peer): peer is PairedPeerRecord =>
          Boolean(peer) &&
          typeof peer.deviceId === 'string' &&
          typeof peer.name === 'string' &&
          typeof peer.publicPointBase64Url === 'string' &&
          typeof peer.pairedAt === 'number'
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  async isPaired(publicPoint: Uint8Array): Promise<boolean> {
    assertValidP256Point(publicPoint)
    const targetId = deriveDeviceId(publicPoint)
    const peers = await this.list()
    return peers.some(
      (peer) =>
        peer.deviceId === targetId &&
        Buffer.from(peer.publicPointBase64Url, 'base64url').equals(Buffer.from(publicPoint))
    )
  }

  async add(input: {
    publicPoint: Uint8Array
    name: string
    pairedAt?: number
  }): Promise<PairedPeerRecord> {
    assertValidP256Point(input.publicPoint)
    const deviceId = deriveDeviceId(input.publicPoint)
    const record: PairedPeerRecord = {
      deviceId,
      name: sanitizeName(input.name),
      publicPointBase64Url: Buffer.from(input.publicPoint).toString('base64url'),
      pairedAt: input.pairedAt ?? Date.now()
    }
    const existing = (await this.list()).filter((peer) => peer.deviceId !== deviceId)
    existing.push(record)
    await this.writeAll(existing)
    return record
  }

  async revoke(deviceId: string): Promise<boolean> {
    const existing = await this.list()
    const next = existing.filter((peer) => peer.deviceId !== deviceId)
    if (next.length === existing.length) return false
    await this.writeAll(next)
    return true
  }

  private async writeAll(peers: PairedPeerRecord[]): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    const payload: PairedPeersFile = { version: 1, peers }
    await writeFile(temporary, JSON.stringify(payload, null, 2), { mode: 0o600 })
    await rename(temporary, this.filePath)
  }
}
