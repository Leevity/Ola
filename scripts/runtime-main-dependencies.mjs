import { readdir, readFile, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isBuiltin } from 'node:module'
import ts from 'typescript'

const requirePattern =
  /(?:[\w$]*require[\w$]*(?:\.resolve)?|import(?:\.meta\.resolve)?)\s*\(\s*(['"])([^'"]+)\1\s*\)/g
const staticImportPattern = /(?:^|[\r\n;])\s*import\s+(?:[\w$*{}\s,]+\s+from\s+)?(['"])([^'"]+)\1/g
const barePackageSpecifierPattern =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(?:\/[^\s'"]*)?$/

function packageName(specifier) {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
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

function isCreateRequireCall(node) {
  if (!node || !ts.isCallExpression(node)) return false
  const callee = node.expression
  if (ts.isIdentifier(callee)) return callee.text === 'createRequire'
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'createRequire'
}

function literalText(node) {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  return null
}

function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  )
}

function isBlockScope(node) {
  return (
    ts.isBlock(node) ||
    ts.isModuleBlock(node) ||
    ts.isCaseBlock(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isCatchClause(node)
  )
}

function collectCreateRequireAliasSpecifiers(source, names) {
  const sourceFile = ts.createSourceFile(
    'bundle.js',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  )
  const scopes = new Map()

  function scopeOf(node) {
    let current = node
    while (current) {
      if (current === sourceFile || isFunctionLike(current) || isBlockScope(current)) return current
      current = current.parent
    }
    return sourceFile
  }

  function functionScopeOf(node) {
    let current = node
    while (current) {
      if (current === sourceFile || isFunctionLike(current)) return current
      current = current.parent
    }
    return sourceFile
  }

  function ensure(scope) {
    let bindings = scopes.get(scope)
    if (!bindings) {
      bindings = new Map()
      scopes.set(scope, bindings)
    }
    return bindings
  }

  function bind(scope, name, record) {
    const bindings = ensure(scope)
    const list = bindings.get(name) || []
    list.push(record)
    bindings.set(name, list)
  }

  function declareName(nameNode, record, declaration) {
    if (!nameNode) return
    if (ts.isIdentifier(nameNode)) {
      const isVar = record.kind === 'var'
      bind(
        isVar ? functionScopeOf(declaration) : scopeOf(declaration.parent || declaration),
        nameNode.text,
        record
      )
      return
    }
    if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
      for (const element of nameNode.elements) {
        if (ts.isBindingElement(element)) declareName(element.name, record, declaration)
      }
    }
  }

  function visitDeclarations(node) {
    if (ts.isVariableDeclaration(node)) {
      const flags = node.parent && ts.isVariableDeclarationList(node.parent) ? node.parent.flags : 0
      const kind = flags & ts.NodeFlags.BlockScoped ? 'lexical' : 'var'
      const record = { kind, createRequire: isCreateRequireCall(node.initializer) }
      declareName(node.name, record, node)
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      bind(scopeOf(node.parent || node), node.name.text, { kind: 'lexical', createRequire: false })
    } else if (ts.isClassDeclaration(node) && node.name) {
      bind(scopeOf(node.parent || node), node.name.text, { kind: 'lexical', createRequire: false })
    } else if (isFunctionLike(node)) {
      for (const param of node.parameters || []) {
        declareName(param.name, { kind: 'lexical', createRequire: false }, param)
      }
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      declareName(
        node.variableDeclaration.name,
        { kind: 'lexical', createRequire: false },
        node.variableDeclaration
      )
    }
    ts.forEachChild(node, visitDeclarations)
  }

  visitDeclarations(sourceFile)

  function resolve(identifier) {
    let current = identifier.parent
    while (current) {
      if (current === sourceFile || isFunctionLike(current) || isBlockScope(current)) {
        const bindings = scopes.get(current)
        const list = bindings && bindings.get(identifier.text)
        if (list && list.length) return list
      }
      current = current.parent
    }
    return null
  }

  function bindingIsCreateRequire(identifier) {
    const list = resolve(identifier)
    return Boolean(
      list &&
        list.some((record) => record.createRequire) &&
        list.every((record) => record.createRequire)
    )
  }

  function visitCalls(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      let target = null
      if (ts.isIdentifier(callee)) target = callee
      else if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'resolve' &&
        ts.isIdentifier(callee.expression)
      ) {
        target = callee.expression
      }
      if (target && bindingIsCreateRequire(target)) {
        const specifier = literalText(node.arguments[0])
        if (specifier) addSpecifier(names, specifier)
      }
    }
    ts.forEachChild(node, visitCalls)
  }

  visitCalls(sourceFile)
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
  // adjacent declarations with commas. Resolve the alias through lexical scope so a
  // reused minified name such as s("default") is not treated as a package load.
  collectCreateRequireAliasSpecifiers(source, names)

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
