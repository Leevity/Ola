import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createPackage } from '@electron/asar'
import { packagedCodegraphGrammarNames } from '../../scripts/stage-codegraph-grammars.mjs'

const roots: string[] = []
const script = resolve(import.meta.dirname, '../../scripts/verify-runtime-staging.mjs')

afterEach(() => {
  const tempRoot = resolve(tmpdir())
  for (const root of roots.splice(0)) {
    const target = resolve(root)
    if (!target.startsWith(`${tempRoot}${sep}`) || !basename(target).startsWith('ola-staging-')) {
      throw new Error(`Unexpected staging fixture path: ${target}`)
    }
    rmSync(target, { recursive: true, force: true })
  }
})

type DesktopHelperFixture = {
  platform?: 'darwin' | 'linux' | 'win32'
  nonExecutable?: boolean
}

type MainBundleFixture = {
  code: string
  packagedDependencies?: string[]
}

async function fixture(
  withSourceMap: boolean,
  legacyArtifactPath?: string,
  missingCodegraphWasm?: 'runtime' | 'grammar',
  desktopHelper?: DesktopHelperFixture,
  mainBundle?: MainBundleFixture
): Promise<string> {
  const platform = desktopHelper?.platform ?? 'win32'
  const root = mkdtempSync(join(tmpdir(), 'ola-staging-'))
  roots.push(root)
  const packageRoot = join(root, 'package')
  const appRoot = join(root, 'win-unpacked')
  const resourceRoot = join(appRoot, 'resources')
  const workers = join(resourceRoot, 'app.asar.unpacked', 'out', 'main')
  mkdirSync(join(packageRoot, 'out', 'runtime'), { recursive: true })
  mkdirSync(workers, { recursive: true })
  writeFileSync(join(appRoot, 'ola.exe'), '')
  writeFileSync(join(appRoot, 'ola'), '')
  writeFileSync(join(workers, 'business-worker.mjs'), '')
  writeFileSync(join(workers, 'graph-store-worker.mjs'), '')
  const unpackedModules = join(resourceRoot, 'app.asar.unpacked', 'node_modules')
  if (missingCodegraphWasm !== 'runtime') {
    const runtimeWasm = join(unpackedModules, 'web-tree-sitter', 'tree-sitter.wasm')
    mkdirSync(dirname(runtimeWasm), { recursive: true })
    writeFileSync(runtimeWasm, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]))
  }
  for (const grammar of packagedCodegraphGrammarNames) {
    if (missingCodegraphWasm === 'grammar' && grammar === 'typescript') continue
    const grammarWasm = join(
      resourceRoot,
      'app.asar.unpacked',
      'resources',
      'codegraph',
      'grammars',
      `tree-sitter-${grammar}.wasm`
    )
    mkdirSync(dirname(grammarWasm), { recursive: true })
    writeFileSync(grammarWasm, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]))
  }
  writeFileSync(join(packageRoot, 'out', 'runtime', 'cli.mjs'), 'export {}')
  if (platform === 'linux' || platform === 'win32') {
    const binDir = join(resourceRoot, 'bin')
    mkdirSync(binDir, { recursive: true })
    const helperBin = join(
      binDir,
      platform === 'win32' ? 'ola-desktop-helper.exe' : 'ola-desktop-helper'
    )
    writeFileSync(helperBin, '')
    chmodSync(helperBin, desktopHelper?.nonExecutable ? 0o644 : 0o755)
  }
  if (withSourceMap) {
    writeFileSync(join(packageRoot, 'out', 'runtime', 'cli.mjs.map'), '{}')
  }
  if (legacyArtifactPath) {
    const target = join(packageRoot, legacyArtifactPath)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, '')
  }
  if (mainBundle) {
    const mainDir = join(packageRoot, 'out', 'main')
    mkdirSync(mainDir, { recursive: true })
    writeFileSync(join(mainDir, 'index.js'), mainBundle.code)
    for (const dependency of mainBundle.packagedDependencies ?? []) {
      const depDir = join(packageRoot, 'node_modules', ...dependency.split('/'))
      mkdirSync(depDir, { recursive: true })
      writeFileSync(join(depDir, 'package.json'), JSON.stringify({ name: dependency }))
    }
  }
  await createPackage(packageRoot, join(resourceRoot, 'app.asar'))
  return appRoot
}

describe('runtime staging integrity', () => {
  it.each([
    'tools/design-review/main.tsx',
    'tests/fixture.json',
    'scripts/dev.mjs',
    'docs/review.md'
  ])('rejects packaged development source %s', async (path) => {
    const root = await fixture(false, path)
    expect(() =>
      execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
        stdio: 'pipe'
      })
    ).toThrow(/development source/)
  })

  it('accepts a package without source maps', async () => {
    const root = await fixture(false)
    expect(() =>
      execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
        stdio: 'pipe'
      })
    ).not.toThrow()
  })

  it('rejects packaged source maps', async () => {
    const root = await fixture(true)
    expect(() =>
      execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
        stdio: 'pipe'
      })
    ).toThrow(/source maps/)
  })

  it.each(['runtime', 'grammar'] as const)(
    'rejects a package missing CodeGraph %s WASM',
    async (missingCodegraphWasm) => {
      const root = await fixture(false, undefined, missingCodegraphWasm)
      expect(() =>
        execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
          stdio: 'pipe'
        })
      ).toThrow(/tree-sitter.*\.wasm/)
    }
  )

  it.each([
    'resources/native-worker/worker.bin',
    'resources/Ola.Native.Worker.exe',
    'resources/hostfxr.dll'
  ])('rejects packaged legacy artifact %s', async (path) => {
    const root = await fixture(false, path)
    expect(() =>
      execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
        stdio: 'pipe'
      })
    ).toThrow(/legacy runtime artifacts in app\.asar/)
  })

  it.runIf(process.platform !== 'win32')(
    'rejects an ola-desktop-helper binary that lost its executable bit',
    async () => {
      const root = await fixture(false, undefined, undefined, {
        platform: 'linux',
        nonExecutable: true
      })
      expect(() =>
        execFileSync(process.execPath, [script, root, '--platform=linux', '--arch=x64'], {
          stdio: 'pipe'
        })
      ).toThrow(/not executable/)
    }
  )

  it('rejects a packaged main bundle missing a minified createRequire dependency', async () => {
    const root = await fixture(false, undefined, undefined, undefined, {
      code: "const a=1,h5=bE.createRequire(require('url').pathToFileURL(__filename).href);h5('omggif')",
      packagedDependencies: []
    })
    expect(() =>
      execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
        stdio: 'pipe'
      })
    ).toThrow(/missing runtime dependencies in app\.asar: omggif/)
  })

  it('accepts a packaged main bundle when its minified createRequire dependency is present', async () => {
    const root = await fixture(false, undefined, undefined, undefined, {
      code: "const a=1,h5=bE.createRequire(require('url').pathToFileURL(__filename).href);h5('omggif')",
      packagedDependencies: ['omggif']
    })
    expect(() =>
      execFileSync(process.execPath, [script, root, '--platform=win32', '--arch=x64'], {
        stdio: 'pipe'
      })
    ).not.toThrow()
  })
})
