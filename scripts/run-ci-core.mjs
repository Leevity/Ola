#!/usr/bin/env node
/**
 * Concurrent scheduler for `npm run verify:ci-core`.
 *
 * Reads the canonical task list from `package.json` (`scripts["verify:ci-core:serial"]`)
 * so serial and parallel modes share a single source of truth:
 *   Phase 1 (serial): `typecheck:runtime`
 *   Phase 2 (parallel, bounded concurrency): all remaining `verify:*` gates.
 *
 * Usage:
 *   node scripts/run-ci-core.mjs
 *   node scripts/run-ci-core.mjs --concurrency=6
 *   node scripts/run-ci-core.mjs --serial
 *   node scripts/run-ci-core.mjs --filter=verify:ssh
 *   node scripts/run-ci-core.mjs --fail-fast
 */

import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const BIN_DIR = path.join(ROOT, 'node_modules', '.bin')

const SERIAL_PREFLIGHT_SET = new Set(['typecheck:runtime'])

function loadTasksFromPackageJson(scripts) {
  const serialChain = scripts['verify:ci-core:serial']
  if (typeof serialChain !== 'string' || !serialChain.trim()) {
    throw new Error('Missing scripts["verify:ci-core:serial"] in package.json')
  }
  const parsed = serialChain
    .split('&&')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = /^npm\s+run\s+([A-Za-z0-9:_-]+)$/.exec(part)
      if (!match) {
        throw new Error(`Unsupported command in verify:ci-core:serial: "${part}"`)
      }
      return match[1]
    })

  const serialTasks = parsed.filter((name) => SERIAL_PREFLIGHT_SET.has(name))
  const parallelTasks = parsed.filter((name) => !SERIAL_PREFLIGHT_SET.has(name))
  return { serialTasks, parallelTasks }
}

function parseArgs(argv) {
  const defaultConcurrency = Math.min(6, Math.max(2, os.cpus().length - 1))
  let concurrency = Number(process.env.OLA_CI_CORE_CONCURRENCY || defaultConcurrency)
  let filter = ''
  let serial = false
  let failFast = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--serial') {
      serial = true
    } else if (arg === '--fail-fast') {
      failFast = true
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Number(arg.slice('--concurrency='.length))
    } else if (arg === '--concurrency' && argv[i + 1]) {
      concurrency = Number(argv[++i])
    } else if (arg.startsWith('--filter=')) {
      filter = arg.slice('--filter='.length).trim()
    } else if (arg === '--filter' && argv[i + 1]) {
      filter = argv[++i].trim()
    }
  }

  if (!Number.isFinite(concurrency) || concurrency < 1) {
    concurrency = defaultConcurrency
  }
  if (serial) {
    concurrency = 1
  }

  return { concurrency: Math.floor(concurrency), filter, serial, failFast }
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

function runScriptCommand(name, command, env) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const child = spawn(command, {
      cwd: ROOT,
      env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const stdoutChunks = []
    const stderrChunks = []

    child.stdout?.on('data', (chunk) => stdoutChunks.push(chunk))
    child.stderr?.on('data', (chunk) => stderrChunks.push(chunk))

    child.on('error', (error) => {
      resolve({
        name,
        ok: false,
        exitCode: 1,
        durationMs: Date.now() - startedAt,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${error.message}`.trim()
      })
    })

    child.on('close', (code, signal) => {
      resolve({
        name,
        ok: code === 0,
        exitCode: code ?? (signal ? 1 : 0),
        durationMs: Date.now() - startedAt,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8')
      })
    })
  })
}

async function runPool(tasks, scripts, env, concurrency, state, failFast) {
  const results = []
  let cursor = 0
  let stopScheduling = false

  async function worker() {
    while (cursor < tasks.length && !stopScheduling) {
      const idx = cursor
      cursor += 1
      const taskName = tasks[idx]
      const command = scripts[taskName]
      if (!command) {
        const missing = {
          name: taskName,
          ok: false,
          exitCode: 1,
          durationMs: 0,
          stdout: '',
          stderr: `Missing script "${taskName}" in package.json`
        }
        results.push(missing)
        state.completed += 1
        console.error(
          `[${String(state.completed).padStart(state.width)}/${state.total}] FAIL ${taskName} (missing script)`
        )
        if (failFast) stopScheduling = true
        continue
      }

      const result = await runScriptCommand(taskName, command, env)
      results.push(result)
      state.completed += 1
      const prefix = `[${String(state.completed).padStart(state.width)}/${state.total}]`
      if (result.ok) {
        console.log(`${prefix} PASS ${taskName} (${formatDuration(result.durationMs)})`)
      } else {
        console.error(
          `${prefix} FAIL ${taskName} (exit ${result.exitCode}, ${formatDuration(result.durationMs)})`
        )
        if (failFast) stopScheduling = true
      }
    }
  }

  const workerCount = Math.min(concurrency, tasks.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return results
}

async function main() {
  const { concurrency, filter, serial, failFast } = parseArgs(process.argv.slice(2))
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const scripts = pkg.scripts ?? {}

  const { serialTasks: allSerialTasks, parallelTasks: allParallelTasks } =
    loadTasksFromPackageJson(scripts)
  const matchesFilter = (name) => !filter || name.toLowerCase().includes(filter.toLowerCase())
  const serialTasks = allSerialTasks.filter(matchesFilter)
  const parallelTasks = allParallelTasks.filter(matchesFilter)
  const totalTasks = serialTasks.length + parallelTasks.length

  if (totalTasks === 0) {
    console.error(`[verify:ci-core] No tasks matched filter "${filter}".`)
    process.exit(1)
  }

  const env = {
    ...process.env,
    PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH ?? ''}`
  }

  const wallStart = Date.now()
  const state = {
    completed: 0,
    total: totalTasks,
    width: String(totalTasks).length
  }

  console.log(
    `[verify:ci-core] Running ${totalTasks} tasks (serial=${serialTasks.length}, parallel=${parallelTasks.length}, concurrency=${concurrency}${serial ? ', mode=serial' : ''}${filter ? `, filter=${filter}` : ''})`
  )

  const allResults = []

  if (serialTasks.length > 0) {
    const serialResults = await runPool(serialTasks, scripts, env, 1, state, failFast)
    allResults.push(...serialResults)
    const serialFailed = serialResults.filter((item) => !item.ok)
    if (serialFailed.length > 0) {
      reportSummary(allResults, Date.now() - wallStart)
      process.exit(1)
    }
  }

  if (parallelTasks.length > 0) {
    const parallelResults = await runPool(parallelTasks, scripts, env, concurrency, state, failFast)
    allResults.push(...parallelResults)
  }

  const wallMs = Date.now() - wallStart
  const failed = reportSummary(allResults, wallMs)
  process.exit(failed.length > 0 ? 1 : 0)
}

function reportSummary(results, wallMs) {
  const failed = results.filter((item) => !item.ok)
  const passed = results.length - failed.length
  const sumMs = results.reduce((acc, item) => acc + item.durationMs, 0)
  const slowest = [...results].sort((a, b) => b.durationMs - a.durationMs).slice(0, 5)

  if (failed.length > 0) {
    console.error('\n[verify:ci-core] Failed task outputs:')
    for (const item of failed) {
      console.error(`\n--- FAIL: ${item.name} (exit ${item.exitCode}) ---`)
      if (item.stdout.trim()) console.error(item.stdout.trim())
      if (item.stderr.trim()) console.error(item.stderr.trim())
    }
  }

  console.log(
    `\n[verify:ci-core] Summary: ${passed}/${results.length} passed, ${failed.length} failed | wall=${formatDuration(wallMs)} (sum=${formatDuration(sumMs)})`
  )
  if (slowest.length > 0) {
    console.log(
      `[verify:ci-core] Slowest: ${slowest.map((item) => `${item.name} (${formatDuration(item.durationMs)})`).join(', ')}`
    )
  }
  return failed
}

main().catch((error) => {
  console.error('[verify:ci-core] Fatal scheduler error:', error)
  process.exit(1)
})
