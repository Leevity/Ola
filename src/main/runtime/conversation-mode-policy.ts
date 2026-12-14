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
import { createSubAgentRuntimeTool } from './sub-agent-runtime-tool'

export interface AcpDelegationRecord {
  role: 'implement' | 'verify'
  status: 'completed' | 'failed' | 'cancelled' | 'running' | 'queued'
  report?: string
}

export interface AcpDelegationEvidenceResult {
  ok: boolean
  status: 'completed' | 'partial' | 'failed'
  reason?:
    | 'MISSING_IMPLEMENTATION_EVIDENCE'
    | 'MISSING_VERIFICATION_EVIDENCE'
    | 'DELEGATION_FAILED'
    | 'DELEGATION_CANCELLED'
}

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

/**
 * Verifies that an ACP coordinator run has completed both implementation and post-implementation
 * verification delegations before reporting overall success.
 */
export function evaluateAcpDelegationEvidence(
  records: readonly AcpDelegationRecord[]
): AcpDelegationEvidenceResult {
  const lastRecord = records.at(-1)
  if (lastRecord?.status === 'cancelled') {
    return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
  }
  if (lastRecord?.status === 'failed') {
    return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
  }

  let lastCompletedImplementIndex = -1
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i].role === 'implement' && records[i].status === 'completed') {
      lastCompletedImplementIndex = i
      break
    }
  }
  if (lastCompletedImplementIndex === -1) {
    if (records.some((record) => record.role === 'implement' && record.status === 'cancelled')) {
      return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
    }
    if (records.some((record) => record.role === 'implement' && record.status === 'failed')) {
      return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
    }
    return { ok: false, status: 'partial', reason: 'MISSING_IMPLEMENTATION_EVIDENCE' }
  }

  for (let i = records.length - 1; i > lastCompletedImplementIndex; i -= 1) {
    const record = records[i]
    if (record.role === 'verify' && record.status === 'completed') {
      return { ok: true, status: 'completed' }
    }
  }

  const trailingVerify = records
    .slice(lastCompletedImplementIndex + 1)
    .filter((record) => record.role === 'verify')
  if (trailingVerify.some((record) => record.status === 'cancelled')) {
    return { ok: false, status: 'failed', reason: 'DELEGATION_CANCELLED' }
  }
  if (trailingVerify.some((record) => record.status === 'failed')) {
    return { ok: false, status: 'failed', reason: 'DELEGATION_FAILED' }
  }
  return { ok: false, status: 'partial', reason: 'MISSING_VERIFICATION_EVIDENCE' }
}
