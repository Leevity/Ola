import { RuntimeError, type RunSpec } from '../../shared/runtime/contracts'
import { createLocalReadFileTool } from '../../runtime/tools/local-read-file'
import { createLocalListDirectoryTool } from '../../runtime/tools/local-list-directory'
import {
  createLocalFindFilesTool,
  createLocalGlobFilesTool
} from '../../runtime/tools/local-find-files'
import {
  createLegacyGlobTool,
  createLegacyListDirectoryTool,
  createLegacyReadTool
} from '../../runtime/tools/workspace-tools'
import { selectExplicitTools } from '../../runtime/tools/explicit-tools'
import { ToolExecutor } from '../../runtime/tools/tool-executor'
import type { AgentInfo } from '../user-content/agent-catalog'
import { createAskUserRuntimeTool } from './ask-user-runtime-tool'
import { createDesktopEngineReadOnlyTools } from './desktop-engine-tools'
import { createSubAgentRuntimeTool } from './sub-agent-runtime-tool'

export {
  evaluateAcpDelegationEvidence,
  extractAcpDelegationRecord,
  inferAcpDelegationRole,
  type AcpDelegationEvidenceResult,
  type AcpDelegationRecord
} from '../../shared/runtime/acp-delegation'

export function isAcpDelegationConversation(run: RunSpec): boolean {
  return run.conversationMode === 'acp'
}

export function hasAcpDelegationCapability(run: RunSpec): boolean {
  if (run.unattended) return false
  const names = run.toolNames ?? []
  return names.includes('Task') || names.includes('Agent')
}

/** ACP requires an interactive run with explicit Main-owned delegation capability. */
export function assertConversationModeAvailable(run: RunSpec): void {
  if (isAcpDelegationConversation(run) && !hasAcpDelegationCapability(run)) {
    throw new RuntimeError('ACP_DELEGATION_UNAVAILABLE')
  }
}

export function isReadOnlyConversation(run: RunSpec): boolean {
  return run.conversationMode === 'chat' || run.conversationMode === 'plan'
}

function createReadOnlyInvestigationTools(root?: string) {
  return [
    createAskUserRuntimeTool(),
    ...createDesktopEngineReadOnlyTools(),
    ...(root
      ? [
          createLocalReadFileTool(root),
          createLocalListDirectoryTool(root),
          createLocalFindFilesTool(root),
          createLocalGlobFilesTool(root),
          createLegacyReadTool(root),
          createLegacyListDirectoryTool(root),
          createLegacyGlobTool(root)
        ]
      : [])
  ]
}

/** Only construct known Main-owned primitives; names and effect labels are not a trust boundary. */
export function createReadOnlyConversationExecutor(
  run: RunSpec,
  root?: string,
  authorize?: ConstructorParameters<typeof ToolExecutor>[1]
): ToolExecutor {
  if (!isReadOnlyConversation(run)) throw new RuntimeError('INVALID_REQUEST')
  const mode = run.conversationMode
  const definitions = selectExplicitTools(createReadOnlyInvestigationTools(root), run.toolNames)
  const allowed = new Set(definitions)
  return new ToolExecutor(definitions, async (tool, input, context, call) => {
    if (
      !allowed.has(tool) ||
      run.conversationMode !== mode ||
      context.run.conversationMode !== mode ||
      context.run.runId !== run.runId ||
      !run.toolNames?.includes(tool.name)
    )
      return false
    if (tool.effect !== 'read' && (tool.name !== 'AskUserQuestion' || run.unattended)) return false
    return authorize ? await authorize(tool, input, context, call) : false
  })
}

/**
 * ACP coordinator may only investigate (read-only), ask the user, and delegate to child
 * sub-agents via Main-owned Task/Agent tools. Direct writes, shells, MCP, and plugins are
 * excluded at both registration and dispatch.
 */
export function createAcpCoordinatorExecutor(
  run: RunSpec,
  options: {
    root?: string
    subAgents?: AgentInfo[]
    authorize?: ConstructorParameters<typeof ToolExecutor>[1]
  } = {}
): ToolExecutor {
  if (!isAcpDelegationConversation(run)) throw new RuntimeError('INVALID_REQUEST')
  if (!hasAcpDelegationCapability(run)) throw new RuntimeError('ACP_DELEGATION_UNAVAILABLE')
  const definitions = selectExplicitTools(
    [
      ...createReadOnlyInvestigationTools(options.root),
      createSubAgentRuntimeTool('Task', options.subAgents),
      createSubAgentRuntimeTool('Agent', options.subAgents)
    ],
    run.toolNames
  )
  if (!definitions.some((tool) => tool.name === 'Task' || tool.name === 'Agent')) {
    throw new RuntimeError('ACP_DELEGATION_UNAVAILABLE')
  }
  const allowed = new Set(definitions)
  return new ToolExecutor(definitions, async (tool, input, context, call) => {
    if (
      !allowed.has(tool) ||
      run.conversationMode !== 'acp' ||
      context.run.conversationMode !== 'acp' ||
      context.run.runId !== run.runId ||
      run.unattended ||
      context.run.unattended ||
      !run.toolNames?.includes(tool.name)
    ) {
      return false
    }
    const isDelegation = tool.name === 'Task' || tool.name === 'Agent'
    const isAskUser = tool.name === 'AskUserQuestion'
    if (!isDelegation && !isAskUser && tool.effect !== 'read') return false
    return options.authorize ? await options.authorize(tool, input, context, call) : false
  })
}
