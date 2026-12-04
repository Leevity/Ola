import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isBuiltin } from 'node:module'

const requirePattern =
  /(?:[\w$]*require[\w$]*(?:\.resolve)?|import(?:\.meta\.resolve)?)\s*\(\s*(['"])([^'"]+)\1\s*\)/g
const staticImportPattern = /(?:^|[\r\n;])\s*import\s+(?:[\w$*{}\s,]+\s+from\s+)?(['"])([^'"]+)\1/g
const createRequireAliasPattern =
  /(?:(?:\b(?:const|let|var)\b|[,;])\s*)([\w$]+)\s*=\s*(?:[\w$]+\.)*createRequire\s*\(/g
const barePackageSpecifierPattern =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(?:\/[^\s'"]*)?$/

function packageName(specifier) {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function addSpecifier(names, specifier) {
  if (
    specifier.startsWith('.') ||
    specifier.startsWith('#') ||
    specifier.startsWith('node:') ||
    isAbsolute(specifier) ||
    isBuiltin(specifier) ||
    specifier === 'electron' ||
    !barePackageSpecifierPattern.test(specifier)
  ) {
    return
  }
  names.add(packageName(specifier))
}

function findClosingParenthesis(source, openIndex) {
  let depth = 0
  let quote = null

  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index]
    if (quote) {
      if (character === '\\') index += 1
      else if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character
      continue
    }
    if (character === '(') depth += 1
    else if (character === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }

  return -1
}

export function collectRuntimeDependencySpecifiers(source) {
  const names = new Set()

  for (const match of source.matchAll(requirePattern)) {
    addSpecifier(names, match[2])
  }

  for (const match of source.matchAll(staticImportPattern)) {
    addSpecifier(names, match[2])
  }

  // Minification can rename the createRequire binding to a short alias and chain
  // adjacent declarations with commas, e.g. `...,QC=LO.createRequire(...);QC.resolve("pkg")`.
  for (const match of source.matchAll(createRequireAliasPattern)) {
    const alias = escapeRegExp(match[1])
    const aliasCallPattern = new RegExp(
      `(?:^|[^\\w$.])${alias}(?:\\.resolve)?\\s*\\(\\s*(['"])([^'"]+)\\1\\s*\\)`,
      'g'
    )
    for (const call of source.matchAll(aliasCallPattern)) {
      addSpecifier(names, call[2])
    }
  }

  // Also cover direct calls such as createRequire(import.meta.url)("pkg") or .resolve("pkg").
  const createRequirePattern = /(?:[\w$]+\.)*createRequire\s*\(/g
  for (const match of source.matchAll(createRequirePattern)) {
    const openIndex = source.indexOf('(', match.index)
    const closeIndex = findClosingParenthesis(source, openIndex)
    if (closeIndex === -1) continue

    let callIndex = closeIndex + 1
    while (callIndex < source.length && /\s/.test(source[callIndex])) callIndex += 1
    const argument = source
      .slice(callIndex)
      .match(/^(?:\.\s*resolve\s*)?\(\s*(['"])([^'"]+)\1\s*\)/)
    if (argument) addSpecifier(names, argument[2])
  }

  return names
}

async function collectOutputFiles(directory) {
  const files = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await collectOutputFiles(entryPath)))
    else if (/\.(?:cjs|js|mjs)$/.test(entry.name)) files.push(entryPath)
  }
  return files
}

async function directoryExists(directory) {
  try {
    return (await stat(directory)).isDirectory()
  } catch {
    return false
  }
}

export async function collectRuntimeMainDependencies(root, packageJson, explicitDependencies) {
  const runtimeDependencies = new Set(explicitDependencies)
  const outputFiles = await collectOutputFiles(join(root, 'out/main'))
  for (const optionalOutput of ['out/runtime', 'out/storage']) {
    const directory = join(root, optionalOutput)
    if (await directoryExists(directory)) {
      outputFiles.push(...(await collectOutputFiles(directory)))
    }
  }

  for (const file of outputFiles) {
    const source = await readFile(file, 'utf8')
    for (const name of collectRuntimeDependencySpecifiers(source)) {
      runtimeDependencies.add(name)
    }
  }

  const dependencies = {}
  for (const name of [...runtimeDependencies].sort()) {
    const packagePath = join(root, 'node_modules', ...name.split('/'), 'package.json')
    let installedPackage
    try {
      installedPackage = JSON.parse(await readFile(packagePath, 'utf8'))
    } catch {
      throw new Error(`Main runtime dependency is not installed: ${name}`)
    }
    const declaredVersion =
      packageJson.dependencies?.[name] ??
      packageJson.optionalDependencies?.[name] ??
      packageJson.devDependencies?.[name]
    dependencies[name] = declaredVersion ?? installedPackage.version
  }

  return dependencies
}
