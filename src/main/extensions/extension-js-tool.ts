import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { hasCapability, requiredCapabilities } from '../../shared/extension-capabilities'
import type {
  ExtensionCapabilityKind,
  ExtensionFetchResponse,
  ExtensionManifest,
  ExtensionToolDefinition,
  ExtensionToolResult
} from '../../shared/extension-types'
import { createExtensionFilesBridge, type ExtensionFilesBridge } from './extension-files-bridge'
import {
  CapabilityDeniedError,
  createExtensionHostBridge,
  type ExtensionHostBridge,
  type ExtensionHostBridgeDeps
} from './extension-host-bridge'
import { isExtensionNetworkAllowed, type ExtensionFetch } from './extension-http-tool'
import { getExtensionDataDir } from './extension-paths'

const MAX_REDIRECTS = 5
const MAX_RESPONSE_BYTES = 128 * 1024
const DEFAULT_EXEC_TIMEOUT_MS = 30_000

export interface ExtensionJsStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

export interface ExtensionJsFetchRequest {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
}

const DEFAULT_MEMORY_STORAGES = new Map<string, Map<string, unknown>>()

export function getDefaultExtensionJsStorage(extensionId: string): ExtensionJsStorage {
  let map = DEFAULT_MEMORY_STORAGES.get(extensionId)
  if (!map) {
    map = new Map<string, unknown>()
    DEFAULT_MEMORY_STORAGES.set(extensionId, map)
  }
  const store = map
  return {
    get: async (key: string) => store.get(key),
    set: async (key: string, value: unknown) => {
      store.set(key, value)
    },
    delete: async (key: string) => {
      store.delete(key)
    }
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function findJsTool(manifest: ExtensionManifest, toolName: string): ExtensionToolDefinition {
  const tool = manifest.tools.find((candidate) => candidate.name === toolName)
  if (!tool) throw new Error('Tool "' + toolName + '" not found in extension "' + manifest.id + '"')
  if (tool.kind !== 'js' || !tool.handler)
    throw new Error('Tool "' + toolName + '" is not a JS handler tool')
  return tool
}

function sanitizeResponseHeaders(response: Response): Record<string, string> {
  const sensitive = new Set(['authorization', 'proxy-authenticate', 'set-cookie', 'x-api-key'])
  return Object.fromEntries(
    [...response.headers.entries()]
      .map(([key, value]) => [key.toLowerCase(), value] as const)
      .filter(([key]) => !sensitive.has(key))
  )
}

async function readResponseText(response: Response): Promise<string> {
  const length = Number(response.headers.get('content-length'))
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES)
    throw new Error('Extension response exceeds size limit')
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      bytes += next.value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new Error('Extension response exceeds size limit')
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(output)
}

async function executeSandboxedFetch(
  manifest: ExtensionManifest,
  request: ExtensionJsFetchRequest | string,
  fetcher: ExtensionFetch,
  signal?: AbortSignal
): Promise<ExtensionFetchResponse> {
  const reqObj: ExtensionJsFetchRequest = typeof request === 'string' ? { url: request } : request
  if (!isObject(reqObj) || typeof reqObj.url !== 'string') {
    throw new Error('Invalid ctx.fetch request: url is required')
  }
  let url = reqObj.url
  let method = (typeof reqObj.method === 'string' ? reqObj.method : 'GET').toUpperCase()
  const headers: Record<string, string> = isObject(reqObj.headers)
    ? Object.fromEntries(Object.entries(reqObj.headers).map(([key, value]) => [key, String(value)]))
    : {}
  const body =
    reqObj.body === undefined || reqObj.body === null
      ? undefined
      : typeof reqObj.body === 'string'
        ? reqObj.body
        : JSON.stringify(reqObj.body)

  let response: Response | undefined
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    if (!isExtensionNetworkAllowed(manifest, url)) {
      throw new Error('Network access denied for ' + (url || '(empty url)'))
    }
    const requestBody = method === 'GET' || method === 'HEAD' ? undefined : body
    response = await fetcher(url, {
      method,
      headers,
      body: requestBody,
      redirect: 'manual',
      signal
    })
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get('location'))
      break
    if (redirectCount === MAX_REDIRECTS) throw new Error('Extension fetch exceeded redirect limit')
    url = new URL(response.headers.get('location')!, url).toString()
    if (response.status === 303) {
      method = 'GET'
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-type') delete headers[key]
      }
    }
  }
  if (!response) throw new Error('Extension fetch failed')
  const text = await readResponseText(response)
  let json: unknown
  try {
    json = text.trim() ? JSON.parse(text) : undefined
  } catch {
    json = undefined
  }
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    headers: sanitizeResponseHeaders(response),
    text,
    ...(json === undefined ? {} : { json })
  }
}

function createGatedFilesBridge(
  bridge: ExtensionFilesBridge,
  granted: readonly ExtensionCapabilityKind[]
): Omit<ExtensionFilesBridge, 'resolveUploadPath'> {
  const requireCap = (cap: ExtensionCapabilityKind, action: string): void => {
    if (!hasCapability(granted, cap)) {
      throw new CapabilityDeniedError(cap, action)
    }
  }
  return {
    list: async (relDir?: string) => {
      requireCap('filesystem.read', 'ctx.files.list')
      return await bridge.list(relDir)
    },
    stat: async (relPath: string) => {
      requireCap('filesystem.read', 'ctx.files.stat')
      return await bridge.stat(relPath)
    },
    readText: async (relPath: string) => {
      requireCap('filesystem.read', 'ctx.files.readText')
      return await bridge.readText(relPath)
    },
    writeText: async (relPath: string, content: string) => {
      requireCap('filesystem.write', 'ctx.files.writeText')
      return await bridge.writeText(relPath, content)
    },
    writeBase64: async (relPath: string, base64: string, options?: { maxBytes?: number }) => {
      requireCap('filesystem.write', 'ctx.files.writeBase64')
      return await bridge.writeBase64(relPath, base64, options)
    },
    remove: async (relPath: string) => {
      requireCap('filesystem.write', 'ctx.files.remove')
      return await bridge.remove(relPath)
    }
  }
}

function resolveLocalExtensionAsset(extensionRoot: string, relPath: string): string {
  if (typeof relPath !== 'string' || !relPath.trim() || relPath.includes('\0')) {
    throw new Error('Invalid local extension asset path')
  }
  const root = path.resolve(extensionRoot)
  const target = path.resolve(root, relPath)
  const rel = path.relative(root, target)
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Local asset escapes extension directory: ${relPath}`)
  }
  return target
}

/**
 * Executes a `kind: 'js'` extension tool inside a restricted `vm` context.
 * No Node built-ins (`require`, `import`, `process`, `fs`, `child_process`) or
 * ambient `fetch` are exposed; all network traffic flows through `ctx.fetch`
 * guarded by `isExtensionNetworkAllowed(manifest, url)`, and file/host bridges
 * are strictly gated by `grantedCapabilities` (fail-closed).
 */
export async function executeExtensionJsTool(args: {
  manifest: ExtensionManifest
  enabled: boolean
  config: Record<string, string>
  entryPath: string
  toolName: string
  input?: Record<string, unknown>
  fetch?: ExtensionFetch
  storage?: ExtensionJsStorage
  grantedCapabilities?: readonly ExtensionCapabilityKind[]
  files?: ExtensionFilesBridge
  host?: ExtensionHostBridge
  hostBridgeDeps?: Omit<ExtensionHostBridgeDeps, 'grantedCapabilities' | 'filesBridge'>
  extensionDataBaseDir?: string
  signal?: AbortSignal
  timeoutMs?: number
}): Promise<ExtensionToolResult> {
  if (!args.enabled) throw new Error('Extension "' + args.manifest.id + '" is disabled')
  const tool = findJsTool(args.manifest, args.toolName)
  const handlerName = tool.handler!
  const code = await readFile(args.entryPath, 'utf8')
  const fetcher = args.fetch ?? fetch
  const storage = args.storage ?? getDefaultExtensionJsStorage(args.manifest.id)
  const timeoutMs = args.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS
  const extensionRoot = path.dirname(path.resolve(args.entryPath))
  const grantedCapabilities = args.grantedCapabilities ?? requiredCapabilities(args.manifest)

  const rawFilesBridge =
    args.files ??
    createExtensionFilesBridge(getExtensionDataDir(args.manifest.id, args.extensionDataBaseDir))
  const gatedFiles = createGatedFilesBridge(rawFilesBridge, grantedCapabilities)
  const hostBridge =
    args.host ??
    createExtensionHostBridge({
      grantedCapabilities,
      filesBridge: rawFilesBridge,
      ...args.hostBridgeDeps
    })

  const loadedModules = new Set<string>()
  const sandbox: Record<string, unknown> = {
    console: {
      log: () => undefined,
      warn: () => undefined,
      error: () => undefined
    },
    URL,
    URLSearchParams,
    JSON,
    Math,
    Date,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Error,
    TypeError,
    Map,
    Set,
    Promise,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    encodeURIComponent,
    decodeURIComponent,
    __olaSha256: (text: string) =>
      crypto
        .createHash('sha256')
        .update(String(text ?? ''), 'utf8')
        .digest('hex'),
    __olaReadLocalJson: (relPath: string) => {
      const target = resolveLocalExtensionAsset(extensionRoot, relPath)
      if (!target.endsWith('.json')) {
        throw new Error('Only .json files may be read via __olaReadLocalJson')
      }
      return JSON.parse(readFileSync(target, 'utf8'))
    }
  }
  sandbox.globalThis = sandbox
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false }
  })
  sandbox.__olaLoadLocal = (relPath: string) => {
    const target = resolveLocalExtensionAsset(extensionRoot, relPath)
    if (!target.endsWith('.js')) {
      throw new Error('Only .js files may be loaded via __olaLoadLocal')
    }
    if (loadedModules.has(target)) return
    loadedModules.add(target)
    const moduleCode = readFileSync(target, 'utf8')
    vm.runInContext(moduleCode, context, {
      filename: relPath,
      timeout: Math.min(timeoutMs, 5_000)
    })
  }
  vm.runInContext(code, context, {
    filename: args.manifest.entry || 'index.js',
    timeout: Math.min(timeoutMs, 5_000)
  })

  const root = sandbox.olaExtension
  const handlers = isObject(root) && isObject(root.handlers) ? root.handlers : null
  const fn = handlers ? handlers[handlerName] : undefined
  if (typeof fn !== 'function') {
    throw new Error(
      'Handler "' + handlerName + '" not registered in extension "' + args.manifest.id + '"'
    )
  }

  const ctx = {
    config: { ...args.config },
    fetch: (request: ExtensionJsFetchRequest | string) =>
      executeSandboxedFetch(args.manifest, request, fetcher, args.signal),
    storage,
    files: gatedFiles,
    host: hostBridge
  }

  const rawResult = await (
    fn as (input: Record<string, unknown>, context: typeof ctx) => Promise<unknown>
  )(args.input ?? {}, ctx)

  const out = isObject(rawResult) ? rawResult : {}
  const text = typeof out.text === 'string' ? out.text : JSON.stringify(rawResult ?? '')
  const data = isObject(out.data) ? out.data : { value: rawResult ?? null }
  const ui = isObject(out.ui) ? out.ui : undefined
  const artifacts = Array.isArray(out.artifacts) ? out.artifacts : []

  return {
    __olaExtensionResult: true,
    extensionId: args.manifest.id,
    toolName: tool.name,
    text,
    data,
    artifacts: artifacts as ExtensionToolResult['artifacts'],
    ...(ui ? { ui: ui as ExtensionToolResult['ui'] } : {})
  }
}
