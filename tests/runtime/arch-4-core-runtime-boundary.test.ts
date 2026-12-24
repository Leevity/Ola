import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as coreRuntime from '../../packages/core-runtime/src/index'

const repoRoot = path.resolve(__dirname, '../..')
const boundaryScript = path.join(repoRoot, 'scripts', 'check-core-runtime-boundary.mjs')

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('WP-ARCH-4 @ola/core-runtime boundary & zero-electron-import verification', () => {
  it('passes check-core-runtime-boundary.mjs with zero electron imports', () => {
    const output = execFileSync(process.execPath, [boundaryScript], {
      cwd: repoRoot,
      encoding: 'utf8'
    })
    expect(output).toContain('[check-core-runtime-boundary] OK')
    expect(output).toContain('0 electron imports')
  })

  it('rejects any forbidden electron import in a scanned core-runtime file (negative test)', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-arch4-neg-'))
    tempDirs.push(tmpDir)
    const badFile = path.join(tmpDir, 'bad-core.ts')
    fs.writeFileSync(badFile, "import { app } from 'electron'\nexport const x = app\n", 'utf8')

    let failed = false
    let stderrText = ''
    try {
      execFileSync(process.execPath, [boundaryScript, '--scan-file', badFile], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: 'pipe'
      })
    } catch (err: unknown) {
      failed = true
      const execErr = err as { stderr?: Buffer | string }
      stderrText = execErr.stderr ? String(execErr.stderr) : ''
    }

    expect(failed).toBe(true)
    expect(stderrText).toContain('forbidden `electron` import')
  })

  it('exports core crypto, signing, fencing, blob, and host adapter APIs in pure Node.js', () => {
    expect(typeof coreRuntime.encryptAccountSyncEnvelopeV2).toBe('function')
    expect(typeof coreRuntime.rotateDekOnDeviceRevocation).toBe('function')
    expect(typeof coreRuntime.signSubtaskEnvelope).toBe('function')
    expect(typeof coreRuntime.verifySubtaskEnvelope).toBe('function')
    expect(typeof coreRuntime.evaluateExecutionPolicy).toBe('function')
    expect(typeof coreRuntime.FencingTermStore).toBe('function')
    expect(typeof coreRuntime.uploadEncryptedBlob).toBe('function')
    expect(typeof coreRuntime.createAndCommitSnapshot).toBe('function')
    expect(typeof coreRuntime.HardenedSecretVault).toBe('function')
    expect(coreRuntime.FROZEN_PROTOCOL_VERSION).toBe('1.0.0')

    // Host adapter contract check (headless ola-node shell)
    const adapter: coreRuntime.CoreRuntimeHostAdapters = {
      runtimeKind: 'headless-ola-node',
      secrets: {
        getStorageMode: () => 'systemd-credential',
        getSecret: () => null,
        setSecret: () => undefined,
        deleteSecret: () => false
      },
      fs: {
        readFile: async (p) => fs.promises.readFile(p),
        writeFileAtomic: async (p, d) => fs.promises.writeFile(p, d),
        realpath: async (p) => fs.promises.realpath(p),
        exists: async (p) => fs.existsSync(p)
      }
    }
    expect(adapter.runtimeKind).toBe('headless-ola-node')
  })
})
