#!/usr/bin/env node
/**
 * Build the Ola built-in desktop automation helper (`ola-desktop-helper`).
 *
 * - macOS (arm64): builds `packages/desktop-native/macos` via `swift build`
 * - Windows (x64): builds `packages/desktop-native/rust` (`freefall-windows`) via `cargo build --locked`
 * - Linux (x64): builds `packages/desktop-native/rust` (`freefall-linux`) via `cargo build --locked`
 *
 * Output path:
 *   build/desktop-native/<platform>-<arch>/ola-desktop-helper[.exe]
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const args = new Set(process.argv.slice(2))
const isDebug = args.has('--debug')
const checkOnly = args.has('--check')
const allowUnsupported = args.has('--allow-unsupported')

const platform = process.platform
const arch = process.arch
const targetKey = `${platform}-${arch}`
const binaryName = platform === 'win32' ? 'ola-desktop-helper.exe' : 'ola-desktop-helper'
const outDir = path.join(repoRoot, 'build', 'desktop-native', targetKey)
const outBinary = path.join(outDir, binaryName)

function fail(message) {
  process.stderr.write(`[build-desktop-native] ${message}\n`)
  process.exit(1)
}

function info(message) {
  process.stdout.write(`[build-desktop-native] ${message}\n`)
}

if (checkOnly) {
  if (!fs.existsSync(outBinary)) {
    fail(`Missing built binary: ${outBinary}`)
  }
  info(`Verified built binary: ${outBinary}`)
  process.exit(0)
}

if (platform === 'darwin' && arch === 'arm64') {
  const swiftDir = path.join(repoRoot, 'packages', 'desktop-native', 'macos')
  const config = isDebug ? 'debug' : 'release'
  const swiftArgs = ['build', '-c', config, '--product', 'ola-desktop-helper']
  if (process.env.OLA_SWIFT_DISABLE_SANDBOX !== '0') {
    swiftArgs.push('--disable-sandbox')
  }
  const swiftEnv = {
    ...process.env,
    SWIFTPM_CACHE_PATH: path.join(swiftDir, '.build', 'swiftpm-cache')
  }
  info(`Building macOS Swift helper (${config}) in ${swiftDir}...`)
  execFileSync('swift', swiftArgs, {
    cwd: swiftDir,
    env: swiftEnv,
    stdio: 'inherit'
  })
  const showBinArgs = ['build', '-c', config, '--show-bin-path']
  if (process.env.OLA_SWIFT_DISABLE_SANDBOX !== '0') {
    showBinArgs.push('--disable-sandbox')
  }
  const binDir = execFileSync('swift', showBinArgs, {
    cwd: swiftDir,
    env: swiftEnv,
    encoding: 'utf8'
  }).trim()
  const builtBinary = path.join(binDir, binaryName)
  if (!fs.existsSync(builtBinary)) {
    fail(`Expected Swift output not found: ${builtBinary}`)
  }
  fs.mkdirSync(outDir, { recursive: true })
  fs.copyFileSync(builtBinary, outBinary)
  fs.chmodSync(outBinary, 0o755)
  info(`Staged macOS helper -> ${outBinary}`)
  process.exit(0)
}

if ((platform === 'win32' || platform === 'linux') && arch === 'x64') {
  const rustDir = path.join(repoRoot, 'packages', 'desktop-native', 'rust')
  const pkg = platform === 'win32' ? 'freefall-windows' : 'freefall-linux'
  const profileDir = isDebug ? 'debug' : 'release'
  const cargoArgs = ['build', '--locked', '-p', pkg, '--bin', 'ola-desktop-helper']
  if (!isDebug) {
    cargoArgs.push('--release')
  }
  if (platform === 'linux' && process.env.OLA_LINUX_PIPEWIRE === '1') {
    cargoArgs.push('--features', 'pipewire')
  }
  info(`Building ${platform} Rust helper (${profileDir}) in ${rustDir}...`)
  execFileSync('cargo', cargoArgs, {
    cwd: rustDir,
    stdio: 'inherit'
  })
  const builtBinary = path.join(rustDir, 'target', profileDir, binaryName)
  if (!fs.existsSync(builtBinary)) {
    fail(`Expected Rust output not found: ${builtBinary}`)
  }
  fs.mkdirSync(outDir, { recursive: true })
  fs.copyFileSync(builtBinary, outBinary)
  if (platform !== 'win32') {
    fs.chmodSync(outBinary, 0o755)
  }
  info(`Staged ${platform} helper -> ${outBinary}`)
  process.exit(0)
}

const msg = `Unsupported desktop-native build target: ${targetKey} (supported: darwin-arm64, win32-x64, linux-x64)`
if (allowUnsupported) {
  info(`Skipping: ${msg}`)
  process.exit(0)
}
fail(msg)
