import type { ExtensionCapabilityKind, ExtensionToolDefinition } from '../../shared/extension-types'
import type { ToolDefinition } from '../../runtime/tools/tool-executor'
import type { ExtensionHostBridgeDeps } from './extension-host-bridge'
import { executeExtensionHttpTool, type ExtensionFetch } from './extension-http-tool'
import { executeExtensionJsTool, type ExtensionJsStorage } from './extension-js-tool'
import type { ExtensionService, RuntimeExtension } from './extension-service'
import { ToolNamer, sanitizeDescription } from '../../shared/tool-naming'

const EXTENSION_TOOL_PREFIX = 'extension__'
const MAX_INPUT_BYTES = 128 * 1024

/**
 * Admission hook supplied by the Main process. It is mandatory: without it the declarative
 * tools would execute HTTP or JS calls straight from the model, bypassing declared/granted/approval
 * gates. Keep this module free of Electron imports so it stays testable in isolation.
 */
export type ExtensionCallAdmission = (call: {
  extensionId: string
  toolName: string
  toolKind?: 'http' | 'js'
  input: Record<string, unknown>
}) => Promise<{ decision: 'allow' } | { decision: 'deny'; reason: string }>

export interface ExtensionRuntimeToolOptions {
  fetch?: ExtensionFetch
  storageFor?: (extensionId: string) => ExtensionJsStorage
  grantedCapabilitiesFor?: (extensionId: string) => Promise<readonly ExtensionCapabilityKind[]>
  hostBridgeDeps?: Omit<ExtensionHostBridgeDeps, 'grantedCapabilities' | 'filesBridge'>
}

/** Stable, never-reused external-name allocator for extension tools across agent-run restarts. */
const extensionToolNamer = new ToolNamer()

export function extensionRuntimeToolName(extensionId: string, toolName: string): string {
  return extensionToolNamer.nameFor(
    `extension:${extensionId}:${toolName}`,
    `${EXTENSION_TOOL_PREFIX}${extensionId}__${toolName}`
  )
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isReadOnly(tool: ExtensionToolDefinition): boolean {
  if (typeof tool.readOnly === 'boolean') return tool.readOnly
  return (
    tool.kind === 'http' && ['GET', 'HEAD'].includes((tool.http?.method ?? 'GET').toUpperCase())
  )
}

function validateInput(input: unknown, schema: Record<string, unknown>): Record<string, unknown> {
  if (!isObject(input) || Buffer.byteLength(JSON.stringify(input)) > MAX_INPUT_BYTES)
    throw new Error('INVALID_TOOL_INPUT')
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === 'string')
    : []
  if (required.some((key) => !Object.hasOwn(input, key))) throw new Error('INVALID_TOOL_INPUT')
  const properties = isObject(schema.properties) ? schema.properties : undefined
  if (schema.additionalProperties === false && properties) {
    if (Object.keys(input).some((key) => !Object.hasOwn(properties, key)))
      throw new Error('INVALID_TOOL_INPUT')
  }
  return input
}

function definition(
  service: Pick<ExtensionService, 'getRuntime'> & Partial<Pick<ExtensionService, 'getAssetPath'>>,
  extension: RuntimeExtension,
  tool: ExtensionToolDefinition,
  admit: ExtensionCallAdmission,
  options?: ExtensionRuntimeToolOptions
): ToolDefinition | null {
  if (tool.kind !== 'http' && tool.kind !== 'js') return null
  if (tool.kind === 'js' && (!tool.handler || !extension.manifest.entry || !service.getAssetPath)) {
    return null
  }
  const name = extensionRuntimeToolName(extension.id, tool.name)
  return {
    name,
    description: sanitizeDescription(`[Extension: ${extension.manifest.name}] ${tool.description}`),
    inputSchema: tool.inputSchema,
    effect: isReadOnly(tool) ? 'read' : 'write',
    validate: (input) => validateInput(input, tool.inputSchema),
    resources: async () => [`extension:${extension.id}:${tool.name}`],
    execute: async (input, context) => {
      const verdict = await admit({
        extensionId: extension.id,
        toolName: tool.name,
        toolKind: tool.kind,
        input: input as Record<string, unknown>
      })
      // A thrown admission hook also fails closed — no HTTP or JS call leaves the process.
      if (verdict.decision === 'deny') {
        throw new Error(`EXTENSION_CALL_DENIED: ${verdict.reason}`)
      }
      if (tool.kind === 'js') {
        const entryPath = service.getAssetPath!(extension.id, extension.manifest.entry!)
        const grantedCapabilities = options?.grantedCapabilitiesFor
          ? await options.grantedCapabilitiesFor(extension.id)
          : undefined
        return await executeExtensionJsTool({
          manifest: extension.manifest,
          enabled: extension.enabled,
          config: extension.config,
          entryPath,
          toolName: tool.name,
          input: input as Record<string, unknown>,
          ...(options?.fetch ? { fetch: options.fetch } : {}),
          ...(options?.storageFor ? { storage: options.storageFor(extension.id) } : {}),
          ...(grantedCapabilities ? { grantedCapabilities } : {}),
          ...(options?.hostBridgeDeps ? { hostBridgeDeps: options.hostBridgeDeps } : {}),
          signal: context.signal
        })
      }
      return await executeExtensionHttpTool({
        manifest: extension.manifest,
        enabled: extension.enabled,
        config: extension.config,
        toolName: tool.name,
        input: input as Record<string, unknown>,
        ...(options?.fetch ? { fetch: options.fetch } : {}),
        signal: context.signal
      })
    }
  }
}

/**
 * Builds Main-owned extension tools (`http` and sandboxed `js`) for the explicit run snapshot.
 * Disabled, missing, and malformed extensions are never exposed to the model. Config comes from
 * ExtensionService only at execution construction; it must not be copied into RunSpec, events,
 * or the renderer.
 */
export async function createExtensionRuntimeTools(
  service: Pick<ExtensionService, 'getRuntime'> & Partial<Pick<ExtensionService, 'getAssetPath'>>,
  extensionIds: readonly string[] | undefined,
  admit: ExtensionCallAdmission,
  options?: ExtensionRuntimeToolOptions
): Promise<ToolDefinition[]> {
  const ids = [...new Set(extensionIds ?? [])]
  const extensions = await Promise.all(
    ids.map(async (id) => {
      try {
        return await service.getRuntime(id)
      } catch {
        return null
      }
    })
  )
  const names = new Set<string>()
  const result: ToolDefinition[] = []
  for (const extension of extensions) {
    if (!extension?.enabled) continue
    for (const tool of extension.manifest.tools) {
      const item = definition(service, extension, tool, admit, options)
      if (!item || names.has(item.name)) continue
      names.add(item.name)
      result.push(item)
    }
  }
  return result
}
