import { app } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { loadAgentCatalog } from './catalog-loader'
import { buildShellEnvironment } from '../ipc/shell-environment'
import {
  buildAgentExecutableFingerprint,
  isAgentScanEntryReusable
} from '../../shared/agent-catalog/scan-cache'
import type {
  AgentCatalogEntry,
  AgentScanEntry,
  AgentScanResult
} from '../../shared/agent-catalog/contracts'

const execFileAsync = promisify(execFile)
const CACHE_FILE = 'agent-scan.json'
let activeScan: Promise<AgentScanResult> | null = null

async function detectEntry(
  entry: AgentCatalogEntry,
  previous: AgentScanEntry | undefined
): Promise<AgentScanEntry> {
  for (const executable of entry.detect.executables) {
    let executablePath: string | undefined
    try {
      const lookup = await execFileAsync(
        process.platform === 'win32' ? 'where' : 'which',
        [executable],
        {
          env: buildShellEnvironment(),
          timeout: 3_000,
          windowsHide: true,
          maxBuffer: 64 * 1024
        }
      )
      const locatedPath = lookup.stdout.trim().split(/\r?\n/)[0]
      if (!locatedPath) continue
      executablePath = await realpath(locatedPath)
      const info = await stat(executablePath)
      const fingerprint = buildAgentExecutableFingerprint({
        executablePath,
        device: Number(info.dev),
        inode: Number(info.ino),
        size: info.size,
        mtimeMs: info.mtimeMs,
        probeConfig: [
          ...entry.detect.versionArgs,
          entry.detect.versionRegex,
          entry.acp?.mode ?? '',
          ...(entry.acp?.args ?? [])
        ].join('\0')
      })
      if (isAgentScanEntryReusable(previous, executablePath, fingerprint)) return previous
      const result = await execFileAsync(executablePath, entry.detect.versionArgs, {
        env: buildShellEnvironment(),
        timeout: 3_000,
        windowsHide: true,
        maxBuffer: 64 * 1024
      })
      const match = `${result.stdout}\n${result.stderr}`.match(
        new RegExp(entry.detect.versionRegex)
      )
      let acpAvailable: boolean | undefined
      if (entry.acp) {
        if (entry.acp.mode === 'npx-adapter') acpAvailable = true
        else {
          let helpOutput = ''
          try {
            const help = await execFileAsync(executablePath, ['--help'], {
              env: buildShellEnvironment(),
              timeout: 3_000,
              windowsHide: true,
              maxBuffer: 256 * 1024
            })
            helpOutput = `${help.stdout}\n${help.stderr}`
          } catch (helpError) {
            const failure = helpError as NodeJS.ErrnoException & {
              stdout?: string
              stderr?: string
            }
            helpOutput = `${failure.stdout ?? ''}\n${failure.stderr ?? ''}`
          }
          acpAvailable = helpOutput.includes(entry.acp.args[0])
        }
      }
      return {
        found: true,
        executablePath,
        version: match?.[1],
        mtimeMs: info.mtimeMs,
        fingerprint,
        ...(acpAvailable !== undefined ? { acpAvailable } : {})
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      if (executablePath) return { found: true, executablePath }
    }
  }
  return { found: false }
}

async function scanAgentCatalogOnce(): Promise<AgentScanResult> {
  const catalog = loadAgentCatalog()
  const previous = await readAgentScanCache()
  const entries: Record<string, AgentScanEntry> = {}
  let next = 0
  const workers = Array.from({ length: Math.min(4, catalog.length) }, async () => {
    while (next < catalog.length) {
      const entry = catalog[next++]
      entries[entry.id] = await detectEntry(entry, previous?.entries[entry.id])
    }
  })
  await Promise.all(workers)
  const result = { scannedAt: Date.now(), entries }
  const path = join(app.getPath('userData'), CACHE_FILE)
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(result), { encoding: 'utf8', mode: 0o600 })
  await rename(temporary, path)
  return result
}

export function scanAgentCatalog(): Promise<AgentScanResult> {
  if (activeScan) return activeScan
  activeScan = scanAgentCatalogOnce().finally(() => {
    activeScan = null
  })
  return activeScan
}

export async function readAgentScanCache(): Promise<AgentScanResult | null> {
  try {
    return JSON.parse(
      await readFile(join(app.getPath('userData'), CACHE_FILE), 'utf8')
    ) as AgentScanResult
  } catch {
    return null
  }
}

export function startAgentScanInBackground(): void {
  setTimeout(
    () => void scanAgentCatalog().catch((error) => console.warn('[ACP] Agent scan failed', error)),
    1_500
  )
}
