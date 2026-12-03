import { runIsolatedJsExtensionTool } from '../extensions/extension-js-sandbox'

type ExtensionJsExecutionResult = {
  success: boolean
  content?: string
  error?: string
}

type JsExtensionExecuteParams = {
  code?: unknown
  input?: unknown
  timeoutMs?: unknown
}

/**
 * Execute a custom JS extension payload inside the isolated child-process sandbox.
 * Never evaluates third-party code in the Electron main process or `node:vm`.
 */
export async function executeJsExtensionToolInMain(
  rawParams: unknown
): Promise<ExtensionJsExecutionResult> {
  if (!rawParams || typeof rawParams !== 'object') {
    return { success: false, error: 'Invalid JS extension parameters' }
  }
  const params = rawParams as JsExtensionExecuteParams
  if (typeof params.code !== 'string' || !params.code.trim()) {
    return { success: false, error: 'Missing JS extension code' }
  }

  return await runIsolatedJsExtensionTool({
    code: params.code,
    input: params.input,
    timeoutMs: typeof params.timeoutMs === 'number' ? params.timeoutMs : undefined
  })
}
