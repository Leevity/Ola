#!/usr/bin/env node
/**
 * Syncs `contracts/router-contract.v5.json` into:
 *   1. `src/shared/local-llm/router-contract.ts` (Desktop TypeScript module)
 *   2. Optional `--print-mobile` stdout output for `ola-mobile/src/shared/local-llm/router-contract.json`
 *      (Note: never writes outside the Ola repository.)
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const sourcePath = path.join(repoRoot, 'contracts', 'router-contract.v5.json')
const desktopTargetPath = path.join(repoRoot, 'src', 'shared', 'local-llm', 'router-contract.ts')

export function loadRouterContractV5() {
  const raw = fs.readFileSync(sourcePath, 'utf8')
  const sha256 = crypto.createHash('sha256').update(raw, 'utf8').digest('hex')
  const parsed = JSON.parse(raw)
  return { raw, sha256, parsed }
}

export function buildDesktopRouterContractTs(parsed, sha256) {
  const desktopToolsJson = JSON.stringify(parsed.toolsets.desktop, null, 2)
  const mobileToolsJson = JSON.stringify(parsed.toolsets.mobile, null, 2)
  const compatJson = JSON.stringify(parsed.compatibleVersions)
  return `/**
 * GENERATED FILE — DO NOT EDIT DIRECTLY.
 * Source of truth: contracts/router-contract.v5.json
 * Regenerate via: node scripts/sync-router-contract.mjs
 *
 * Boundary rule: pure TypeScript shared module.
 */

export interface RouterToolContract {
  type: 'function'
  function: {
    name: string
    description: string
  }
}

export const ROUTER_CONTRACT_SCHEMA_VERSION = ${JSON.stringify(parsed.schemaVersion)} as const
export const ROUTER_CONTRACT_VERSION = ${JSON.stringify(parsed.toolContractVersion)} as const
export const ROUTER_COMPATIBLE_VERSIONS: readonly string[] = ${compatJson} as const
export const ROUTER_CONTRACT_SHA256 = ${JSON.stringify(sha256)} as const
export const ROUTER_CHAT_TEMPLATE = ${JSON.stringify(parsed.chatTemplate)} as const

export const ROUTER_SYSTEM_PROMPT = ${JSON.stringify(parsed.prompts.desktop)}

export const MOBILE_ROUTER_SYSTEM_PROMPT = ${JSON.stringify(parsed.prompts.mobile)}

export const ROUTER_TOOLS: readonly RouterToolContract[] = ${desktopToolsJson}

export const MOBILE_ROUTER_TOOLS: readonly RouterToolContract[] = ${mobileToolsJson}

export function isCompatibleRouterContractVersion(version: string | null | undefined): boolean {
  if (!version) return false
  return ROUTER_COMPATIBLE_VERSIONS.includes(version.trim())
}
`
}

export function buildMobileRouterContractJson(parsed, sha256) {
  return (
    JSON.stringify(
      {
        schemaVersion: parsed.schemaVersion,
        toolContractVersion: parsed.toolContractVersion,
        compatibleVersions: parsed.compatibleVersions,
        sourceContractSha256: sha256,
        systemPrompt: parsed.prompts.mobile,
        chatTemplate: parsed.chatTemplate,
        tools: parsed.toolsets.mobile
      },
      null,
      2
    ) + '\n'
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const printMobile = process.argv.includes('--print-mobile')
  const checkOnly = process.argv.includes('--check')
  const { sha256, parsed } = loadRouterContractV5()
  const tsContent = buildDesktopRouterContractTs(parsed, sha256)

  if (printMobile) {
    process.stdout.write(buildMobileRouterContractJson(parsed, sha256))
    process.exit(0)
  }

  if (checkOnly) {
    const existing = fs.existsSync(desktopTargetPath)
      ? fs.readFileSync(desktopTargetPath, 'utf8')
      : ''
    if (existing !== tsContent) {
      console.error(
        '[sync-router-contract] Drift detected in src/shared/local-llm/router-contract.ts'
      )
      process.exit(1)
    }
    console.log(
      '[sync-router-contract] Desktop router-contract.ts is in sync with contracts/router-contract.v5.json'
    )
    process.exit(0)
  }

  fs.writeFileSync(desktopTargetPath, tsContent, 'utf8')
  console.log(
    `[sync-router-contract] Updated ${path.relative(repoRoot, desktopTargetPath)} (version=${parsed.toolContractVersion}, sha256=${sha256.slice(0, 12)})`
  )
}
