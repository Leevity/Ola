/**
 * Produce SPDX inventory entries for Ola's built-in `ola-desktop-helper` native helper
 * built from in-repo sources under `packages/desktop-native/` (MIT, derived from Freefall).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

export async function bundledDesktopNativeComponents(
  buildDir = join(root, 'build', 'desktop-native')
) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const candidates = [
    ['darwin-arm64', 'ola-desktop-helper'],
    ['win32-x64', 'ola-desktop-helper.exe'],
    ['linux-x64', 'ola-desktop-helper']
  ]
  const files = []
  for (const [triple, bin] of candidates) {
    const full = join(buildDir, triple, bin)
    if (existsSync(full)) {
      files.push({
        fileName: `./build/desktop-native/${triple}/${bin}`,
        sha256: sha256(full),
        size: statSync(full).size
      })
    }
  }
  const checksumsSha256 = createHash('sha256')
    .update(files.map((file) => `${file.sha256}  ${file.fileName}\n`).join(''))
    .digest('hex')
  return {
    name: 'ola-desktop-helper',
    versionInfo: pkg.version,
    licenseDeclared: 'MIT',
    downloadLocation: 'https://github.com/walidboulanouar/freefall',
    source: 'packages/desktop-native',
    repository: 'https://github.com/walidboulanouar/freefall',
    checksumsFile: 'packages/desktop-native (vendored Freefall sources)',
    checksumsSha256,
    files
  }
}
