#!/usr/bin/env node
/**
 * WP-ARCH-4: Zero-`electron`-Import Boundary Checker for `@ola/core-runtime` & `ola-node`.
 *
 * Scans all core-runtime and headless `ola-node` source directories/files to guarantee
 * zero static or dynamic imports of `electron`.
 *
 * Options:
 *   --scan-file <path>   Scan a single file instead of default core-runtime targets (for negative tests).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const DEFAULT_TARGETS = [
  'packages/core-runtime/src',
  'src/node',
  'src/shared/protocol',
  'src/shared/orchestrator',
  'src/main/orchestrator',
  'src/main/sync/account-sync-crypto.ts',
  'src/main/sync/hierarchical-key-manager.ts',
  'src/main/sync/encrypted-blob-store.ts',
  'src/main/sync/snapshot-compaction-client.ts',
  'src/main/credentials/hardened-secret-vault.ts'
]

const ELECTRON_IMPORT_PATTERNS = [
  /\bfrom\s+['"]electron(?:\/[^'"]*)?['"]/,
  /\brequire\s*\(\s*['"]electron(?:\/[^'"]*)?['"]\s*\)/,
  /\bimport\s*\(\s*['"]electron(?:\/[^'"]*)?['"]\s*\)/
]

function collectTsFiles(targetPath, acc) {
  if (!fs.existsSync(targetPath)) return
  const st = fs.statSync(targetPath)
  if (st.isFile()) {
    if (/\.(ts|tsx|mts|js|mjs|cjs)$/.test(targetPath)) {
      acc.push(targetPath)
    }
    return
  }
  if (st.isDirectory()) {
    for (const entry of fs.readdirSync(targetPath)) {
      if (entry === 'node_modules' || entry === 'dist') continue
      collectTsFiles(path.join(targetPath, entry), acc)
    }
  }
}

const args = process.argv.slice(2)
let scanFiles = []
const scanFileIdx = args.indexOf('--scan-file')
if (scanFileIdx !== -1 && args[scanFileIdx + 1]) {
  scanFiles = [path.resolve(args[scanFileIdx + 1])]
} else {
  for (const rel of DEFAULT_TARGETS) {
    collectTsFiles(path.join(repoRoot, rel), scanFiles)
  }
}

const violations = []
for (const filePath of scanFiles) {
  const content = fs.readFileSync(filePath, 'utf8')
  const lines = content.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^\s*(\/\/|\*)/.test(line)) continue
    for (const pattern of ELECTRON_IMPORT_PATTERNS) {
      if (pattern.test(line)) {
        violations.push(`${path.relative(repoRoot, filePath)}:${i + 1}: ${line.trim()}`)
      }
    }
  }
}

if (violations.length > 0) {
  console.error('[check-core-runtime-boundary] FAILED — forbidden `electron` import(s) found:')
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(
  `[check-core-runtime-boundary] OK — ${scanFiles.length} core-runtime & ola-node files verified with 0 electron imports.`
)
