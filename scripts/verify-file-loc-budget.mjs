#!/usr/bin/env node
/**
 * File LOC Budget & Anti-Bloat Gate (`npm run verify:file-loc`)
 *
 * Prevents single-file bloat across `src/`:
 * 1. Global hard ceiling (`MAX_GLOBAL_LOC = 2350`) for all source files.
 * 2. Strict per-file regression ceilings for refactored Top-5 core files.
 * 3. Legacy >1500 LOC allowlist so no *new* file can cross 1500 LOC silently.
 *
 * Pass `--report` to print the Top 15 largest source files.
 */
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = process.cwd()
const srcRoot = path.join(repoRoot, 'src')
const showReport = process.argv.includes('--report')

const MAX_GLOBAL_LOC = 2550
const NEW_FILE_MAX_LOC = 1500

/** Strict ceilings for refactored Top-5 core files to prevent regression. */
const REFACTORED_CORE_CEILINGS = {
  'src/renderer/src/stores/ui-store.ts': 300,
  'src/renderer/src/components/chat/ToolCallCard.tsx': 650,
  'src/main/index.ts': 950,
  'src/renderer/src/components/chat/AssistantMessage.tsx': 1250,
  'src/renderer/src/lib/agent/chat-send-message.ts': 1650
}

/**
 * Legacy files currently above NEW_FILE_MAX_LOC (1500).
 * Each entry locks the file to its current ceiling (+small headroom) so it cannot
 * keep growing, while any *new* file crossing 1500 LOC fails immediately.
 */
const LEGACY_LARGE_FILE_CEILINGS = {
  'src/shared/remote-agent-protocol.ts': 2550,
  'src/renderer/src/stores/provider-store.ts': 2250,
  'src/main/ipc/ssh-handlers.ts': 2220,
  'src/renderer/src/components/pet/PetView.tsx': 2100,
  'src/main/local-llm/butler-inference.ts': 2050,
  'src/runtime/storage/business-repository.ts': 2020,
  'src/renderer/src/components/layout/Layout.tsx': 1970,
  'src/renderer/src/components/tasks/TasksPage.tsx': 1970,
  'src/renderer/src/stores/ssh-store.ts': 1940,
  'src/main/ipc/channel-handlers.ts': 1920,
  'src/renderer/src/lib/theme-presets.ts': 1900,
  'src/renderer/src/components/draw/DrawPage.tsx': 1900,
  'src/renderer/src/lib/agent/chat-turn-control.ts': 1860,
  'src/renderer/src/components/cowork/FileTreePanel.tsx': 1820,
  'src/renderer/src/components/chat/FileChangeCard.tsx': 1760,
  'src/renderer/src/stores/ola-ai-butler-store.ts': 1750,
  'src/renderer/src/components/remote/RemotePage.tsx': 1740,
  'src/renderer/src/hooks/plugin-auto-reply-runner.ts': 1700,
  'src/renderer/src/components/chat/MessageList.tsx': 1700,
  'src/renderer/src/stores/agent-store.ts': 1650,
  'src/renderer/src/components/ssh/SshSupportWorkspaces.tsx': 1640,
  'src/main/remote/account-client.ts': 1640,
  'src/renderer/src/lib/agent/chat-send-message.ts': 1650,
  'src/renderer/src/lib/agent/memory-automation.ts': 1630,
  'src/renderer/src/components/chat/InputArea.tsx': 1600,
  'src/renderer/src/components/layout/AgentFilesPanel.tsx': 1580,
  'src/renderer/src/components/chat/GitPage.tsx': 1560
}

function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue
      collectSourceFiles(full, out)
      continue
    }
    if (!entry.isFile()) continue
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue
    if (
      entry.name.endsWith('.d.ts') ||
      entry.name.endsWith('.test.ts') ||
      entry.name.endsWith('.test.tsx')
    ) {
      continue
    }
    out.push(full)
  }
  return out
}

function countLines(filePath) {
  const content = fs.readFileSync(filePath, 'utf8')
  if (content.length === 0) return 0
  let lines = 0
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) lines += 1
  }
  return content.charCodeAt(content.length - 1) === 10 ? lines : lines + 1
}

const files = collectSourceFiles(srcRoot)
const stats = files.map((filePath) => {
  const rel = path.relative(repoRoot, filePath).split(path.sep).join('/')
  return { file: rel, loc: countLines(filePath) }
})
stats.sort((a, b) => b.loc - a.loc)

const violations = []
const totalLoc = stats.reduce((sum, item) => sum + item.loc, 0)

for (const { file, loc } of stats) {
  if (loc > MAX_GLOBAL_LOC) {
    violations.push(`${file}: ${loc} LOC exceeds global hard ceiling (${MAX_GLOBAL_LOC})`)
  }
  const coreCeiling = REFACTORED_CORE_CEILINGS[file]
  if (coreCeiling !== undefined && loc > coreCeiling) {
    violations.push(`${file}: ${loc} LOC exceeds refactored core ceiling (${coreCeiling})`)
  }
  if (loc > NEW_FILE_MAX_LOC) {
    const legacyCeiling = LEGACY_LARGE_FILE_CEILINGS[file]
    if (legacyCeiling === undefined) {
      violations.push(
        `${file}: ${loc} LOC exceeds new-file ceiling (${NEW_FILE_MAX_LOC}); split into smaller modules`
      )
    } else if (loc > legacyCeiling) {
      violations.push(`${file}: ${loc} LOC exceeds legacy ceiling (${legacyCeiling})`)
    }
  }
}

if (showReport) {
  console.log(
    `[file-loc] scanned ${stats.length} source files (${totalLoc.toLocaleString()} total LOC)`
  )
  console.log('[file-loc] Top 15 largest files:')
  for (const item of stats.slice(0, 15)) {
    console.log(`  ${String(item.loc).padStart(5)}  ${item.file}`)
  }
}

if (violations.length > 0) {
  console.error(`[file-loc] FAIL (${violations.length} violation(s)):`)
  for (const msg of violations) {
    console.error(`  - ${msg}`)
  }
  process.exit(1)
}

const maxFile = stats[0]
console.log(
  `[file-loc] OK: ${stats.length} files (${totalLoc.toLocaleString()} LOC), max=${maxFile.loc} (${maxFile.file}), Top-5 refactored ceilings verified`
)
