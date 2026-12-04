import { RuntimeError } from '../../shared/runtime/contracts'
import type { ToolDefinition } from '../../runtime/tools/tool-executor'
import { requestCodeGraph } from '../ipc/codegraph-handlers'

const MAX_CODEGRAPH_QUERY_CHARS = 2048
const MAX_CODEGRAPH_OUTPUT_CHARS = 28 * 1024

interface CodeGraphExploreInput {
  query: string
}

function validateInput(value: unknown): CodeGraphExploreInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RuntimeError('INVALID_TOOL_INPUT', 'input must be a JSON object')
  }
  const record = value as Record<string, unknown>
  const unexpected = Object.keys(record).filter((key) => key !== 'query' && key !== 'projectPath')
  if (unexpected.length > 0) {
    throw new RuntimeError('INVALID_TOOL_INPUT', 'allowed keys: [query, projectPath]')
  }
  const query = typeof record.query === 'string' ? record.query.trim() : ''
  if (!query || query.length > MAX_CODEGRAPH_QUERY_CHARS) {
    throw new RuntimeError('INVALID_TOOL_INPUT', 'query must be a non-empty string')
  }
  return { query }
}

function formatBoundedOutput(value: unknown): string {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value)
  if (serialized.length <= MAX_CODEGRAPH_OUTPUT_CHARS) return serialized
  return `${serialized.slice(0, MAX_CODEGRAPH_OUTPUT_CHARS)}\n...[codegraph_explore output truncated]`
}

/**
 * Main-owned CodeGraph exploration tool strictly bound to the approved local
 * workspace root. Never trusts model-supplied arbitrary filesystem paths.
 */
export function createCodeGraphExploreRuntimeTool(
  workspaceRoot: string,
  exploreFn: (method: string, params: Record<string, unknown>) => Promise<unknown> = (
    method,
    params
  ) => requestCodeGraph({ method, params })
): ToolDefinition {
  return {
    name: 'codegraph_explore',
    description:
      'Explore the indexed code graph for related definitions, references, callers, exports and files in the active workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Symbol name or code-structure question.' },
        projectPath: {
          type: 'string',
          description: 'Optional project root hint (confined to the active workspace).'
        }
      },
      required: ['query']
    },
    effect: 'read',
    validate: validateInput,
    resources: async () => [workspaceRoot],
    execute: async (rawInput, context) => {
      const { query } = rawInput as CodeGraphExploreInput
      context.signal.throwIfAborted()
      const args = { query, workingFolder: workspaceRoot }
      let result = await exploreFn('codegraph/explore', args)
      if (
        result &&
        typeof result === 'object' &&
        (result as { errorKind?: unknown }).errorKind === 'not_indexed'
      ) {
        context.signal.throwIfAborted()
        const indexed = await exploreFn('codegraph/index', { workingFolder: workspaceRoot })
        if (
          indexed &&
          typeof indexed === 'object' &&
          (indexed as { success?: unknown }).success === true
        ) {
          context.signal.throwIfAborted()
          result = await exploreFn('codegraph/explore', args)
        } else {
          result = indexed
        }
      }
      return formatBoundedOutput(result)
    }
  }
}
