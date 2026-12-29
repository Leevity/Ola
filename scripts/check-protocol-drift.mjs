#!/usr/bin/env node
/**
 * Protocol contract snapshot & drift verification script (WP-ARCH-3).
 *
 * Checks:
 *   1. `contracts/protocol/manifest.json` integrity (every listed file exists, byte size & SHA-256 match).
 *   2. JSON Schema (`*.schema.json`) and OpenAPI (`openapi.json`) structural validity.
 *   3. Cryptographic verification of `test-vectors.json` (AAD v1, AAD v2, AES-256-GCM envelope v2, subtask sig v1 digest).
 *   4. Cross-repo byte-for-byte SHA-256 check against `Ola-admin/docs/protocol/` when available on disk.
 *   5. TypeScript constants in `src/shared/protocol/frozen-protocol.ts` match frozen schemas.
 *   6. Delegates to `scripts/check-shared-contracts.mjs` (router-contract.v5.json, Ziwei core, brief writer).
 *
 * Options:
 *   --snapshot-dir <dir>   Override snapshot directory (useful for negative drift tests).
 *   --skip-upstream        Skip comparing against sibling Ola-admin/docs/protocol.
 *   --skip-shared          Skip invoking scripts/check-shared-contracts.mjs.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

function parseArgs(argv) {
  const opts = {
    snapshotDir: path.join(repoRoot, 'contracts', 'protocol'),
    upstreamDir:
      process.env.OLA_ADMIN_PROTOCOL_DIR ||
      path.resolve(repoRoot, '..', 'Ola-admin', 'docs', 'protocol'),
    skipUpstream: false,
    skipShared: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--snapshot-dir' && argv[i + 1]) {
      opts.snapshotDir = path.resolve(argv[i + 1])
      i += 1
    } else if (arg === '--upstream-dir' && argv[i + 1]) {
      opts.upstreamDir = path.resolve(argv[i + 1])
      i += 1
    } else if (arg === '--skip-upstream') {
      opts.skipUpstream = true
    } else if (arg === '--skip-shared') {
      opts.skipShared = true
    }
  }
  return opts
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function encodeLengthPrefixedParts(parts) {
  const chunks = []
  for (const part of parts) {
    const bytes = Buffer.from(part, 'utf8')
    const len = Buffer.allocUnsafe(4)
    len.writeUInt32BE(bytes.length, 0)
    chunks.push(len, bytes)
  }
  return Buffer.concat(chunks)
}

function extractTsStringArray(source, constName) {
  const re = new RegExp(`export const ${constName} = \\[([\\s\\S]*?)\\] as const`)
  const m = source.match(re)
  if (!m) return null
  const items = []
  const itemRe = /'([^']+)'/g
  let im
  while ((im = itemRe.exec(m[1])) !== null) {
    items.push(im[1])
  }
  return items
}

function extractTsStringConst(source, constName) {
  const re = new RegExp(`export const ${constName} = '([^']+)' as const`)
  const m = source.match(re)
  return m ? m[1] : null
}

function extractTsNumberConst(source, constName) {
  const re = new RegExp(`export const ${constName} = ([0-9_]+) as const`)
  const m = source.match(re)
  return m ? Number(m[1].replace(/_/g, '')) : null
}

const opts = parseArgs(process.argv.slice(2))
const errors = []

// 1. Manifest & file integrity
const manifestPath = path.join(opts.snapshotDir, 'manifest.json')
let manifest = null
if (!fs.existsSync(manifestPath)) {
  errors.push(`Missing manifest.json at ${manifestPath}`)
} else {
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!manifest.files || typeof manifest.files !== 'object') {
      errors.push('manifest.json missing "files" map')
    } else {
      for (const [filename, meta] of Object.entries(manifest.files)) {
        const filePath = path.join(opts.snapshotDir, filename)
        if (!fs.existsSync(filePath)) {
          errors.push(`Snapshot missing file listed in manifest: ${filename}`)
          continue
        }
        const buf = fs.readFileSync(filePath)
        const actualHash = sha256Buffer(buf)
        if (actualHash !== meta.sha256) {
          errors.push(`SHA-256 drift in ${filename}: manifest=${meta.sha256}, actual=${actualHash}`)
        }
        if (typeof meta.bytes === 'number' && buf.length !== meta.bytes) {
          errors.push(
            `Byte size drift in ${filename}: manifest=${meta.bytes}, actual=${buf.length}`
          )
        }
      }
    }
  } catch (err) {
    errors.push(`Failed parsing manifest.json: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// 2. Parse & validate schema / OpenAPI files
const parsedSchemas = {}
if (manifest?.files) {
  for (const filename of Object.keys(manifest.files)) {
    if (!filename.endsWith('.json')) continue
    const filePath = path.join(opts.snapshotDir, filename)
    if (!fs.existsSync(filePath)) continue
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'))
      parsedSchemas[filename] = data
      if (filename.endsWith('.schema.json')) {
        if (!data.$schema || !data.$defs || typeof data.$defs !== 'object') {
          errors.push(`${filename} must define "$schema" and "$defs"`)
        }
      } else if (filename === 'openapi.json') {
        if (
          !String(data.openapi || '').startsWith('3.1') ||
          !data.paths ||
          typeof data.paths !== 'object'
        ) {
          errors.push('openapi.json must be OpenAPI 3.1.x with a "paths" object')
        }
      }
    } catch (err) {
      errors.push(
        `Invalid JSON in ${filename}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
}

// 3. Cryptographic test-vectors verification
const vectors = parsedSchemas['test-vectors.json']
if (vectors) {
  try {
    // AAD v1
    const v1In = vectors.aadV1.input
    const aadV1Str = `${v1In.accountId}|${v1In.collection}|${v1In.recordId}|${v1In.baseVersion}`
    if (
      aadV1Str !== vectors.aadV1.utf8 ||
      Buffer.from(aadV1Str, 'utf8').toString('hex') !== vectors.aadV1.hex
    ) {
      errors.push('test-vectors.json aadV1 mismatch')
    }

    // AAD v2 + AES-256-GCM envelope v2
    const v2 = vectors.envelopeV2
    const aadV2Buf = encodeLengthPrefixedParts([
      'ola-sync-aad-v2',
      v2.input.accountId,
      v2.input.collection,
      v2.input.recordId,
      String(v2.input.baseVersion),
      String(v2.input.keyVersion),
      v2.input.nonce
    ])
    if (
      aadV2Buf.toString('hex') !== v2.aadV2Hex ||
      aadV2Buf.toString('base64') !== v2.aadV2Base64
    ) {
      errors.push('test-vectors.json envelopeV2 AAD mismatch')
    }
    const key = Buffer.from(v2.keyHex, 'hex')
    const nonce = Buffer.from(v2.nonceHex, 'hex')
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(aadV2Buf)
    const ct = Buffer.concat([
      cipher.update(Buffer.from(v2.plaintextUtf8, 'utf8')),
      cipher.final(),
      cipher.getAuthTag()
    ])
    if (ct.toString('base64') !== v2.envelope.ciphertext) {
      errors.push('test-vectors.json envelopeV2 AES-256-GCM ciphertext mismatch')
    }

    // Subtask signature v1 digest
    const st = vectors.subtaskSignatureV1
    const stInput = st.input
    const stEncoded = encodeLengthPrefixedParts([
      'ola-subtask-sig-v1',
      stInput.jobId,
      stInput.subtaskId,
      stInput.issuerDeviceId,
      stInput.issuedAt,
      stInput.nonce,
      String(stInput.fencingTerm),
      stInput.workspaceHash,
      stInput.payload
    ])
    const stDigest = sha256Buffer(stEncoded)
    if (stDigest !== st.signingDigestSha256Hex) {
      errors.push(`test-vectors.json subtaskSignatureV1 digest mismatch: got ${stDigest}`)
    }

    // Blob chunk AAD v1
    if (vectors.blobChunkAadV1) {
      const bc = vectors.blobChunkAadV1
      const aadStr = `ola-blob-chunk-v1|${bc.input.index}|${bc.input.totalBytes}`
      const aadBuf = Buffer.from(aadStr, 'utf8')
      if (
        aadStr !== bc.utf8 ||
        aadBuf.toString('hex') !== bc.hex ||
        aadBuf.toString('base64') !== bc.base64
      ) {
        errors.push('test-vectors.json blobChunkAadV1 mismatch')
      }
    }

    // DEK derivation v2
    if (vectors.dekDerivationV2) {
      const dk = vectors.dekDerivationV2
      const derived = Buffer.from(
        crypto.hkdfSync(
          'sha256',
          Buffer.from(dk.arkHex, 'hex'),
          Buffer.from(dk.saltUtf8, 'utf8'),
          Buffer.from(dk.infoUtf8, 'utf8'),
          dk.lengthBytes
        )
      )
      if (derived.toString('hex') !== dk.dekHex || derived.toString('base64') !== dk.dekBase64) {
        errors.push('test-vectors.json dekDerivationV2 mismatch')
      }
    }

    // X25519 key wrap v2
    if (vectors.x25519KeyWrapV2) {
      const xw = vectors.x25519KeyWrapV2
      const pkcs8Prefix = Buffer.from('302e020100300506032b656e04220420', 'hex')
      const spkiPrefix = Buffer.from('302a300506032b656e032100', 'hex')
      const ephPriv = crypto.createPrivateKey({
        key: Buffer.concat([pkcs8Prefix, Buffer.from(xw.ephemeralPrivateKeyHex, 'hex')]),
        format: 'der',
        type: 'pkcs8'
      })
      const recPub = crypto.createPublicKey({
        key: Buffer.concat([spkiPrefix, Buffer.from(xw.recipientPublicKeyBase64Url, 'base64url')]),
        format: 'der',
        type: 'spki'
      })
      const shared = crypto.diffieHellman({ privateKey: ephPriv, publicKey: recPub })
      const wrapKey = Buffer.from(
        crypto.hkdfSync(
          'sha256',
          shared,
          Buffer.from(xw.saltUtf8, 'utf8'),
          Buffer.from(xw.infoUtf8, 'utf8'),
          32
        )
      )
      const nonceBuf = Buffer.from(xw.nonceHex, 'hex')
      const xCipher = crypto.createCipheriv('aes-256-gcm', wrapKey, nonceBuf)
      xCipher.setAAD(Buffer.from(xw.infoUtf8, 'utf8'))
      const xCt = Buffer.concat([
        xCipher.update(Buffer.from(xw.plaintextKeyHex, 'hex')),
        xCipher.final(),
        xCipher.getAuthTag()
      ])
      const ephPub32 = Buffer.from(xw.ephemeralPublicKeyBase64Url, 'base64url')
      const wireB64 = Buffer.concat([ephPub32, nonceBuf, xCt]).toString('base64')
      if (wireB64 !== xw.wrappedKeyBase64) {
        errors.push('test-vectors.json x25519KeyWrapV2 mismatch')
      }
    }
  } catch (err) {
    errors.push(
      `test-vectors.json verification error: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

// 4. Compare against upstream Ola-admin/docs/protocol if present
if (!opts.skipUpstream && fs.existsSync(path.join(opts.upstreamDir, 'manifest.json'))) {
  try {
    const upstreamManifest = JSON.parse(
      fs.readFileSync(path.join(opts.upstreamDir, 'manifest.json'), 'utf8')
    )
    const localFiles = Object.keys(manifest?.files || {}).sort()
    const upstreamFiles = Object.keys(upstreamManifest.files || {}).sort()
    if (JSON.stringify(localFiles) !== JSON.stringify(upstreamFiles)) {
      errors.push(
        `Protocol file list drift vs Ola-admin: local=${JSON.stringify(localFiles)}, upstream=${JSON.stringify(upstreamFiles)}`
      )
    } else {
      for (const filename of upstreamFiles) {
        const localBuf = fs.readFileSync(path.join(opts.snapshotDir, filename))
        const upstreamBuf = fs.readFileSync(path.join(opts.upstreamDir, filename))
        if (sha256Buffer(localBuf) !== sha256Buffer(upstreamBuf)) {
          errors.push(`Snapshot file ${filename} drifted from Ola-admin/docs/protocol/${filename}`)
        }
      }
    }
  } catch (err) {
    errors.push(`Upstream comparison failed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// 5. Verify TypeScript constants in src/shared/protocol/frozen-protocol.ts
const frozenTsPath = path.join(repoRoot, 'src', 'shared', 'protocol', 'frozen-protocol.ts')
if (!fs.existsSync(frozenTsPath)) {
  errors.push('Missing src/shared/protocol/frozen-protocol.ts')
} else {
  const tsSource = fs.readFileSync(frozenTsPath, 'utf8')
  const common = parsedSchemas['common.schema.json']
  const syncEnv = parsedSchemas['sync-envelope.schema.json']
  const leases = parsedSchemas['leases-and-subtask.schema.json']
  const blobs = parsedSchemas['blobs-and-snapshots.schema.json']

  if (manifest?.protocolVersion) {
    const tsVer = extractTsStringConst(tsSource, 'FROZEN_PROTOCOL_VERSION')
    if (tsVer !== manifest.protocolVersion) {
      errors.push(
        `FROZEN_PROTOCOL_VERSION drift: ts=${tsVer}, manifest=${manifest.protocolVersion}`
      )
    }
  }
  if (syncEnv?.['x-aad-v2-spec']?.prefix) {
    const tsPrefix = extractTsStringConst(tsSource, 'SYNC_AAD_V2_PREFIX')
    if (tsPrefix !== syncEnv['x-aad-v2-spec'].prefix) {
      errors.push(
        `SYNC_AAD_V2_PREFIX drift: ts=${tsPrefix}, schema=${syncEnv['x-aad-v2-spec'].prefix}`
      )
    }
  }
  if (leases?.['x-subtask-signature-spec']?.prefix) {
    const tsPrefix = extractTsStringConst(tsSource, 'SUBTASK_SIGNATURE_V1_PREFIX')
    if (tsPrefix !== leases['x-subtask-signature-spec'].prefix) {
      errors.push(
        `SUBTASK_SIGNATURE_V1_PREFIX drift: ts=${tsPrefix}, schema=${leases['x-subtask-signature-spec'].prefix}`
      )
    }
  }
  if (blobs?.['x-blob-limits']?.maxChunkBytes) {
    const tsMax = extractTsNumberConst(tsSource, 'BLOB_MAX_CHUNK_BYTES')
    if (tsMax !== blobs['x-blob-limits'].maxChunkBytes) {
      errors.push(
        `BLOB_MAX_CHUNK_BYTES drift: ts=${tsMax}, schema=${blobs['x-blob-limits'].maxChunkBytes}`
      )
    }
  }
  if (leases?.$defs?.SubtaskCommandErrorCode?.enum) {
    const tsCodes = extractTsStringArray(tsSource, 'SUBTASK_COMMAND_ERROR_CODES')
    if (JSON.stringify(tsCodes) !== JSON.stringify(leases.$defs.SubtaskCommandErrorCode.enum)) {
      errors.push('SUBTASK_COMMAND_ERROR_CODES drifted from leases-and-subtask.schema.json')
    }
  }
  if (common?.$defs?.RedactedCapabilityTag?.enum) {
    const tsTags = extractTsStringArray(tsSource, 'REDACTED_CAPABILITY_TAGS')
    if (JSON.stringify(tsTags) !== JSON.stringify(common.$defs.RedactedCapabilityTag.enum)) {
      errors.push('REDACTED_CAPABILITY_TAGS drifted from common.schema.json')
    }
  }
}

// 6. Delegate to check-shared-contracts.mjs (router-contract.v5.json)
if (!opts.skipShared) {
  try {
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts', 'check-shared-contracts.mjs')], {
      cwd: repoRoot,
      stdio: 'pipe'
    })
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr).trim() : String(err)
    errors.push(`check-shared-contracts.mjs failed: ${stderr}`)
  }
}

if (errors.length > 0) {
  console.error('[check-protocol-drift] FAILED:')
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}

console.log(
  `[check-protocol-drift] OK — protocol v${manifest?.protocolVersion ?? 'unknown'} (${Object.keys(manifest?.files || {}).length} files, test vectors, TS constants, and router-contract v5 verified).`
)
