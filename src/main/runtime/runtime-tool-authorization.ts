import { capabilityForTool, evaluateToolCapability } from '../../shared/capabilities'
import {
  DESKTOP_AUTOMATION_MUTATING_TOOLS,
  type DesktopActStep
} from '../../shared/desktop-automation'
import {
  hasShellExpansion,
  splitCommandSegments,
  type PermissionPolicy,
  type PermissionPolicySnapshot
} from '../../shared/permission-policy'
import type { RunSpec } from '../../shared/runtime/contracts'
import { getDesktopEngineService } from '../desktop-engine/engine'
import type { GateCommand } from '../desktop-engine/safety-gate'

const SAFE_READ_ONLY_GIT_DIAGNOSTIC_RE =
  /^git\s+(status|diff|log|branch|show|rev-parse)(\s+[A-Za-z0-9_.\-/\\:@^~=*+,]+)*$/i

function isSafeDiagnosticCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed || hasShellExpansion(trimmed)) return false
  const segments = splitCommandSegments(trimmed)
  if (segments.length === 0) return false
  return segments.every((segment) => SAFE_READ_ONLY_GIT_DIAGNOSTIC_RE.test(segment.trim()))
}

export interface RuntimeToolAuthorizationInput {
  run: RunSpec
  tool: { name: string; effect: 'read' | 'write' }
  input: unknown
  permissionPolicy?: PermissionPolicySnapshot
}

function desktopStepToGateCommand(step: DesktopActStep): GateCommand | null {
  switch (step.kind) {
    case 'press_element':
      return {
        verb: 'el_press',
        raw: `press #${step.elementId}`,
        element: getDesktopEngineService().getBridgeForTesting().findElementById(step.elementId)
      }
    case 'type_element':
      return {
        verb: 'el_type',
        raw: `type #${step.elementId} ${JSON.stringify(step.text)}`,
        text: step.text,
        element: getDesktopEngineService().getBridgeForTesting().findElementById(step.elementId)
      }
    case 'focus_element':
      return {
        verb: 'el_focus',
        raw: `focus #${step.elementId}`,
        element: getDesktopEngineService().getBridgeForTesting().findElementById(step.elementId)
      }
    case 'click':
      return { verb: 'click', raw: `click ${step.x} ${step.y}` }
    case 'double_click':
      return { verb: 'double', raw: `double ${step.x} ${step.y}` }
    case 'drag':
      return { verb: 'drag', raw: `drag ${step.fromX} ${step.fromY} ${step.toX} ${step.toY}` }
    case 'scroll':
      return { verb: 'scroll', raw: `scroll ${step.x} ${step.y} ${step.deltaY}` }
    case 'press_key':
      return { verb: 'press', raw: `press ${step.keys.join('+')}`, keys: step.keys }
    case 'type_text':
      return { verb: 'type', raw: `type ${JSON.stringify(step.text)}`, text: step.text }
    case 'wait':
      return { verb: 'wait', raw: `wait ${step.ms}` }
    default:
      return null
  }
}

export interface DesktopMutationPolicyResult {
  decision: 'deny' | 'allow' | 'confirm'
  reason: string
  penetratesAutoApprove: boolean
  summary: string
}

function summarizeDesktopMutation(
  toolName: string,
  safeInput: Record<string, unknown> | undefined
): string {
  if (toolName === 'desktop_open') {
    const target = typeof safeInput?.target === 'string' ? safeInput.target.trim() : 'target'
    return `open ${target}`
  }
  const steps = Array.isArray(safeInput?.steps) ? (safeInput.steps as DesktopActStep[]) : []
  if (steps.length === 0) return 'desktop_act'
  const parts = steps.slice(0, 3).map((step) => {
    switch (step.kind) {
      case 'type_element':
        return `type #${step.elementId} (${step.text.length} chars)`
      case 'type_text':
        return `type_text (${step.text.length} chars)`
      case 'press_key':
        return `press ${step.keys.join('+')}`
      case 'press_element':
        return `press #${step.elementId}`
      case 'focus_element':
        return `focus #${step.elementId}`
      default:
        return step.kind
    }
  })
  return steps.length > 3 ? `${parts.join(', ')} (+${steps.length - 3})` : parts.join(', ')
}

/**
 * Evaluate whether a mutating desktop automation tool (`desktop_act` / `desktop_open`)
 * is hard-denied by the 5-ConversationMode matrix, unattended Fail-Closed policy,
 * execution mode (`guide`), or TsSafetyGate Level 1 Hard Deny.
 */
export function inspectDesktopMutationPolicy(
  run: RunSpec,
  toolName: string,
  safeInput: Record<string, unknown> | undefined
): DesktopMutationPolicyResult {
  const summary = summarizeDesktopMutation(toolName, safeInput)

  // 5-ConversationMode matrix (Section 5.2):
  // - chat / plan: hard-deny desktop_act & desktop_open
  // - acp main coordinator (non-subagent): hard-deny desktop_act & desktop_open
  // - execute / code / acp subagent: allowed subject to execution mode & TsSafetyGate
  if (run.conversationMode === 'chat' || run.conversationMode === 'plan') {
    return {
      decision: 'deny',
      reason: `Read-only mode (${run.conversationMode}) blocks ${toolName}.`,
      penetratesAutoApprove: false,
      summary
    }
  }
  const isSubAgent = run.taskId.startsWith('subagent:')
  if (run.conversationMode === 'acp' && !isSubAgent) {
    return {
      decision: 'deny',
      reason: `ACP coordinator mode delegates ${toolName} to subagents only.`,
      penetratesAutoApprove: false,
      summary
    }
  }

  const engine = getDesktopEngineService()
  const config = engine.getConfig()

  if (config.executionMode === 'guide') {
    return {
      decision: 'deny',
      reason: 'Guide mode hard-denies all desktop input injection.',
      penetratesAutoApprove: false,
      summary
    }
  }

  // Unattended (IM / Cron): Fail-Closed on Drive mode and desktop_open
  if (run.unattended) {
    if (config.executionMode === 'drive') {
      return {
        decision: 'deny',
        reason: 'Drive mode is forbidden in unattended (IM/Cron) runs (Fail-Closed).',
        penetratesAutoApprove: false,
        summary
      }
    }
    if (toolName === 'desktop_open') {
      return {
        decision: 'deny',
        reason: 'desktop_open is forbidden in unattended (IM/Cron) runs (Fail-Closed).',
        penetratesAutoApprove: false,
        summary
      }
    }
  }

  if (toolName === 'desktop_open') {
    const target = typeof safeInput?.target === 'string' ? safeInput.target.trim() : ''
    if (
      config.captureMode === 'app' &&
      config.privateTargetApp &&
      target.toLowerCase() !== config.privateTargetApp.toLowerCase()
    ) {
      return {
        decision: 'deny',
        reason: `Private Mode only permits opening "${config.privateTargetApp}".`,
        penetratesAutoApprove: false,
        summary
      }
    }
    return {
      decision: 'confirm',
      reason: `Open application or target: ${target || 'unknown'}`,
      penetratesAutoApprove: false,
      summary
    }
  }

  // Evaluate desktop_act steps against TsSafetyGate Level 1-4
  const rawSteps = Array.isArray(safeInput?.steps) ? (safeInput.steps as DesktopActStep[]) : []
  if (rawSteps.length === 0) {
    return {
      decision: 'confirm',
      reason: 'Desktop action requires confirmation.',
      penetratesAutoApprove: false,
      summary
    }
  }

  const gate = engine.getGate()
  const context = typeof safeInput?.context === 'string' ? safeInput.context : ''
  let allFastOrSafe = true
  let confirmReason = ''
  let penetratesAutoApprove = false

  for (const step of rawSteps) {
    if (
      config.executionMode === 'background' &&
      (step.kind === 'click' || step.kind === 'double_click' || step.kind === 'drag')
    ) {
      return {
        decision: 'deny',
        reason: 'Background mode restricts raw pixel pointer input; use element #N or Drive mode.',
        penetratesAutoApprove: false,
        summary
      }
    }
    const cmd = desktopStepToGateCommand(step)
    if (!cmd) {
      allFastOrSafe = false
      continue
    }
    const verdict = gate.evaluateLocal(cmd, { context, autoApprove: false })
    if (verdict.action === 'deny') {
      return {
        decision: 'deny',
        reason: verdict.reason || 'Blocked by desktop safety gate (Hard Deny).',
        penetratesAutoApprove: true,
        summary
      }
    }
    if (verdict.action !== 'allow') {
      allFastOrSafe = false
      if (!confirmReason && verdict.reason) confirmReason = verdict.reason
      if (verdict.penetratesAutoApprove) penetratesAutoApprove = true
    }
  }

  if (run.unattended) {
    return allFastOrSafe
      ? { decision: 'allow', reason: 'allowed', penetratesAutoApprove: false, summary }
      : {
          decision: 'deny',
          reason: `Unattended Fail-Closed: ${confirmReason || 'action requires confirmation'}`,
          penetratesAutoApprove: true,
          summary
        }
  }

  return allFastOrSafe
    ? { decision: 'allow', reason: 'allowed', penetratesAutoApprove: false, summary }
    : {
        decision: 'confirm',
        reason: confirmReason || 'Desktop action requires confirmation.',
        penetratesAutoApprove,
        summary
      }
}

function evaluateDesktopMutationPolicy(
  run: RunSpec,
  toolName: string,
  safeInput: Record<string, unknown> | undefined
): 'deny' | 'allow' | 'confirm' {
  return inspectDesktopMutationPolicy(run, toolName, safeInput).decision
}

/** Snapshot rules omit UI-only ids and `enabled`; every serialized rule is enabled by definition. */
function policyFromSnapshot(
  snapshot: PermissionPolicySnapshot | undefined
): PermissionPolicy | undefined {
  if (!snapshot) return undefined
  return {
    enabled: snapshot.enabled,
    whitelistedTools: snapshot.whitelistedTools,
    bashAllowRules: snapshot.bashAllowRules.map((rule, index) => ({
      ...rule,
      id: `allow-${index}`,
      enabled: true
    })),
    bashDenyRules: snapshot.bashDenyRules.map((rule, index) => ({
      ...rule,
      id: `deny-${index}`,
      enabled: true
    }))
  }
}

/**
 * Interactive (foreground) write/execute tools are gated by an explicit tool
 * snapshot rather than the Cron whitelist, but they must still clear the shared
 * Capability policy — command syntax, workspace-path containment and resource
 * binding. A `deny` decision here always wins; `allow`/`ask` keep the existing
 * snapshot-based behavior so no previously-allowed call regresses.
 */
function capabilityDenies(
  tool: { name: string; effect: 'read' | 'write' },
  safeInput: Record<string, unknown> | undefined,
  run: RunSpec,
  permissionPolicy: PermissionPolicySnapshot | undefined
): boolean {
  return (
    evaluateToolCapability(
      {
        kind: capabilityForTool(tool.name, tool.effect),
        toolName: tool.name,
        input: safeInput,
        effect: tool.effect,
        workspaceRoot: run.workingDirectory
      },
      policyFromSnapshot(permissionPolicy)
    ).decision === 'deny'
  )
}

/**
 * Foreground write/execute authorization: the tool must be in the run's explicit
 * snapshot AND must not be denied by the shared Capability policy.
 */
function interactiveMutationAuthorized(
  tool: { name: string; effect: 'read' | 'write' },
  safeInput: Record<string, unknown> | undefined,
  run: RunSpec,
  permissionPolicy: PermissionPolicySnapshot | undefined
): boolean {
  if (run.unattended) return false
  if (run.toolNames?.includes(tool.name) !== true) return false
  return !capabilityDenies(tool, safeInput, run, permissionPolicy)
}

export function isDeniedDesktopRuntimeTool({
  run,
  tool,
  input,
  permissionPolicy
}: RuntimeToolAuthorizationInput): boolean {
  const safeInput =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined
  if (DESKTOP_AUTOMATION_MUTATING_TOOLS.has(tool.name)) {
    return evaluateDesktopMutationPolicy(run, tool.name, safeInput) === 'deny'
  }
  if (tool.effect === 'read' || run.unattended || run.toolNames?.includes(tool.name) !== true) {
    return false
  }
  return capabilityDenies(tool, safeInput, run, permissionPolicy)
}

/**
 * Background Cron work receives only persisted, explicit permission grants.
 * Other unattended runs do not inherit Cron authority merely by setting a
 * tool name, and interactive runs continue through the interaction protocol.
 */
export function isAuthorizedDesktopRuntimeTool({
  run,
  tool,
  input,
  permissionPolicy
}: RuntimeToolAuthorizationInput): boolean {
  // Read-only boundary: reads never mutate state, so they stay allowed for every
  // run type. This is the single audited place where a read bypasses the
  // Capability policy; any new read-effect tool inherits this bounded allowance
  // and must not widen it toward mutating effects.
  if (tool.effect === 'read') return true
  const safeInput =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined
  if (DESKTOP_AUTOMATION_MUTATING_TOOLS.has(tool.name)) {
    if (run.toolNames?.includes(tool.name) !== true) return false
    const decision = evaluateDesktopMutationPolicy(run, tool.name, safeInput)
    return decision === 'allow'
  }
  if (tool.name === 'Task' || tool.name === 'Agent') {
    return interactiveMutationAuthorized(tool, safeInput, run, permissionPolicy)
  }
  if (tool.name === 'AskUserQuestion' || tool.name === 'visualize_show_widget') {
    return !run.unattended && run.toolNames?.includes(tool.name) === true
  }
  if (tool.name === 'EnterPlanMode' || tool.name === 'ExitPlanMode') {
    return !run.unattended && run.toolNames?.includes(tool.name) === true
  }
  if (
    [
      'TeamCreate',
      'SendMessage',
      'TeamStatus',
      'TeamDelete',
      'TeamTaskCreate',
      'TeamTaskUpdate'
    ].includes(tool.name)
  ) {
    const backgroundTeamMember = run.taskId.startsWith('subagent:') && run.teamContext
    if (tool.name === 'TeamCreate' || tool.name === 'TeamDelete') return !run.unattended
    return (backgroundTeamMember || !run.unattended) && run.toolNames?.includes(tool.name) === true
  }
  if (tool.name === 'ImageGenerate') {
    return interactiveMutationAuthorized(tool, safeInput, run, permissionPolicy)
  }
  if (['Write', 'Edit'].includes(tool.name) && run.translationContext) {
    return interactiveMutationAuthorized(tool, safeInput, run, permissionPolicy)
  }
  if (tool.name === 'WriteOptimizedPrompts') {
    return interactiveMutationAuthorized(tool, safeInput, run, permissionPolicy)
  }
  if (
    tool.name === 'PluginSendMessage' ||
    tool.name === 'PluginReplyMessage' ||
    tool.name === 'FeishuSendImage' ||
    tool.name === 'FeishuSendFile' ||
    tool.name === 'FeishuSendAudio' ||
    tool.name === 'FeishuSendVideo' ||
    tool.name === 'FeishuAtMember' ||
    tool.name === 'FeishuSendUrgent' ||
    tool.name === 'WeixinSendImage' ||
    tool.name === 'WeixinSendFile' ||
    tool.name === 'FeishuBitableCreateRecords' ||
    tool.name === 'FeishuBitableUpdateRecords' ||
    tool.name === 'FeishuBitableDeleteRecords'
  ) {
    if (!run.unattended || !run.channelContext || !Array.isArray(run.toolNames)) return false
    const value =
      input && typeof input === 'object' && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : undefined
    const pluginId = typeof value?.plugin_id === 'string' ? value.plugin_id.trim() : ''
    const chatId = typeof value?.chat_id === 'string' ? value.chat_id.trim() : ''
    const messageId = typeof value?.message_id === 'string' ? value.message_id.trim() : ''
    return (
      run.toolNames.includes(tool.name) &&
      pluginId === run.channelContext.pluginId &&
      (tool.name.startsWith('FeishuBitable')
        ? pluginId === run.channelContext.pluginId
        : chatId === run.channelContext.chatId &&
          (tool.name !== 'PluginReplyMessage' && tool.name !== 'FeishuSendUrgent'
            ? true
            : messageId === run.channelContext.messageId))
    )
  }
  if (tool.name === 'create_goal' || tool.name === 'update_goal') {
    return !run.unattended && run.toolNames?.includes(tool.name) === true
  }
  if (!run.unattended && run.toolNames?.includes(tool.name) === true) {
    const decision = evaluateToolCapability(
      {
        kind: capabilityForTool(tool.name, tool.effect),
        toolName: tool.name,
        input: safeInput,
        effect: tool.effect,
        workspaceRoot: run.workingDirectory
      },
      policyFromSnapshot(permissionPolicy)
    ).decision
    if (decision === 'deny') return false
    if (decision === 'allow') return true
    if (run.workingDirectory && ['Write', 'Edit', 'NotebookEdit'].includes(tool.name)) {
      return true
    }
    if (
      run.workingDirectory &&
      (tool.name === 'Bash' || tool.name === 'PowerShell' || tool.name === 'Shell')
    ) {
      const command = typeof safeInput?.command === 'string' ? safeInput.command : ''
      if (isSafeDiagnosticCommand(command)) return true
    }
  }
  const isCron = run.unattended && run.taskId.startsWith('cron:')
  const isBackgroundSubAgent = run.unattended && run.taskId.startsWith('subagent:')
  if (!isCron && !isBackgroundSubAgent) return false
  if (tool.name === 'Notify') return true
  return (
    evaluateToolCapability(
      {
        kind: capabilityForTool(tool.name, tool.effect),
        toolName: tool.name,
        input: safeInput,
        effect: tool.effect
      },
      policyFromSnapshot(permissionPolicy)
    ).decision === 'allow'
  )
}
