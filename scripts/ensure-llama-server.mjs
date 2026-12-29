#!/usr/bin/env node
/**
 * Checks or installs the `llama-server` binary for local LLM inference.
 *
 * Usage:
 *   node scripts/ensure-llama-server.mjs --check     # Non-blocking status check (used by predev)
 *   node scripts/ensure-llama-server.mjs --install   # Download pinned llama.cpp release into build/local-llm/<platform>-<arch>/
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

/** Pinned llama.cpp release tag for reproducible installs. */
export const PINNED_LLAMA_CPP_TAG = 'b5126'

const PLATFORM_ASSETS = {
  'darwin-arm64': {
    archive: `llama-${PINNED_LLAMA_CPP_TAG}-bin-macos-arm64.zip`,
    binary: 'llama-server'
  },
  'darwin-x64': {
    archive: `llama-${PINNED_LLAMA_CPP_TAG}-bin-macos-x64.zip`,
    binary: 'llama-server'
  },
  'win32-x64': {
    archive: `llama-${PINNED_LLAMA_CPP_TAG}-bin-win-cpu-x64.zip`,
    binary: 'llama-server.exe'
  },
  'linux-x64': {
    archive: `llama-${PINNED_LLAMA_CPP_TAG}-bin-ubuntu-x64.zip`,
    binary: 'llama-server'
  }
}

function isFile(candidate) {
  try {
    return fs.existsSync(candidate) && fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

export function getPlatformKey() {
  return `${process.platform}-${process.arch}`
}

export function getManagedTargetDir(root = repoRoot) {
  return path.join(root, 'build', 'local-llm', getPlatformKey())
}

export function findExistingLlamaServer(root = repoRoot) {
  const binaryName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  const managedPath = path.join(getManagedTargetDir(root), binaryName)
  if (isFile(managedPath)) {
    return { found: true, source: 'build/local-llm', path: managedPath }
  }

  const envPath = process.env.OLA_LLAMA_SERVER_PATH?.trim().replace(/^"|"$/g, '')
  if (envPath) {
    if (isFile(envPath)) return { found: true, source: 'env:OLA_LLAMA_SERVER_PATH', path: envPath }
    const joined = path.join(envPath, binaryName)
    if (isFile(joined)) return { found: true, source: 'env:OLA_LLAMA_SERVER_PATH', path: joined }
  }

  const resourceBin = path.join(root, 'resources', 'bin', binaryName)
  if (isFile(resourceBin)) {
    return { found: true, source: 'resources/bin', path: resourceBin }
  }

  const dataRoot = process.env.OLA_DATA_DIR?.trim() || path.join(os.homedir(), '.ola')
  for (const rel of [
    path.join('bin', binaryName),
    path.join('local-llm', binaryName),
    path.join('local-llm', getPlatformKey(), binaryName)
  ]) {
    const candidate = path.join(dataRoot, rel)
    if (isFile(candidate)) {
      return { found: true, source: 'user-data-dir', path: candidate }
    }
  }

  const pathEnv = process.env.PATH ?? ''
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, binaryName)
    if (isFile(candidate)) {
      return { found: true, source: 'system-PATH', path: candidate }
    }
  }

  return { found: false, source: null, path: null }
}

function collectRuntimeFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectRuntimeFiles(full, acc)
    } else if (entry.isFile()) {
      if (
        entry.name === 'llama-server' ||
        entry.name === 'llama-server.exe' ||
        /\.(dll|dylib|metal|so(\.\d+)*)$/i.test(entry.name)
      ) {
        acc.push(full)
      }
    }
  }
  return acc
}

async function downloadArchive(downloadUrl, archivePath) {
  if (process.platform !== 'win32') {
    try {
      execFileSync(
        'curl',
        ['-fL', '--connect-timeout', '15', '--max-time', '180', '-o', archivePath, downloadUrl],
        { stdio: 'inherit' }
      )
      return
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err
    }
  }
  const response = await fetch(downloadUrl, { redirect: 'follow' })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} downloading ${downloadUrl}`)
  }
  const buf = Buffer.from(await response.arrayBuffer())
  fs.writeFileSync(archivePath, buf)
}

async function installLlamaServer() {
  const platformKey = getPlatformKey()
  const spec = PLATFORM_ASSETS[platformKey]
  if (!spec) {
    console.error(
      `[local-llm] Unsupported platform "${platformKey}". Supported: ${Object.keys(PLATFORM_ASSETS).join(', ')}`
    )
    process.exitCode = 1
    return
  }

  const targetDir = getManagedTargetDir()
  const targetBin = path.join(targetDir, spec.binary)
  if (isFile(targetBin)) {
    console.log(`[local-llm] Managed llama-server already installed at ${targetBin}`)
    return
  }

  const downloadUrl =
    process.env.OLA_LLAMA_SERVER_URL?.trim() ||
    `https://github.com/ggml-org/llama.cpp/releases/download/${PINNED_LLAMA_CPP_TAG}/${spec.archive}`

  console.log(`[local-llm] Downloading ${spec.archive} (${PINNED_LLAMA_CPP_TAG})...`)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ola-llama-server-'))
  const archivePath = path.join(tmpDir, spec.archive)
  const extractDir = path.join(tmpDir, 'extracted')

  try {
    await downloadArchive(downloadUrl, archivePath)
    const size = fs.existsSync(archivePath) ? fs.statSync(archivePath).size : 0
    if (size < 1024) {
      throw new Error(`Downloaded archive is unexpectedly small (${size} bytes).`)
    }
    fs.mkdirSync(extractDir, { recursive: true })

    if (process.platform === 'win32') {
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path "${archivePath}" -DestinationPath "${extractDir}" -Force`
        ],
        { stdio: 'inherit' }
      )
    } else {
      execFileSync('unzip', ['-q', '-o', archivePath, '-d', extractDir], { stdio: 'inherit' })
    }

    const runtimeFiles = collectRuntimeFiles(extractDir)
    const binaryFile = runtimeFiles.find((f) => path.basename(f) === spec.binary)
    if (!binaryFile) {
      throw new Error(`Extracted archive did not contain ${spec.binary}`)
    }

    fs.mkdirSync(targetDir, { recursive: true })
    for (const file of runtimeFiles) {
      const dest = path.join(targetDir, path.basename(file))
      fs.copyFileSync(file, dest)
      if (process.platform !== 'win32' && path.basename(file) === spec.binary) {
        fs.chmodSync(dest, 0o755)
      }
    }

    console.log(`[local-llm] Installed llama-server to ${targetBin}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function checkLlamaServer(root = repoRoot) {
  const result = findExistingLlamaServer(root)
  if (result.found) {
    console.log(`[local-llm] llama-server ready (${result.source}): ${result.path}`)
  } else {
    console.log(
      `[local-llm] llama-server not found for ${getPlatformKey()}. ` +
        'Run `npm run local-llm:ensure-binary` or install via `brew install llama.cpp` to enable local Butler inference.'
    )
  }
  return result
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectRun) {
  const args = new Set(process.argv.slice(2))
  if (args.has('--install')) {
    installLlamaServer().catch((err) => {
      console.error('[local-llm] Install failed:', err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
  } else {
    // Default / --check: always non-blocking (exit 0)
    checkLlamaServer()
  }
}
