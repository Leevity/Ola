/**
 * Local mirror of the CI `quality` and `desktop-smoke` jobs.
 *
 * `npm run build` only runs typecheck + electron-vite + runtime:build, while CI also runs
 * lint/format, strict i18n, 74 source-contract verification scripts, the runtime tests and
 * two real Electron smoke flows. This script runs the same sequence locally and keeps going
 * after a failing step so every stale contract is visible in one pass instead of surfacing
 * one per GitHub Actions run.
 *
 * It also removes inherited ELECTRON_RUN_AS_NODE (the WorkBuddy shell exports it, which makes
 * `require('electron').app` undefined) and redirects smoke evidence to a temp directory so a
 * passing run never dirties the working tree.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const flags = new Set(process.argv.slice(2))
if (flags.has('--help') || flags.has('-h')) {
  console.log(`Usage: npm run verify:local-ci -- [options]

Runs the CI quality gates and Electron desktop smoke locally, one step at a time.
A failing step does not stop later checks unless --bail is given.

Options:
  --verbose             stream child output live instead of printing a failure tail
  --bail                stop at the first failing step
  --skip-audit          skip npm audit (offline or registry unavailable)
  --skip-runtime-tests  skip test:runtime
  --with-runtime-tests  also run test:runtime on Windows; POSIX-only host tests may fail
`)
  process.exit(0)
}

const options = {
  verbose: flags.has('--verbose'),
  bail: flags.has('--bail'),
  skipAudit: flags.has('--skip-audit'),
  skipRuntimeTests:
    flags.has('--skip-runtime-tests') ||
    (process.platform === 'win32' && !flags.has('--with-runtime-tests'))
}

const packageJson = JSON.parse(readFileSync('package.json', 'utf8'))
const packageScripts = packageJson.scripts ?? {}
const verifyCoreCommand = packageScripts['verify:ci-core']
if (typeof verifyCoreCommand !== 'string') {
  throw new Error('package.json is missing scripts.verify:ci-core')
}
const verifyCoreScripts = [...verifyCoreCommand.matchAll(/npm run ([A-Za-z0-9:_-]+)/g)].map(
  ([, script]) => script
)
if (verifyCoreScripts.length === 0) {
  throw new Error('verify:ci-core did not contain any `npm run <script>` entries')
}

const runtimeTestsSkip = options.skipRuntimeTests
  ? flags.has('--skip-runtime-tests')
    ? '--skip-runtime-tests'
    : 'Windows host lacks POSIX symlink/chmod/PATH semantics; pass --with-runtime-tests to force'
  : undefined

const evidenceDir = join(tmpdir(), `ola-local-ci-evidence-${process.pid}`)
mkdirSync(evidenceDir, { recursive: true })
const smokeEnv = { OLA_E2E_EVIDENCE_DIR: evidenceDir }
const smokeStep = (id, needsDisplay = false) => ({
  id,
  npmArgs: ['run', id],
  env: smokeEnv,
  needsDisplay
})

const groups = [
  {
    name: 'quality',
    steps: [
      {
        id: 'npm audit',
        npmArgs: ['audit', '--omit=dev', '--audit-level=high'],
        skip: options.skipAudit ? '--skip-audit' : undefined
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
    name: `verify:ci-core (${verifyCoreScripts.length} scripts)`,
    steps: verifyCoreScripts.map((script) => ({ id: script, npmArgs: ['run', script] }))
  },
  {
    name: 'desktop-smoke',
    steps: [
      { id: 'build', npmArgs: ['run', 'build'] },
      { id: 'verify:legacy-artifacts', npmArgs: ['run', 'verify:legacy-artifacts'] },
      { id: 'verify:renderer-bundle', npmArgs: ['run', 'verify:renderer-bundle'] },
      smokeStep('verify:electron-startup', true),
      smokeStep('verify:session-delete-electron', true)
    ]
  }
]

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

let activeChild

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
    activeChild = child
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
      activeChild = undefined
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
  const tail = lines.slice(-maxLines).join('\n').trimEnd()
  return tail
}

function failureLogPath(groupName, stepId) {
  const safeGroup = groupName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48)
  const safeStep = stepId.replace(/[^a-zA-Z0-9._-]+/g, '_')
  return join(logDir, `${safeGroup}-${safeStep}.log`)
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    activeChild?.kill()
    process.exit(130)
  })
}

console.log(`Local CI mirror (quality + desktop-smoke) on ${process.platform}/${process.arch}`)
console.log('Child env: ELECTRON_RUN_AS_NODE removed')
console.log(`Smoke evidence: ${evidenceDir}`)
if (runtimeTestsSkip && process.platform === 'win32') {
  console.log(`Note: test:runtime skipped (${runtimeTestsSkip})`)
}

const startedAt = Date.now()
const results = []
let passed = 0
let failed = 0
let skipped = 0
let cancelled = 0
let stopEarly = false
const totalSteps = groups.reduce((count, group) => count + group.steps.length, 0)

for (const group of groups) {
  if (stopEarly) break
  console.log(`\n=== ${group.name} ===`)
  for (const step of group.steps) {
    if (step.skip) {
      skipped += 1
      results.push({ group: group.name, id: step.id, status: 'skipped' })
      console.log(`[SKIP] ${step.id} (${step.skip})`)
      continue
    }
    const result = await runStep(step)
    const seconds = (result.durationMs / 1000).toFixed(1)
    if (result.code === 0) {
      passed += 1
      results.push({ group: group.name, id: step.id, status: 'passed' })
      console.log(`[PASS] ${step.id} (${seconds}s)`)
      continue
    }
    failed += 1
    const logFile = failureLogPath(group.name, step.id)
    writeFileSync(logFile, result.output, 'utf8')
    results.push({ group: group.name, id: step.id, status: 'failed', logFile })
    console.log(`[FAIL] ${step.id} (exit ${result.code}, ${seconds}s)`)
    if (!options.verbose) {
      const tail = tailLines(result.output)
      if (tail) console.log(tail.replace(/^/gm, '       '))
    }
    console.log(`       Full log: ${logFile}`)
    if (options.bail) {
      stopEarly = true
      break
    }
  }
}
cancelled = Math.max(0, totalSteps - results.length)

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
