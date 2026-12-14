import { IPC } from '../../shared/ipc/contract'
import type { AcpAgentsUserConfig } from '../../shared/acp/config'
import { readAgentScanCache, scanAgentCatalog } from './agent-scanner'
import { readAcpAgentsConfig, saveAcpAgentsConfig } from './acp-config-store'
import { loadAgentCatalog } from './catalog-loader'
import { registerMessagePackHandler } from '../ipc/messagepack-handler'
import { acpSessionManager } from './acp-session-manager'
import type { AcpCreateSessionInput, AcpPermissionDecision } from '../../shared/acp/contracts'
import { getAcpMcpServerChoices } from '../ipc/mcp-handlers'

export function registerAcpCatalogHandlers(): void {
  registerMessagePackHandler<void>(IPC.ACP_CATALOG_LIST, async () => ({
    catalog: loadAgentCatalog(),
    scan: await readAgentScanCache(),
    mcpServers: await getAcpMcpServerChoices(),
    config: await readAcpAgentsConfig()
  }))
  registerMessagePackHandler<void>(IPC.ACP_CATALOG_RESCAN, async () => {
    return { accepted: true, scan: await scanAgentCatalog() }
  })
  registerMessagePackHandler<void>(IPC.ACP_CONFIG_GET, async () => {
    return await readAcpAgentsConfig()
  })
  registerMessagePackHandler<Partial<AcpAgentsUserConfig>>(IPC.ACP_CONFIG_UPDATE, async (patch) => {
    return await saveAcpAgentsConfig(patch ?? {})
  })
  registerMessagePackHandler<AcpCreateSessionInput>(IPC.ACP_SESSION_CREATE, (input, event) =>
    acpSessionManager.create(input, event)
  )
  registerMessagePackHandler<{ sessionId: string; prompt: string }>(
    IPC.ACP_SESSION_PROMPT,
    (args, event) => {
      acpSessionManager.assertOwner(args.sessionId, event)
      return acpSessionManager.prompt(args.sessionId, args.prompt)
    }
  )
  registerMessagePackHandler<{ sessionId: string }>(IPC.ACP_SESSION_CANCEL, (args, event) => {
    acpSessionManager.assertOwner(args.sessionId, event)
    return acpSessionManager.cancel(args.sessionId)
  })
  registerMessagePackHandler<{ sessionId: string }>(IPC.ACP_SESSION_CLOSE, (args, event) => {
    acpSessionManager.assertOwner(args.sessionId, event)
    return acpSessionManager.close(args.sessionId)
  })
  registerMessagePackHandler<{
    sessionId: string
    requestId: string
    decision: AcpPermissionDecision
  }>(IPC.ACP_PERMISSION_RESPOND, (args, event) => {
    acpSessionManager.assertOwner(args.sessionId, event)
    return acpSessionManager.respond(args.sessionId, args.requestId, args.decision)
  })
}
