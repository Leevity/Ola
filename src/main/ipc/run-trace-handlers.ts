import { getGlobalRunTraceStore } from '../../runtime/core/run-trace'
import { registerMessagePackHandler } from './messagepack-handler'

/**
 * A18 — Read-only Main-process IPC surface for Run Trace diagnostics.
 */
export function registerRunTraceHandlers(): void {
  const store = getGlobalRunTraceStore()

  registerMessagePackHandler<{ limit?: number } | undefined>('run-trace:list', (args) => {
    return { runs: store.listRuns(args?.limit ?? 50) }
  })

  registerMessagePackHandler<{ runId: string }>('run-trace:get', (args) => {
    return { run: args?.runId ? (store.getRun(args.runId) ?? null) : null }
  })

  registerMessagePackHandler<{ requestId: string }>('run-trace:find-by-request', (args) => {
    return { runs: args?.requestId ? store.findByRequestId(args.requestId) : [] }
  })

  registerMessagePackHandler<{ runId?: string } | undefined>('run-trace:export', (args) => {
    return { json: store.exportRedactedJson(args?.runId) }
  })

  registerMessagePackHandler<void>('run-trace:clear', () => {
    store.clear()
    return { ok: true }
  })
}
