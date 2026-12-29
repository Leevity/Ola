import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { generateDeviceCryptoIdentity } from '../../src/main/sync/hierarchical-key-manager'
import {
  computeSubtaskSigningDigest,
  generateSubtaskNonce,
  signSubtaskEnvelope,
  SubtaskNonceReplayCache,
  verifySubtaskEnvelope,
  type IssuerDeviceKeyInfo,
  type UnsignedSubtaskEnvelope
} from '../../src/main/orchestrator/subtask-command-security'
import {
  CommandTimeoutError,
  evaluateExecutionPolicy,
  isPathInsideWorkspace,
  runWithCommandTimeout
} from '../../src/main/orchestrator/execution-policy-engine'

const vectorsPath = path.resolve(__dirname, '../../contracts/protocol/test-vectors.json')
const vectors = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'))

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('WP-SEC-2 subtask Ed25519 signing, anti-replay, policy engine & systemd hardening', () => {
  it('matches frozen test-vectors.json subtaskSignatureV1 digest byte-for-byte', () => {
    const digest = computeSubtaskSigningDigest(vectors.subtaskSignatureV1.input)
    expect(digest.toString('hex')).toBe(vectors.subtaskSignatureV1.signingDigestSha256Hex)
  })

  it('accepts valid signed subtask and rejects unsigned, tampered, expired, replayed, and revoked-issuer commands', () => {
    const dev = generateDeviceCryptoIdentity()
    const keyMap = new Map<string, IssuerDeviceKeyInfo>([
      [
        'dev-coord-1',
        { deviceId: 'dev-coord-1', signingPublicKey: dev.signingPublicKey, status: 'active' }
      ]
    ])
    const nonceCache = new SubtaskNonceReplayCache()
    const nowMs = Date.parse('2026-12-24T12:00:00Z')

    const baseUnsigned: UnsignedSubtaskEnvelope = {
      jobId: 'dag-01',
      subtaskId: 'step-build',
      issuerDeviceId: 'dev-coord-1',
      issuedAt: '2026-12-24T12:00:00Z',
      nonce: generateSubtaskNonce(),
      fencingTerm: 1,
      workspaceHash: 'a'.repeat(64),
      payload: Buffer.from('{"cmd":"npm test"}').toString('base64')
    }

    // 1. Unsigned command -> UNSIGNED_COMMAND
    const unsignedRes = verifySubtaskEnvelope(baseUnsigned, {
      resolveIssuerKey: (id) => keyMap.get(id) ?? null,
      nonceCache,
      nowMs
    })
    expect(unsignedRes.ok).toBe(false)
    if (!unsignedRes.ok) expect(unsignedRes.code).toBe('UNSIGNED_COMMAND')

    // 2. Valid signed command -> OK
    const signed = signSubtaskEnvelope(baseUnsigned, dev.signingPrivateKey)
    const okRes = verifySubtaskEnvelope(signed, {
      resolveIssuerKey: (id) => keyMap.get(id) ?? null,
      nonceCache,
      nowMs
    })
    expect(okRes.ok).toBe(true)

    // 3. Replaying same signed command -> COMMAND_REPLAYED
    const replayRes = verifySubtaskEnvelope(signed, {
      resolveIssuerKey: (id) => keyMap.get(id) ?? null,
      nonceCache,
      nowMs
    })
    expect(replayRes.ok).toBe(false)
    if (!replayRes.ok) expect(replayRes.code).toBe('COMMAND_REPLAYED')

    // 4. Tampered payload -> INVALID_SIGNATURE
    const tampered = {
      ...signSubtaskEnvelope(
        { ...baseUnsigned, nonce: generateSubtaskNonce() },
        dev.signingPrivateKey
      ),
      payload: Buffer.from('{"cmd":"rm -rf /"}').toString('base64')
    }
    const tamperRes = verifySubtaskEnvelope(tampered, {
      resolveIssuerKey: (id) => keyMap.get(id) ?? null,
      nonceCache,
      nowMs
    })
    expect(tamperRes.ok).toBe(false)
    if (!tamperRes.ok) expect(tamperRes.code).toBe('INVALID_SIGNATURE')

    // 5. Expired command (> 5m old) -> COMMAND_EXPIRED
    const expired = signSubtaskEnvelope(
      { ...baseUnsigned, nonce: generateSubtaskNonce(), issuedAt: '2026-12-24T11:50:00Z' },
      dev.signingPrivateKey
    )
    const expiredRes = verifySubtaskEnvelope(expired, {
      resolveIssuerKey: (id) => keyMap.get(id) ?? null,
      nonceCache,
      nowMs
    })
    expect(expiredRes.ok).toBe(false)
    if (!expiredRes.ok) expect(expiredRes.code).toBe('COMMAND_EXPIRED')

    // 6. Revoked issuer device -> ISSUER_DEVICE_REVOKED
    keyMap.set('dev-coord-1', {
      deviceId: 'dev-coord-1',
      signingPublicKey: dev.signingPublicKey,
      status: 'revoked'
    })
    const fromRevoked = signSubtaskEnvelope(
      { ...baseUnsigned, nonce: generateSubtaskNonce() },
      dev.signingPrivateKey
    )
    const revokedRes = verifySubtaskEnvelope(fromRevoked, {
      resolveIssuerKey: (id) => keyMap.get(id) ?? null,
      nonceCache,
      nowMs
    })
    expect(revokedRes.ok).toBe(false)
    if (!revokedRes.ok) expect(revokedRes.code).toBe('ISSUER_DEVICE_REVOKED')
  })

  it('blocks workspace traversal and symlink escapes with WORKSPACE_ESCAPE_DENIED, and gates destructive/credential ops', () => {
    const ws = makeTempDir('ola-sec2-ws-')
    const outside = makeTempDir('ola-sec2-out-')
    const outsideFile = path.join(outside, 'secret.txt')
    fs.writeFileSync(outsideFile, 'outside', 'utf8')
    const escapeLink = path.join(ws, 'escape-link')
    fs.symlinkSync(outsideFile, escapeLink)

    expect(isPathInsideWorkspace(ws, path.join(ws, 'src', 'index.ts'))).toBe(true)
    expect(isPathInsideWorkspace(ws, path.join(ws, '..', 'etc', 'passwd'))).toBe(false)
    expect(isPathInsideWorkspace(ws, escapeLink)).toBe(false)

    const escapeDecision = evaluateExecutionPolicy({
      workspaceRoot: ws,
      targetPaths: [escapeLink]
    })
    expect(escapeDecision.allowed).toBe(false)
    if (!escapeDecision.allowed) expect(escapeDecision.code).toBe('WORKSPACE_ESCAPE_DENIED')

    const destructiveDecision = evaluateExecutionPolicy({
      workspaceRoot: ws,
      commandLine: 'rm -rf ./dist'
    })
    expect(destructiveDecision.allowed).toBe(false)
    if (!destructiveDecision.allowed) expect(destructiveDecision.code).toBe('APPROVAL_REQUIRED')

    const approvedDestructive = evaluateExecutionPolicy({
      workspaceRoot: ws,
      commandLine: 'rm -rf ./dist',
      approvedByUser: true
    })
    expect(approvedDestructive.allowed).toBe(true)
  })

  it('enforces execution timeout guard and verifies hardened ola-node.service directives', async () => {
    await expect(
      runWithCommandTimeout(() => new Promise((resolve) => setTimeout(resolve, 500)), 25)
    ).rejects.toThrow(CommandTimeoutError)

    const serviceText = fs.readFileSync(
      path.resolve(__dirname, '../../packaging/ola-node/ola-node.service'),
      'utf8'
    )
    expect(serviceText).toContain('User=ola-node')
    expect(serviceText).toContain('NoNewPrivileges=yes')
    expect(serviceText).toContain('ProtectSystem=strict')
    expect(serviceText).toContain('PrivateTmp=yes')
    expect(serviceText).toContain('ProtectHome=yes')
    expect(serviceText).toContain('RestrictSUIDSGID=yes')
    expect(serviceText).toContain('LoadCredential=ola-access-token')
    expect(serviceText).toContain('MemoryMax=')
    expect(serviceText).toContain('CPUQuota=')
  })
})
