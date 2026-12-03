import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

interface TrustedCertsFile {
  version: 1
  fingerprints: Record<string, string>
}

export function sha256Fingerprint(der: Buffer): string {
  if (!Buffer.isBuffer(der) || der.length === 0) {
    throw new Error('RDP certificate bytes are empty')
  }
  const hex = createHash('sha256').update(der).digest('hex').toUpperCase()
  return hex.match(/.{2}/g)?.join(':') ?? hex
}

export class RdpCertTrustStore {
  constructor(private readonly filePath: string) {}

  async list(): Promise<Record<string, string>> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<TrustedCertsFile>
      if (!parsed.fingerprints || typeof parsed.fingerprints !== 'object') return {}
      const result: Record<string, string> = {}
      for (const [hostPort, fp] of Object.entries(parsed.fingerprints)) {
        if (typeof fp === 'string' && fp.length > 0) result[hostPort] = fp
      }
      return result
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
  }

  async verifyOrPin(
    hostPort: string,
    der: Buffer
  ): Promise<{ status: 'matched' | 'pinned'; fingerprint: string }> {
    const fingerprint = sha256Fingerprint(der)
    const fingerprints = await this.list()
    const pinned = fingerprints[hostPort]
    if (pinned) {
      if (pinned !== fingerprint) {
        throw new Error(
          `RDP certificate fingerprint mismatch for ${hostPort} (expected ${pinned}, got ${fingerprint})`
        )
      }
      return { status: 'matched', fingerprint }
    }
    fingerprints[hostPort] = fingerprint
    await this.writeAll(fingerprints)
    return { status: 'pinned', fingerprint }
  }

  private async writeAll(fingerprints: Record<string, string>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    const payload: TrustedCertsFile = { version: 1, fingerprints }
    await writeFile(temporary, JSON.stringify(payload, null, 2), { mode: 0o600 })
    await rename(temporary, this.filePath)
  }
}
