import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve('src/renderer/src')

function walk(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (full.endsWith('.ts') || full.endsWith('.tsx')) out.push(full)
  }
  return out
}

function resolveImport(fromFile: string, spec: string): string | null {
  let base: string
  if (spec.startsWith('@renderer/')) {
    base = path.join(root, spec.slice('@renderer/'.length))
  } else if (spec.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), spec)
  } else {
    return null
  }
  for (const cand of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx')
  ]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
  }
  return null
}

const files = [...walk(path.join(root, 'stores')), ...walk(path.join(root, 'lib/agent'))]
const adj = new Map<string, string[]>()

for (const file of files) {
  const txt = fs.readFileSync(file, 'utf8')
  const edges = new Set<string>()
  for (const match of txt.matchAll(
    /^\s*import\s+(?!type\b)[\s\S]*?from\s+["']([^"']+)["']/gm
  )) {
    const target = resolveImport(file, match[1])
    if (target) edges.add(target)
  }
  adj.set(file, [...edges])
}

const rel = (p: string): string => path.relative(root, p)
const isStore = (p: string): boolean => rel(p).startsWith('stores/')
const isAgent = (p: string): boolean => rel(p).startsWith('lib/agent/')

const cycles: string[][] = []
const visited = new Set<string>()

function dfs(u: string, stack: string[], onStack: Set<string>): void {
  visited.add(u)
  stack.push(u)
  onStack.add(u)

  for (const v of adj.get(u) ?? []) {
    if (!adj.has(v)) continue
    if (onStack.has(v)) {
      const idx = stack.indexOf(v)
      const cycle = stack.slice(idx)
      if (cycle.some(isStore) && cycle.some(isAgent)) {
        cycles.push(cycle.map(rel))
      }
    } else if (!visited.has(v)) {
      dfs(v, stack, onStack)
    }
  }

  stack.pop()
  onStack.delete(u)
}

for (const file of files) {
  if (!visited.has(file)) dfs(file, [], new Set())
}

if (cycles.length > 0) {
  console.error(`Renderer cross-layer cycles detected (stores <-> lib/agent): ${cycles.length}`)
  for (const cycle of cycles) {
    console.error(`  CYCLE: ${cycle.join(' -> ')} -> ${cycle[0]}`)
  }
  process.exit(1)
}

console.log(`Renderer cycle gate passed: 0 cross-layer cycles across ${files.length} files (stores <-> lib/agent)`)
