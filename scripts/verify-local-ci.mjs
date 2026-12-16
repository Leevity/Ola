/**
 * Local mirror of the CI `quality`, `migration-exit`, and `desktop-smoke` jobs.
 *
 * `npm run build` only runs typecheck + electron-vite + runtime:build, while CI also runs
 * lint/format, strict i18n, all source-contract verification scripts, the runtime tests,
 * the inverted migration-exit ledger gate, and two real Electron smoke flows. This script
 * runs the same sequence locally and keeps going after a failing step so every stale contract
 * is visible in one pass instead of surfacing one per GitHub Actions run.
 *
 * It also removes inherited ELECTRON_RUN_AS_NODE (some shells export it, which makes
 * `require('electron').app` undefined), redirects smoke evidence to a temp directory (and
 * cleans it up on pass), and parallelizes independent `verify:ci-core` contract checks.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'

const rawArgs = process.argv.slice(2)
const flags = new Set()
let requestedConcurrency

for (let index = 0; index < rawArgs.length; index += 1) {
  const arg = rawArgs[index]
  if (arg === '--concurrency' && index + 1 < rawArgs.length) {
    requestedConcurrency = Number.parseInt(rawArgs[index + 1], 10)
    index += 1
    continue
  }
  if (arg.startsWith('--concurrency=')) {
    requestedConcurrency = Number.parseInt(arg.slice('--concurrency='.length), 10)
    continue
  }
  flags.add(arg)
}

if (flags.has('--help') || flags.has('-h')) {
  console.log(`Usage: npm run verify:local-ci -- [options]

Runs the CI quality, migration-exit, and Electron desktop-smoke gates locally.
A failing step does not stop later checks unless --bail is given.

Options:
  --fast                skip npm audit and desktop-smoke (fast pre-push / iteration mode)
  --skip-smoke          skip desktop-smoke (keeps npm audit)
  --skip-audit          skip npm audit (offline or registry unavailable)
  --skip-runtime-tests  skip test:runtime
  --with-runtime-tests  also run test:runtime on Windows; POSIX-only host tests may fail
  --with-desktop-engine also run desktop-engine verification & tests
  --concurrency <N>     parallel workers for verify:ci-core (default: auto, 1 with --verbose/--bail)
  --verbose             stream child output live instead of printing a failure tail
  --bail                stop at the first failing step
`)
  process.exit(0)
}

const defaultConcurrency = Math.min(6, Math.max(2, Math.floor(cpus().length / 2)))
const parsedConcurrency =
  Number.isFinite(requestedConcurrency) && requestedConcurrency >= 1
    ? requestedConcurrency
    : defaultConcurrency

const options = {
  verbose: flags.has('--verbose'),
  bail: flags.has('--bail'),
  fast: flags.has('--fast'),
  skipSmoke: flags.has('--fast') || flags.has('--skip-smoke'),
  skipAudit: flags.has('--fast') || flags.has('--skip-audit'),
  withDesktopEngine: flags.has('--with-desktop-engine') || flags.has('--with-agent-desktop'),
  skipRuntimeTests:
    flags.has('--skip-runtime-tests') ||
    (process.platform === 'win32' && !flags.has('--with-runtime-tests')),
  concurrency: flags.has('--verbose') || flags.has('--bail') ? 1 : parsedConcurrency
}

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
const packageScripts = packageJson.scripts ?? {}
const verifyCoreCommand =
  packageScripts['verify:ci-core:serial'] ?? packageScripts['verify:ci-core']
if (typeof verifyCoreCommand !== 'string') {
  throw new Error('package.json is missing scripts.verify:ci-core:serial / verify:ci-core')
}
const allVerifyCoreScripts = [...verifyCoreCommand.matchAll(/npm run ([A-Za-z0-9:_-]+)/g)].map(
  ([, script]) => script
)
if (allVerifyCoreScripts.length === 0) {
  throw new Error('verify:ci-core did not contain any `npm run <script>` entries')
}
// `typecheck:runtime` already runs in the `quality` group right before `verify:ci-core`.
const verifyCoreScripts = allVerifyCoreScripts.filter((script) => script !== 'typecheck:runtime')

const runtimeTestsSkip = options.skipRuntimeTests
  ? flags.has('--skip-runtime-tests')
    ? '--skip-runtime-tests'
    : 'Windows host lacks POSIX symlink/chmod/PATH semantics; pass --with-runtime-tests to force'
  : undefined

const smokeSkip = options.skipSmoke ? (options.fast ? '--fast' : '--skip-smoke') : undefined

const evidenceDir = options.skipSmoke
  ? undefined
  : join(tmpdir(), `ola-local-ci-evidence-${process.pid}`)
if (evidenceDir) {
  mkdirSync(evidenceDir, { recursive: true })
}
const smokeEnv = evidenceDir ? { OLA_E2E_EVIDENCE_DIR: evidenceDir } : {}
const smokeStep = (id, needsDisplay = false) => ({
  id,
  npmArgs: ['run', id],
  env: smokeEnv,
  needsDisplay,
  skip: smokeSkip
})

function validateMigrationExit(result) {
  if (result.code === 0) {
    return {
      ok: false,
      reason:
        'verify:ts-migration-exit unexpectedly passed; remove this inverted gate consciously once every entry is accepted with evidence.'
    }
  }
  const lines = result.output.replace(/\r\n/g, '\n').split('\n')
  const summaryLine = [...lines]
    .reverse()
    .find((line) => line.startsWith('TS migration exit summary: '))
  if (!summaryLine) {
    return {
      ok: false,
      reason: 'verify:ts-migration-exit emitted no structured summary; the gate script is broken.'
    }
  }
  let summary
  try {
    summary = JSON.parse(summaryLine.slice('TS migration exit summary: '.length))
  } catch (error) {
    return {
      ok: false,
      reason: `Failed to parse TS migration exit summary JSON: ${String(error)}`
    }
  }
  if (!(summary.openEntries > 0)) {
    return {
      ok: false,
      reason:
        'exit gate failed without open ledger entries; fix the failure instead of accepting it.'
    }
  }
  if (summary.otherFailures !== 0) {
    return {
      ok: false,
      reason: `exit gate has ${summary.otherFailures} failures beyond open entries and unbuilt assets.`
    }
  }
  return {
    ok: true,
    detail: `expected fail: ${summary.openEntries} open entries, 0 otherFailures`
  }
}

const groups = [
  {
    name: 'quality',
    steps: [
      {
        id: 'npm audit',
        npmArgs: ['audit', '--omit=dev', '--audit-level=high'],
        skip: options.skipAudit ? (options.fast ? '--fast' : '--skip-audit') : undefined
      },
      { id: 'typecheck', npmArgs: ['run', 'typecheck'] },
      { id: 'typecheck:runtime', npmArgs: ['run', 'typecheck:runtime'] },
      { id: 'verify:ts-migration-ledger', npmArgs: ['run', 'verify:ts-migration-ledger'] },
      {
        id: 'test:runtime',
        npmArgs: ['run', 'test:runtime'],
        skip: runtimeTestsSkip
      },
      { id: 'runtime:build', npmArgs: ['run', 'runtime:build'] },
      { id: 'lint:ci', npmArgs: ['run', 'lint:ci'] },
      { id: 'format:check', npmArgs: ['run', 'format:check'] }
    ]
  },
  {
    name: `verify:ci-core (${verifyCoreScripts.length} scripts, concurrency=${options.concurrency})`,
    parallel: options.concurrency > 1,
    steps: verifyCoreScripts.map((script) => ({ id: script, npmArgs: ['run', script] }))
  },
  {
    name: 'migration-exit',
    steps: [
      {
        id: 'verify:ts-migration-exit',
        npmArgs: ['run', 'verify:ts-migration-exit'],
        validateResult: validateMigrationExit
      }
    ]
  },
  {
    name: 'desktop-smoke',
    isSmoke: true,
    steps: [
      { id: 'build', npmArgs: ['run', 'build'], skip: smokeSkip },
      {
        id: 'verify:legacy-artifacts',
        npmArgs: ['run', 'verify:legacy-artifacts'],
        skip: smokeSkip
      },
      { id: 'verify:renderer-bundle', npmArgs: ['run', 'verify:renderer-bundle'], skip: smokeSkip },
      smokeStep('verify:electron-startup', true),
      smokeStep('verify:session-delete-electron', true)
    ]
  }
]

if (options.withDesktopEngine) {
  groups.push({
    name: 'desktop-engine',
    steps: [
      { id: 'test:desktop-engine', npmArgs: ['run', 'test:desktop-engine'] },
      { id: 'verify:desktop-engine-gate', npmArgs: ['run', 'verify:desktop-engine-gate'] }
    ]
  })
}

const npmCli = process.env.npm_execpath
const npmBin = npmCli ? process.execPath : process.platform === 'win32' ? 'npm.cmd' : 'npm'
const xvfbRun = ['/usr/bin/xvfb-run', '/usr/local/bin/xvfb-run'].find((candidate) =>
  existsSync(candidate)
)

const childEnv = { ...process.env }
// Inherited ELECTRON_RUN_AS_NODE makes Electron boot as plain Node, so require('electron')
// returns the binary path string and `app` is undefined.
delete childEnv.ELECTRON_RUN_AS_NODE

const logDir = join(tmpdir(), 'ola-local-ci-logs')
mkdirSync(logDir, { recursive: true })

function buildCommand(step) {
  const baseArgs = npmCli ? [npmCli, ...step.npmArgs] : step.npmArgs
  const label = `npm ${step.npmArgs.join(' ')}`
  if (step.needsDisplay && process.platform === 'linux' && !process.env.DISPLAY && xvfbRun) {
    return {
      bin: xvfbRun,
      args: ['--auto-servernum', npmBin, ...baseArgs],
      shell: false,
      label: `xvfb-run --auto-servernum ${label}`
    }
  }
  return {
    bin: npmBin,
    args: baseArgs,
    shell: !npmCli && process.platform === 'win32',
    label
  }
}

const activeChildren = new Set()

function runStep(step) {
  return new Promise((resolve) => {
    const command = buildCommand(step)
    const startedAt = Date.now()
    const child = spawn(command.bin, command.args, {
      cwd: process.cwd(),
      env: { ...childEnv, ...(step.env ?? {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: command.shell
    })
    activeChildren.add(child)
    let output = ''
    const append = (chunk) => {
      const text = chunk.toString('utf8')
      if (options.verbose) process.stdout.write(text)
      output += text
      if (output.length > 600_000) output = output.slice(-400_000)
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    let settled = false
    const finish = (code) => {
      if (settled) return
      settled = true
      activeChildren.delete(child)
      resolve({ code, durationMs: Date.now() - startedAt, output })
    }
    child.on('error', (error) => {
      output += `\n${error.stack ?? String(error)}`
      finish(1)
    })
    child.on('close', (code) => finish(code ?? 1))
  })
}

function tailLines(text, maxLines = 160) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  return lines.slice(-maxLines).join('\n').trimEnd()
}

function failureLogPath(groupName, stepId) {
  const safeGroup = groupName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48)
  const safeStep = stepId.replace(/[^a-zA-Z0-9._-]+/g, '_')
  return join(logDir, `${safeGroup}-${safeStep}.log`)
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    for (const child of activeChildren) {
      child.kill()
    }
    process.exit(130)
  })
}

const modeLabel = options.fast
  ? 'fast (quality + migration-exit)'
  : 'full (quality + migration-exit + desktop-smoke)'
console.log(`Local CI mirror [${modeLabel}] on ${process.platform}/${process.arch}`)
console.log(
  `Child env: ELECTRON_RUN_AS_NODE removed | verify:ci-core concurrency=${options.concurrency}`
)
if (evidenceDir) {
  console.log(`Smoke evidence: ${evidenceDir} (auto-cleaned on pass)`)
}
if (runtimeTestsSkip && process.platform === 'win32') {
  console.log(`Note: test:runtime skipped (${runtimeTestsSkip})`)
}

const startedAt = Date.now()
const results = []
let passed = 0
let failed = 0
let smokeFailed = 0
let skipped = 0
let cancelled = 0
let stopEarly = false
const totalSteps = groups.reduce((count, group) => count + group.steps.length, 0)

function recordResult(group, step, result) {
  const seconds = (result.durationMs / 1000).toFixed(1)
  const verdict = step.validateResult
    ? step.validateResult(result)
    : { ok: result.code === 0, detail: undefined, reason: undefined }

  if (verdict.ok) {
    passed += 1
    results.push({ group: group.name, id: step.id, status: 'passed' })
    const detailSuffix = verdict.detail ? ` — ${verdict.detail}` : ''
    console.log(`[PASS] ${step.id} (${seconds}s)${detailSuffix}`)
    return true
  }

  failed += 1
  if (group.isSmoke) smokeFailed += 1
  const logFile = failureLogPath(group.name, step.id)
  const logContent = verdict.reason ? `${verdict.reason}\n\n${result.output}` : result.output
  writeFileSync(logFile, logContent, 'utf8')
  results.push({ group: group.name, id: step.id, status: 'failed', logFile })
  console.log(`[FAIL] ${step.id} (exit ${result.code}, ${seconds}s)`)
  if (verdict.reason) {
    console.log(`       Reason: ${verdict.reason}`)
  }
  if (!options.verbose) {
    const tail = tailLines(result.output)
    if (tail) console.log(tail.replace(/^/gm, '       '))
  }
  console.log(`       Full log: ${logFile}`)
  return false
}

async function runGroupSequential(group) {
  for (const step of group.steps) {
    if (step.skip) {
      skipped += 1
      results.push({ group: group.name, id: step.id, status: 'skipped' })
      console.log(`[SKIP] ${step.id} (${step.skip})`)
      continue
    }
    const result = await runStep(step)
    const ok = recordResult(group, step, result)
    if (!ok && options.bail) {
      stopEarly = true
      break
    }
  }
}

async function runGroupParallel(group) {
  let cursor = 0
  const workerCount = Math.min(options.concurrency, group.steps.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < group.steps.length) {
      const step = group.steps[cursor]
      cursor += 1
      if (step.skip) {
        skipped += 1
        results.push({ group: group.name, id: step.id, status: 'skipped' })
        console.log(`[SKIP] ${step.id} (${step.skip})`)
        continue
      }
      const result = await runStep(step)
      recordResult(group, step, result)
    }
  })
  await Promise.all(workers)
}

for (const group of groups) {
  if (stopEarly) break
  console.log(`\n=== ${group.name} ===`)
  if (group.parallel) {
    await runGroupParallel(group)
  } else {
    await runGroupSequential(group)
  }
}
cancelled = Math.max(0, totalSteps - results.length)

if (evidenceDir) {
  if (smokeFailed === 0) {
    rmSync(evidenceDir, { recursive: true, force: true })
  } else {
    console.log(`\nSmoke evidence preserved at: ${evidenceDir}`)
  }
}

const totalSeconds = ((Date.now() - startedAt) / 1000).toFixed(1)
console.log('\n=== summary ===')
console.log(
  `passed=${passed} failed=${failed} skipped=${skipped} cancelled=${cancelled} duration=${totalSeconds}s`
)
if (failed > 0) {
  console.log('Failed steps:')
  for (const entry of results.filter((item) => item.status === 'failed')) {
    console.log(`- ${entry.group} / ${entry.id}`)
  }
  console.log('Local CI mirror FAILED')
  process.exitCode = 1
} else {
  console.log('Local CI mirror passed')
}
