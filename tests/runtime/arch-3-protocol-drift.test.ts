import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BLOB_MAX_CHUNK_BYTES,
  FROZEN_PROTOCOL_VERSION,
  REDACTED_CAPABILITY_TAGS,
  SUBTASK_COMMAND_ERROR_CODES,
  SUBTASK_SIGNATURE_V1_PREFIX,
  SYNC_AAD_V2_PREFIX
} from '../../src/shared/protocol/frozen-protocol'

const repoRoot = path.resolve(__dirname, '../..')
const scriptPath = path.join(repoRoot, 'scripts', 'check-protocol-drift.mjs')
const snapshotDir = path.join(repoRoot, 'contracts', 'protocol')

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('WP-ARCH-3 protocol snapshot & drift verification', () => {
  it('passes check-protocol-drift.mjs against frozen contracts/protocol and router-contract.v5.json', () => {
    const output = execFileSync(process.execPath, [scriptPath], {
      cwd: repoRoot,
      encoding: 'utf8'
    })
    expect(output).toContain('[check-protocol-drift] OK')
    expect(output).toContain(`protocol v${FROZEN_PROTOCOL_VERSION}`)
  })

  it('keeps TypeScript frozen protocol constants aligned with schema files', () => {
    expect(SYNC_AAD_V2_PREFIX).toBe('ola-sync-aad-v2')
    expect(SUBTASK_SIGNATURE_V1_PREFIX).toBe('ola-subtask-sig-v1')
    expect(BLOB_MAX_CHUNK_BYTES).toBe(4_194_304)
    expect(SUBTASK_COMMAND_ERROR_CODES).toContain('STALE_COORDINATOR_TERM')
    expect(SUBTASK_COMMAND_ERROR_CODES).toContain('COMMAND_REPLAYED')
    expect(REDACTED_CAPABILITY_TAGS).toHaveLength(10)
  })

  it('fails deterministically when a schema field is mutated (negative drift test)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-protocol-drift-'))
    tempDirs.push(tmpDir)

    for (const entry of fs.readdirSync(snapshotDir)) {
      fs.copyFileSync(path.join(snapshotDir, entry), path.join(tmpDir, entry))
    }

    // Mutate a field in sync-envelope.schema.json to simulate silent schema drift
    const envelopeSchemaPath = path.join(tmpDir, 'sync-envelope.schema.json')
    const raw = fs.readFileSync(envelopeSchemaPath, 'utf8')
    fs.writeFileSync(
      envelopeSchemaPath,
      raw.replace('"ola-sync-aad-v2"', '"ola-sync-aad-v99"'),
      'utf8'
    )

    let failed = false
    let stderrText = ''
    try {
      execFileSync(
        process.execPath,
        [scriptPath, '--snapshot-dir', tmpDir, '--skip-upstream', '--skip-shared'],
        { cwd: repoRoot, encoding: 'utf8', stdio: 'pipe' }
      )
    } catch (err: unknown) {
      failed = true
      const execErr = err as { stderr?: Buffer | string }
      stderrText = execErr.stderr ? String(execErr.stderr) : ''
    }

    expect(failed).toBe(true)
    expect(stderrText).toContain('SHA-256 drift in sync-envelope.schema.json')
    expect(stderrText).toContain('SYNC_AAD_V2_PREFIX drift')
  })

  it('verifies snapshot against Ola-admin check-protocol-contracts.mjs when sibling repo is present', () => {
    const adminScript = path.resolve(
      repoRoot,
      '..',
      'Ola-admin',
      'scripts',
      'check-protocol-contracts.mjs'
    )
    if (!fs.existsSync(adminScript)) {
      return
    }
    const output = execFileSync(process.execPath, [adminScript, '--check-snapshot', snapshotDir], {
      cwd: path.resolve(repoRoot, '..', 'Ola-admin'),
      encoding: 'utf8'
    })
    expect(output.toLowerCase()).toContain('ok')
  })
})
