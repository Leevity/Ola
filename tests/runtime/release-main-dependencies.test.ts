import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectRuntimeDependencySpecifiers,
  collectRuntimeMainDependencies
} from '../../scripts/runtime-main-dependencies.mjs'

const temporary: string[] = []

async function fixture(bundle: string, packages: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ola-main-deps-'))
  temporary.push(root)
  await mkdir(join(root, 'out', 'main'), { recursive: true })
  await writeFile(join(root, 'out', 'main', 'index.js'), bundle)

  for (const [name, version] of Object.entries(packages)) {
    const packageRoot = join(root, 'node_modules', ...name.split('/'))
    await mkdir(packageRoot, { recursive: true })
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name, version }))
  }

  return root
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('runtime main dependency collection', () => {
  it('detects standalone and comma-chained createRequire aliases and .resolve calls', () => {
    const bundle = [
      "const h5=bE.createRequire(require('url').pathToFileURL(__filename).href),{GifWriter:m5}=h5('omggif')",
      "const wX={ts:'typescript'},QC=LO.createRequire(require('url').pathToFileURL(__filename).href);QC.resolve('web-tree-sitter')",
      "require.resolve('@electron-toolkit/utils/dist/index.js')",
      "const load=()=>import('mammoth')",
      "require('./local-chunk')",
      "require('#internal')",
      "require('node:fs')",
      "require('node:sqlite')",
      "require('electron')",
      "h5('oauth:callback')"
    ].join('\n')

    expect([...collectRuntimeDependencySpecifiers(bundle)].sort()).toEqual([
      '@electron-toolkit/utils',
      'mammoth',
      'omggif',
      'web-tree-sitter'
    ])
  })

  it('detects direct createRequire calls and .resolve with nested arguments', () => {
    const bundle = [
      "const direct=createRequire(require('url').pathToFileURL(__filename).href)('direct-pkg')",
      "const resolved=createRequire(import.meta.url).resolve('@scope/resolved-pkg/entry.js')",
      "import WebSocket from 'ws'"
    ].join('\n')

    expect([...collectRuntimeDependencySpecifiers(bundle)].sort()).toEqual([
      '@scope/resolved-pkg',
      'direct-pkg',
      'ws'
    ])
  })

  it('collects dependencies across out/main and out/runtime and resolves versions', async () => {
    const root = await fixture(
      "const h5=createRequire(import.meta.url);h5('omggif');h5('better-sqlite3')",
      { omggif: '1.0.10', 'better-sqlite3': '11.8.1', ws: '8.19.0' }
    )
    await mkdir(join(root, 'out', 'runtime'), { recursive: true })
    await writeFile(join(root, 'out', 'runtime', 'cli.mjs'), "import WebSocket from 'ws'\n")

    const dependencies = await collectRuntimeMainDependencies(
      root,
      { dependencies: { omggif: '^1.0.10' } },
      []
    )

    expect(dependencies).toEqual({
      'better-sqlite3': '11.8.1',
      omggif: '^1.0.10',
      ws: '8.19.0'
    })
  })

  it('ignores a reused minified name that is not the createRequire alias', () => {
    const bundle = [
      "const s=mN.createRequire(import.meta.url);s.resolve('ironrdp-wasm/pkg/rdp_client_bg.wasm')",
      "function loadDefaultSession(){const s=(name)=>({sessionId:name});const d=s('default');return d}"
    ].join('\n')

    expect([...collectRuntimeDependencySpecifiers(bundle)].sort()).toEqual(['ironrdp-wasm'])
  })

  it('fails when a collected dependency is not installed', async () => {
    const root = await fixture("require('missing-package')", {})

    await expect(collectRuntimeMainDependencies(root, { dependencies: {} }, [])).rejects.toThrow(
      'Main runtime dependency is not installed: missing-package'
    )
  })
})
