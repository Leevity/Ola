import { access, lstat, readdir, realpath, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { isLegacyRuntimeArtifactPath } from './legacy-runtime-artifact-patterns.mjs'
import { collectRuntimeDependencySpecifiers } from './runtime-main-dependencies.mjs'
import { packagedCodegraphGrammarNames } from './stage-codegraph-grammars.mjs'

const asar = createRequire(import.meta.url)('@electron/asar')

const args = process.argv.slice(2)
const platform = args.find((arg) => arg.startsWith('--platform='))?.slice('--platform='.length)
const arch = args.find((arg) => arg.startsWith('--arch='))?.slice('--arch='.length) ?? process.arch
const rootArg = args.find((arg) => !arg.startsWith('--'))
if (!platform || !rootArg || !['darwin', 'linux', 'win32'].includes(platform)) {
  throw new Error(
    'Usage: verify-runtime-staging.mjs <unpacked-dir> --platform=darwin|linux|win32 [--arch=arm64|x64]'
  )
}

const root = await realpath(resolve(rootArg))
const executable =
  platform === 'darwin'
    ? join(root, 'Ola.app', 'Contents', 'MacOS', 'Ola')
    : join(root, platform === 'win32' ? 'ola.exe' : 'ola')
const resourceRoot =
  platform === 'darwin' ? join(root, 'Ola.app', 'Contents', 'Resources') : join(root, 'resources')
const appUnpacked = join(resourceRoot, 'app.asar.unpacked')
const required = [
  executable,
  join(resourceRoot, 'app.asar'),
  join(appUnpacked, 'out', 'main', 'business-worker.mjs'),
  join(appUnpacked, 'out', 'main', 'graph-store-worker.mjs'),
  join(appUnpacked, 'node_modules', 'web-tree-sitter', 'tree-sitter.wasm'),
  ...packagedCodegraphGrammarNames.map((grammar) =>
    join(appUnpacked, 'resources', 'codegraph', 'grammars', `tree-sitter-${grammar}.wasm`)
  )
]
for (const path of required) {
  await access(path)
  const info = await stat(path)
  if (!info.isFile() && !info.isDirectory()) throw new Error(`Invalid staging artifact: ${path}`)
}

// Verify built-in ola-desktop-helper binary when present for supported tiers
const helperPath =
  platform === 'darwin' && arch === 'arm64'
    ? join(root, 'Ola.app', 'Contents', 'Helpers', 'ola-desktop-helper')
    : platform === 'win32' && arch === 'x64'
      ? join(resourceRoot, 'bin', 'ola-desktop-helper.exe')
      : platform === 'linux' && arch === 'x64'
        ? join(resourceRoot, 'bin', 'ola-desktop-helper')
        : null
if (helperPath) {
  try {
    const info = await lstat(helperPath)
    if (!info.isFile()) {
      throw new Error(`ola-desktop-helper is not a regular file: ${helperPath}`)
    }
    if (platform !== 'win32' && !(info.mode & 0o111)) {
      throw new Error(`ola-desktop-helper is not executable: ${helperPath}`)
    }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      // Optional in staging tests that construct minimal fake trees without native build output
    } else {
      throw error
    }
  }
}

const asarPath = join(resourceRoot, 'app.asar')
const archiveEntries = asar
  .listPackage(asarPath)
  // @electron/asar emits slash-separated entries on Unix and backslash-separated
  // entries on Windows; staging rules are platform-neutral.
  .map((entry) => entry.replaceAll('\\', '/').replace(/^\/+/, ''))
const archiveEntrySet = new Set(archiveEntries)
const runtimeBundleEntries = archiveEntries.filter((path) =>
  /^out\/(?:main|runtime|storage)\/.*\.(?:cjs|js|mjs)$/.test(path)
)
const requiredPackages = new Set()
for (const entry of runtimeBundleEntries) {
  const source = asar.extractFile(asarPath, join(...entry.split('/'))).toString('utf8')
  for (const name of collectRuntimeDependencySpecifiers(source)) {
    requiredPackages.add(name)
  }
}
const missingPackages = []
for (const name of [...requiredPackages].sort()) {
  const packageEntry = `node_modules/${name}/package.json`
  if (archiveEntrySet.has(packageEntry)) continue
  try {
    await access(join(appUnpacked, 'node_modules', ...name.split('/'), 'package.json'))
  } catch {
    missingPackages.push(name)
  }
}
if (missingPackages.length > 0) {
  throw new Error(
    `Production staging is missing runtime dependencies in app.asar: ${missingPackages.join(', ')}`
  )
}
const developmentEntries = archiveEntries.filter((path) =>
  /^(?:tools|tests|scripts|docs)\//.test(path)
)
if (developmentEntries.length > 0) {
  throw new Error(
    `Production staging contains development source: ${developmentEntries.slice(0, 5).join(', ')}`
  )
}
const sourceMaps = archiveEntries.filter((path) => path.toLowerCase().endsWith('.map'))
if (sourceMaps.length > 0) {
  throw new Error(`Production staging contains source maps: ${sourceMaps.slice(0, 5).join(', ')}`)
}
const legacyArtifacts = archiveEntries.filter(isLegacyRuntimeArtifactPath)
if (legacyArtifacts.length > 0) {
  throw new Error(
    `Production staging contains legacy runtime artifacts in app.asar: ${legacyArtifacts.slice(0, 5).join(', ')}`
  )
}

const forbiddenLegacyWorkerPaths = [join(appUnpacked, 'resources', 'native-worker')]
for (const path of forbiddenLegacyWorkerPaths) {
  try {
    await access(path)
  } catch {
    continue
  }
  throw new Error(`Production staging must not contain legacy native-worker assets: ${path}`)
}

async function verifyLinks(path) {
  const info = await lstat(path)
  if (info.isSymbolicLink()) {
    const target = await realpath(path)
    const outside = relative(root, target)
    if (outside === '..' || outside.startsWith(`..${pathSeparator}`))
      throw new Error(`Staging symlink escapes artifact root: ${path} -> ${target}`)
    return
  }
  if (!info.isDirectory()) return
  for (const entry of await readdir(path)) await verifyLinks(join(path, entry))
}

const pathSeparator = process.platform === 'win32' ? '\\' : '/'
await verifyLinks(root)
console.log(`runtime staging integrity passed: ${platform} ${root}`)
