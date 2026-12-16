import fs from 'node:fs'
import path from 'node:path'

const repoRoot = process.cwd()
const srcRoot = path.join(repoRoot, 'src')
const rendererRoot = path.join(srcRoot, 'renderer')
const sharedRoot = path.join(srcRoot, 'shared')
const mainRoot = path.join(srcRoot, 'main')
const runtimeRoot = path.join(srcRoot, 'runtime')
const preloadRoot = path.join(srcRoot, 'preload')

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx'])

const IMPORT_PATTERNS = [
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
  /import\(\s*['"]([^'"]+)['"]\s*\)/g
]

interface Violation {
  file: string
  specifier: string
  reason: string
}

function collectFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const files: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectFiles(fullPath))
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath)
    }
  }
  return files
}

function isInside(target: string, parent: string): boolean {
  const rel = path.relative(parent, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1')
}

function extractSpecifiers(source: string): string[] {
  const cleaned = stripComments(source)
  const specifiers: string[] = []
  for (const pattern of IMPORT_PATTERNS) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(cleaned); match !== null; match = pattern.exec(cleaned)) {
      const spec = match[1]
      if (spec) specifiers.push(spec)
    }
  }
  return specifiers
}

function checkRenderer(): Violation[] {
  const violations: Violation[] = []
  for (const file of collectFiles(rendererRoot)) {
    const content = fs.readFileSync(file, 'utf8')
    const relFile = path.relative(repoRoot, file)
    for (const specifier of extractSpecifiers(content)) {
      if (specifier.startsWith('.')) {
        const resolved = path.resolve(path.dirname(file), specifier)
        if (isInside(resolved, mainRoot)) {
          violations.push({
            file: relFile,
            specifier,
            reason: 'renderer must not import from src/main (extract shared contract to src/shared)'
          })
        } else if (isInside(resolved, runtimeRoot)) {
          violations.push({
            file: relFile,
            specifier,
            reason:
              'renderer must not import from src/runtime (extract pure helpers/types to src/shared)'
          })
        } else if (isInside(resolved, preloadRoot)) {
          violations.push({
            file: relFile,
            specifier,
            reason: 'renderer must not import from src/preload'
          })
        }
      }
    }
  }
  return violations
}

function checkShared(): Violation[] {
  const violations: Violation[] = []
  for (const file of collectFiles(sharedRoot)) {
    const content = fs.readFileSync(file, 'utf8')
    const relFile = path.relative(repoRoot, file)
    for (const specifier of extractSpecifiers(content)) {
      if (specifier === 'electron' || specifier.startsWith('electron/')) {
        violations.push({
          file: relFile,
          specifier,
          reason: 'src/shared must not import Electron APIs'
        })
        continue
      }
      if (specifier.startsWith('@renderer/')) {
        violations.push({
          file: relFile,
          specifier,
          reason: 'src/shared must not import renderer modules'
        })
        continue
      }
      if (specifier.startsWith('.')) {
        const resolved = path.resolve(path.dirname(file), specifier)
        if (
          isInside(resolved, mainRoot) ||
          isInside(resolved, preloadRoot) ||
          isInside(resolved, rendererRoot) ||
          isInside(resolved, runtimeRoot)
        ) {
          violations.push({
            file: relFile,
            specifier,
            reason: 'src/shared must not depend on main, preload, renderer, or runtime layers'
          })
        }
      }
    }
  }
  return violations
}

const violations = [...checkRenderer(), ...checkShared()]

if (violations.length > 0) {
  console.error(`[verify-layer-boundaries] Found ${violations.length} layer boundary violation(s):`)
  for (const violation of violations) {
    console.error(`  - ${violation.file} -> "${violation.specifier}" (${violation.reason})`)
  }
  process.exit(1)
}

console.log(
  '[verify-layer-boundaries] OK: 0 cross-layer violations in src/renderer and src/shared.'
)
