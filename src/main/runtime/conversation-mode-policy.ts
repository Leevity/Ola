import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { RuntimeError, type RunSpec } from '../../shared/runtime/contracts'
import { createLocalReadFileTool } from '../../runtime/tools/local-read-file'
import { createLocalListDirectoryTool } from '../../runtime/tools/local-list-directory'
import { createLocalGitStatusTool } from '../../runtime/tools/local-git-status'
import {
  createLocalFindFilesTool,
  createLocalGlobFilesTool
} from '../../runtime/tools/local-find-files'
import {
  createLegacyEditTool,
  createLegacyGlobTool,
  createLegacyGrepTool,
  createLegacyListDirectoryTool,
  createLegacyReadTool,
  createLegacyWriteTool
} from '../../runtime/tools/workspace-tools'
import { selectExplicitTools } from '../../runtime/tools/explicit-tools'
import { ToolExecutor, type ToolDefinition } from '../../runtime/tools/tool-executor'
import type { AgentInfo } from '../user-content/agent-catalog'
import { createAskUserRuntimeTool } from './ask-user-runtime-tool'
import { createDesktopEngineReadOnlyTools } from './desktop-engine-tools'
import { createMemoryRuntimeTools } from './memory-runtime-tools'
import { createPlanRuntimeTools } from './plan-runtime-tools'
import { createSubAgentRuntimeTool } from './sub-agent-runtime-tool'
import {
  createLegacyWebFetchRuntimeTool,
  createLegacyWebSearchRuntimeTool,
  createWebFetchRuntimeTool,
  createWebSearchRuntimeTool
} from './web-runtime-tools'
import { createWidgetRuntimeTool } from './widget-runtime-tool'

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
  return run.conversationMode === 'chat'
}

export function isPlanConversation(run: RunSpec): boolean {
  return run.conversationMode === 'plan'
}

function createReadOnlyInvestigationTools(root?: string) {
  return [
    createAskUserRuntimeTool(),
    ...createDesktopEngineReadOnlyTools(),
    createWebSearchRuntimeTool(),
    createWebFetchRuntimeTool(),
    createLegacyWebSearchRuntimeTool(),
    createLegacyWebFetchRuntimeTool(),
    createWidgetRuntimeTool(),
    ...createMemoryRuntimeTools().filter((tool) => tool.effect === 'read'),
    ...(root
      ? [
          createLocalReadFileTool(root),
          createLocalListDirectoryTool(root),
          createLocalFindFilesTool(root),
          createLocalGlobFilesTool(root),
          createLocalGitStatusTool(root),
          createLegacyReadTool(root),
          createLegacyListDirectoryTool(root),
          createLegacyGlobTool(root),
          createLegacyGrepTool(root)
        ]
      : [])
  ]
}

async function assertPlanMarkdownTarget(root: string, rawPath: string): Promise<void> {
  const realRoot = await realpath(root).catch(() => {
    throw new RuntimeError('PLAN_FILE_FORBIDDEN')
  })
  const resolvedRoot = resolve(root)
  const planDir = resolve(realRoot, '.plan')
  const rawCandidate = isAbsolute(rawPath) ? resolve(rawPath) : resolve(realRoot, rawPath)
  const candidate =
    rawCandidate === resolvedRoot || rawCandidate.startsWith(`${resolvedRoot}${sep}`)
      ? resolve(realRoot, relative(resolvedRoot, rawCandidate))
      : rawCandidate
  const rel = relative(planDir, candidate)
  if (
    !rel ||
    rel === '..' ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel) ||
    rel.includes(sep) ||
    rel.includes('/') ||
    rel.includes('\\') ||
    !rel.toLowerCase().endsWith('.md')
  ) {
    throw new RuntimeError('PLAN_FILE_FORBIDDEN')
  }
  const planDirStat = await lstat(planDir).catch(() => undefined)
  if (planDirStat) {
    if (planDirStat.isSymbolicLink() || !planDirStat.isDirectory()) {
      throw new RuntimeError('PLAN_FILE_FORBIDDEN')
    }
    const realPlanDir = await realpath(planDir).catch(() => {
      throw new RuntimeError('PLAN_FILE_FORBIDDEN')
    })
    const dirRel = relative(realRoot, realPlanDir)
    if (dirRel === '..' || dirRel.startsWith(`..${sep}`) || isAbsolute(dirRel)) {
      throw new RuntimeError('PLAN_FILE_FORBIDDEN')
    }
    const targetStat = await lstat(candidate).catch(() => undefined)
    if (targetStat) {
      if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
        throw new RuntimeError('PLAN_FILE_FORBIDDEN')
      }
      const realTarget = await realpath(candidate).catch(() => {
        throw new RuntimeError('PLAN_FILE_FORBIDDEN')
      })
      const targetRel = relative(realPlanDir, realTarget)
      if (
        !targetRel ||
        targetRel === '..' ||
        targetRel.startsWith(`..${sep}`) ||
        isAbsolute(targetRel) ||
        targetRel.includes(sep) ||
        targetRel.includes('/') ||
        targetRel.includes('\\')
      ) {
        throw new RuntimeError('PLAN_FILE_FORBIDDEN')
      }
    }
  }
}

function wrapPlanScopedFileTool(tool: ToolDefinition, root: string): ToolDefinition {
  const extractPath = (input: unknown): string => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new RuntimeError('PLAN_FILE_FORBIDDEN')
    }
    const record = input as Record<string, unknown>
    const path = typeof record.path === 'string' ? record.path : record.file_path
    if (typeof path !== 'string' || !path.trim()) {
      throw new RuntimeError('PLAN_FILE_FORBIDDEN')
    }
    return path.trim()
  }
  return {
    ...tool,
    resources: async (input, context) => {
      await assertPlanMarkdownTarget(root, extractPath(input))
      return await tool.resources(input, context)
    },
    execute: async (input, context) => {
      await assertPlanMarkdownTarget(root, extractPath(input))
      return await tool.execute(input, context)
    }
  }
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
 * Plan mode executor: read-only investigation + EnterPlanMode/ExitPlanMode + plan-scoped
 * Write/Edit (strictly confined to `<realRoot>/.plan/*.md`) + read-only Task/Agent delegation.
 */
export function createPlanConversationExecutor(
  run: RunSpec,
  options: {
    root?: string
    subAgents?: AgentInfo[]
    authorize?: ConstructorParameters<typeof ToolExecutor>[1]
  } = {}
): ToolExecutor {
  if (!isPlanConversation(run)) throw new RuntimeError('INVALID_REQUEST')
  const planFileTools = options.root
    ? [
        wrapPlanScopedFileTool(createLegacyWriteTool(options.root), options.root),
        wrapPlanScopedFileTool(createLegacyEditTool(options.root), options.root)
      ]
    : []
  const definitions = selectExplicitTools(
    [
      ...createReadOnlyInvestigationTools(options.root),
      ...createPlanRuntimeTools(),
      ...planFileTools,
      createSubAgentRuntimeTool('Task', options.subAgents),
      createSubAgentRuntimeTool('Agent', options.subAgents)
    ],
    run.toolNames
  )
  const allowed = new Set(definitions)
  const planWriteNames = new Set([
    'EnterPlanMode',
    'ExitPlanMode',
    'Write',
    'Edit',
    'Task',
    'Agent'
  ])
  return new ToolExecutor(definitions, async (tool, input, context, call) => {
    if (
      !allowed.has(tool) ||
      run.conversationMode !== 'plan' ||
      context.run.conversationMode !== 'plan' ||
      context.run.runId !== run.runId ||
      !run.toolNames?.includes(tool.name)
    ) {
      return false
    }
    const isAskUser = tool.name === 'AskUserQuestion' && !run.unattended
    if (tool.effect !== 'read' && !isAskUser && !planWriteNames.has(tool.name)) return false
    return options.authorize ? await options.authorize(tool, input, context, call) : false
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
