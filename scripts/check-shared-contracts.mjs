#!/usr/bin/env node
/**
 * Shared contract verification script (WP-3.3).
 * Checks:
 *   1. contracts/router-contract.v5.json validity & version compatibility (v5/v4/v3)
 *   2. src/shared/local-llm/router-contract.ts sync with contracts/router-contract.v5.json
 *   3. Ziwei core artifact availability & required exports
 *   4. Unified brief writer module presence
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildDesktopRouterContractTs, loadRouterContractV5 } from './sync-router-contract.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)

const errors = []

// 1. Router contract v5 single-source validation
try {
  const { sha256, parsed } = loadRouterContractV5()
  if (parsed.toolContractVersion !== 'v5') {
    errors.push(
      `Expected toolContractVersion "v5", got ${JSON.stringify(parsed.toolContractVersion)}`
    )
  }
  for (const v of ['v5', 'v4', 'v3']) {
    if (!Array.isArray(parsed.compatibleVersions) || !parsed.compatibleVersions.includes(v)) {
      errors.push(`compatibleVersions missing required version ${v}`)
    }
  }
  if (!parsed.prompts?.desktop || !parsed.prompts?.mobile) {
    errors.push('prompts.desktop and prompts.mobile are required')
  }
  if (!Array.isArray(parsed.toolsets?.desktop) || parsed.toolsets.desktop.length === 0) {
    errors.push('toolsets.desktop must be a non-empty array')
  }
  if (!Array.isArray(parsed.toolsets?.mobile) || parsed.toolsets.mobile.length === 0) {
    errors.push('toolsets.mobile must be a non-empty array')
  }

  // 2. Desktop generated TS sync check
  const desktopTsPath = path.join(repoRoot, 'src', 'shared', 'local-llm', 'router-contract.ts')
  const expectedTs = buildDesktopRouterContractTs(parsed, sha256)
  const actualTs = fs.existsSync(desktopTsPath) ? fs.readFileSync(desktopTsPath, 'utf8') : ''
  if (actualTs !== expectedTs) {
    errors.push(
      'src/shared/local-llm/router-contract.ts is out of sync with contracts/router-contract.v5.json (run `node scripts/sync-router-contract.mjs`)'
    )
  }
} catch (err) {
  errors.push(`Router contract check failed: ${err instanceof Error ? err.message : String(err)}`)
}

// 3. Ziwei core artifact check
const ziweiCorePath = path.join(
  repoRoot,
  'resources',
  'extensions',
  'ola-ziwei',
  'vendor',
  'ziwei-core.cjs'
)
if (!fs.existsSync(ziweiCorePath)) {
  errors.push(`Missing Ziwei core artifact: ${path.relative(repoRoot, ziweiCorePath)}`)
} else {
  try {
    const core = require(ziweiCorePath)
    for (const fn of ['validateBirthProfile', 'computeNatalChart', 'computeDailyFortune']) {
      if (typeof core[fn] !== 'function') {
        errors.push(`ziwei-core.cjs missing export: ${fn}`)
      }
    }
  } catch (err) {
    errors.push(
      `Failed loading ziwei-core.cjs: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

// 4. Unified brief sync schema check
const briefWriterPath = path.join(repoRoot, 'src', 'main', 'cron', 'brief-sync-writer.ts')
if (!fs.existsSync(briefWriterPath)) {
  errors.push('Missing src/main/cron/brief-sync-writer.ts')
}

if (errors.length > 0) {
  console.error('[check-shared-contracts] FAILED:')
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}

console.log(
  '[check-shared-contracts] OK — router-contract v5, Ziwei core, and brief schema verified.'
)
