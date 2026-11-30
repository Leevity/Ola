import { cp, mkdir, mkdtemp, readFile, rm, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { collectRuntimeMainDependencies } from './runtime-main-dependencies.mjs'
import { stageCodegraphGrammars } from './stage-codegraph-grammars.mjs'
import { stageAgentDesktop } from './stage-agent-desktop.mjs'
import { createNativeUnsignedDmg } from './native-unsigned-dmg.mjs'
import { releaseBuilderEnvironment, releaseTargets } from './release-packaging-options.mjs'

function spawnStreaming(command, args, options = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      ...options,
      stdio: 'inherit'
    })
    child.on('error', rejectPromise)
    child.on('close', (code, signal) => {
      if (code === 0) {
        resolvePromise()
        return
      }
      rejectPromise(
        new Error(
          `Command failed (${signal ? `signal ${signal}` : `exit code ${code}`}): ${command} ${args.join(' ')}`
        )
      )
    })
  })
}

async function listModuleDirectories(nodeModulesDir) {
  let entries
  try {
    entries = await readdir(nodeModulesDir, { withFileTypes: true })
  } catch {
    return []
  }
  const dirs = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const fullPath = join(nodeModulesDir, entry.name)
    if (entry.name.startsWith('@')) {
      const scopedEntries = await readdir(fullPath, { withFileTypes: true })
      for (const scoped of scopedEntries) {
        if (scoped.isDirectory()) {
          dirs.push(join(fullPath, scoped.name))
        }
      }
    } else {
      dirs.push(fullPath)
    }
  }
  return dirs
}

function shouldKeepPrebuildEntry(entryName, targetPlatform, targetArch) {
  if (targetPlatform === 'darwin') {
    return (
      /^darwin-(?:x64\+arm64|arm64\+x64|universal)(?:\.|$)/.test(entryName) ||
      new RegExp(`^darwin-${targetArch}(?:\\.|$)`).test(entryName)
    )
  }
  if (targetPlatform === 'win32') {
    return new RegExp(`^win32-${targetArch}(?:\\.|$)`).test(entryName)
  }
  if (targetPlatform === 'linux') {
    return new RegExp(`^linux(?:musl)?-${targetArch}(?:\\.|$)`).test(entryName)
  }
  return true
}

/**
 * Remove foreign-platform/arch native prebuilds and Windows helper binaries from
 * staging/node_modules so electron-builder and Apple notarization only sign and
 * scan binaries belonging to the target platform and architecture.
 */
async function pruneForeignPrebuilds(stagingRoot, targetPlatform, targetArch) {
  const nodeModulesDir = join(stagingRoot, 'node_modules')
  const moduleDirs = await listModuleDirectories(nodeModulesDir)
  let removedCount = 0

  for (const moduleDir of moduleDirs) {
    const prebuildsDir = join(moduleDir, 'prebuilds')
    try {
      const prebuildEntries = await readdir(prebuildsDir, { withFileTypes: true })
      for (const entry of prebuildEntries) {
        if (!shouldKeepPrebuildEntry(entry.name, targetPlatform, targetArch)) {
          await rm(join(prebuildsDir, entry.name), { recursive: true, force: true })
          removedCount += 1
        }
      }
    } catch {
      // Module has no prebuilds directory
    }
  }

  if (targetPlatform !== 'win32') {
    const windowsOnlyPaths = [
      join(nodeModulesDir, 'node-pty', 'third_party', 'conpty'),
      join(nodeModulesDir, 'ssh2', 'util', 'pagent.exe')
    ]
    for (const target of windowsOnlyPaths) {
      try {
        await stat(target)
        await rm(target, { recursive: true, force: true })
        removedCount += 1
      } catch {
        // Not present
      }
    }
  }

  // Remove intermediate compiler objects and debug WASM artifacts that are never used at runtime.
  const redundantArtifacts = [
    join(nodeModulesDir, 'node-pty', 'build', 'Release', 'obj.target'),
    join(nodeModulesDir, 'better-sqlite3', 'build', 'Release', 'obj.target'),
    join(nodeModulesDir, 'ssh2', 'lib', 'protocol', 'crypto', 'build', 'Release', 'obj.target'),
    join(nodeModulesDir, 'web-tree-sitter', 'debug')
  ]
  if (targetPlatform === 'darwin') {
    const rebuiltModules = [
      {
        rebuiltBinary: join(nodeModulesDir, 'node-pty', 'build', 'Release', 'pty.node'),
        prebuilds: join(nodeModulesDir, 'node-pty', 'prebuilds')
      },
      {
        rebuiltBinary: join(
          nodeModulesDir,
          'better-sqlite3',
          'build',
          'Release',
          'better_sqlite3.node'
        ),
        prebuilds: join(nodeModulesDir, 'better-sqlite3', 'prebuilds')
      }
    ]
    for (const mod of rebuiltModules) {
      try {
        await stat(mod.rebuiltBinary)
        redundantArtifacts.push(mod.prebuilds)
      } catch {
        // Keep prebuilds if no rebuilt binary is present
      }
    }
  }
  for (const target of redundantArtifacts) {
    try {
      await stat(target)
      await rm(target, { recursive: true, force: true })
      removedCount += 1
    } catch {
      // Not present
    }
  }

  console.log(
    `Pruned ${removedCount} foreign-platform prebuild/helper entries for ${targetPlatform}-${targetArch}`
  )
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const npmCli =
  process.env.npm_execpath ??
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
const electronBuilderCli = join(root, 'node_modules', 'electron-builder', 'cli.js')

// Vite bundles the renderer and most Main imports. These are the modules that
// remain runtime dependencies and must stay visible to electron-builder.
const externalDependencies = [
  '@jitsi/robotjs',
  '@larksuiteoapi/node-sdk',
  '@modelcontextprotocol/sdk',
  '@msgpack/msgpack',
  'better-sqlite3',
  'dingtalk-stream',
  'electron-updater',
  'glob',
  'jszip',
  'nanoid',
  'node-cron',
  'node-pty',
  'omggif',
  'ssh2',
  'web-tree-sitter',
  'ws'
]

const requestedPlatforms = ['win', 'linux', 'mac'].filter((name) =>
  process.argv.includes(`--${name}`)
)
if (requestedPlatforms.length !== 1) {
  throw new Error('Specify exactly one release platform: --win, --linux, or --mac')
}
const platform = requestedPlatforms[0]
const keepStaging = process.argv.includes('--keep')
const directoryOnly = process.argv.includes('--dir')
const unsignedBuild = process.argv.includes('--unsigned')
const arch = process.argv.includes('--x64')
  ? 'x64'
  : process.argv.includes('--arm64')
    ? 'arm64'
    : null
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const stagingScripts = { ...packageJson.scripts }
delete stagingScripts.preinstall
delete stagingScripts.postinstall
const stagingDevDependencies = packageJson.devDependencies?.electron
  ? { electron: packageJson.devDependencies.electron }
  : {}
const outputName =
  process.argv.find((arg) => arg.startsWith('--output='))?.slice('--output='.length) ??
  `dist-staged-${platform}${arch ? `-${arch}` : ''}`
// The output is replaced after verification; never accept source or arbitrary paths.
if (!/^dist(?:-[a-z0-9-]+)?$/.test(outputName)) {
  throw new Error('Release output must be dist or a dist- prefixed directory name')
}
const dependencies = await collectRuntimeMainDependencies(root, packageJson, externalDependencies)
const staging = await mkdtemp(join(tmpdir(), 'ola-release-package-'))
const output = join(root, outputName)

// This file is intentionally plain ESM so it can run before the app build.
async function copyIfPresent(name) {
  try {
    await stat(join(root, name))
  } catch {
    throw new Error(`Required release input is missing: ${name}`)
  }
  await cp(join(root, name), join(staging, name), { recursive: true })
}

try {
  await mkdir(staging, { recursive: true })
  await Promise.all(
    ['out', 'resources', 'build', 'electron-builder.yml', 'LICENSE'].map(copyIfPresent)
  )
  await stageCodegraphGrammars(root, staging)
  await writeFile(
    join(staging, 'package.json'),
    `${JSON.stringify(
      {
        ...packageJson,
        scripts: stagingScripts,
        dependencies,
        devDependencies: stagingDevDependencies
      },
      null,
      2
    )}\n`
  )
  console.log(
    `Installing ${Object.keys(dependencies).length} runtime dependency roots in release staging`
  )
  await spawnStreaming(process.execPath, [npmCli, 'install', '--no-package-lock'], {
    cwd: staging,
    env: { ...process.env, npm_config_fund: 'false', npm_config_audit: 'false' }
  })

  const targetPlatform = platform === 'win' ? 'win32' : platform === 'mac' ? 'darwin' : 'linux'
  const targetArch = arch ?? process.arch
  await stageAgentDesktop(root, staging, targetPlatform, targetArch)
  await spawnStreaming(process.execPath, [join(root, 'scripts/postinstall.mjs')], {
    cwd: staging,
    env: { ...process.env, OLA_TARGET_PLATFORM: targetPlatform, OLA_TARGET_ARCH: targetArch }
  })
  await pruneForeignPrebuilds(staging, targetPlatform, targetArch)

  const targets = releaseTargets(platform, directoryOnly, unsignedBuild)
  const args = [
    '--projectDir',
    staging,
    '--config',
    join(staging, 'electron-builder.yml'),
    `--${platform}`,
    ...targets,
    '--publish',
    'never',
    '--config.directories.output=dist'
  ]
  if (arch) args.push('--' + arch)
  if (platform === 'mac') {
    if (unsignedBuild) {
      args.push('-c.mac.identity=null', '-c.mac.notarize=false')
    } else {
      // Disable electron-builder's built-in notary submission: it calls
      // `notarytool submit --wait` with no timeout, so a request stuck at Apple
      // hangs the build for hours. build/notarize-mac.cjs (afterSign) performs a
      // bounded, retrying submission instead, before dmg/zip are created.
      args.push('-c.mac.notarize=false')
    }
  }

  await spawnStreaming(process.execPath, [electronBuilderCli, ...args], {
    cwd: root,
    env: releaseBuilderEnvironment(platform, targetArch, process.env)
  })

  const macArch = targetArch
  const macOutputName = macArch === 'x64' ? 'mac' : `mac-${macArch}`
  const unpackedOutput =
    platform === 'mac'
      ? join(staging, 'dist', macOutputName)
      : join(staging, 'dist', `${platform}${targetArch === 'x64' ? '' : `-${targetArch}`}-unpacked`)
  const platformName = targetPlatform
  await spawnStreaming(
    process.execPath,
    [
      join(root, 'scripts/verify-runtime-staging.mjs'),
      unpackedOutput,
      `--platform=${platformName}`,
      `--arch=${targetArch}`
    ],
    { cwd: root }
  )

  if (platform === 'mac' && unsignedBuild && !directoryOnly) {
    await createNativeUnsignedDmg({
      appPath: join(unpackedOutput, 'Ola.app'),
      output: join(staging, 'dist', `${packageJson.name}-${packageJson.version}.dmg`),
      volumeName: `Ola ${packageJson.version}`
    })
  }

  await rm(output, { recursive: true, force: true })
  await mkdir(output, { recursive: true })
  const artifacts = await readdir(join(staging, 'dist'))
  for (const artifact of artifacts) {
    await cp(join(staging, 'dist', artifact), join(output, artifact), {
      recursive: true,
      verbatimSymlinks: true
    })
  }
  console.log(`Release staging artifacts copied to ${output}`)
} finally {
  if (!keepStaging) await rm(staging, { recursive: true, force: true })
}
