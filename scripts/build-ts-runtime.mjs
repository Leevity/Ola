import { build } from 'esbuild'
import { mkdir, copyFile } from 'node:fs/promises'

await mkdir('out/runtime', { recursive: true })
await mkdir('out/main', { recursive: true })
await build({
  entryPoints: ['src/runtime/host/cli.ts'],
  outfile: 'out/runtime/cli.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  banner: { js: '#!/usr/bin/env node' },
  // ws is a CommonJS package with Node built-in imports. Keep it external so
  // the ESM CLI loads its supported wrapper instead of an invalid inlined
  // dynamic require shim. node-pty ships a native addon and must also stay external.
  external: ['ws', 'node-pty'],
  sourcemap: true
})
await copyFile('src/runtime/storage/journal-worker.mjs', 'out/runtime/journal-worker.mjs')
await copyFile('src/runtime/storage/journal-schema.mjs', 'out/runtime/journal-schema.mjs')
await copyFile('src/runtime/storage/business-worker.mjs', 'out/runtime/business-worker.mjs')
await copyFile('src/runtime/storage/business-schema.mjs', 'out/runtime/business-schema.mjs')

// The isolated runtime runs as an Electron utilityProcess. It resolves its
// journal Worker beside itself and the lease Worker one directory up, so it
// shares the layout above instead of inventing a second one.
await build({
  entryPoints: ['src/runtime/host/isolated.ts'],
  outfile: 'out/runtime/isolated.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['ws'],
  sourcemap: true
})

// Electron Main also constructs RunJournal directly. The Worker URL is kept
// dynamic by design, so Rollup cannot discover this sibling asset.
await copyFile('src/runtime/storage/journal-worker.mjs', 'out/main/journal-worker.mjs')
await copyFile('src/runtime/storage/journal-schema.mjs', 'out/main/journal-schema.mjs')
await copyFile('src/runtime/storage/business-worker.mjs', 'out/main/business-worker.mjs')
await copyFile('src/runtime/storage/business-schema.mjs', 'out/main/business-schema.mjs')

// The Electron Main bundle keeps this Worker as a runtime URL so it cannot be
// inlined by Rollup. Keep it beside out/main/index.js for the TS CodeGraph mode.
await copyFile('src/runtime/codegraph/graph-store-worker.mjs', 'out/main/graph-store-worker.mjs')

await mkdir('out/storage', { recursive: true })
await copyFile('src/runtime/storage/lease-worker.mjs', 'out/storage/lease-worker.mjs')
