/**
 * Pure turn-control policies and stateless decision helpers.
 *
 * Strictly shared and runtime-isolated: zero Electron, Main, Preload, Renderer, or DOM imports.
 * Shared by desktop renderer adapters, headless Main/Remote turn orchestration,
 * and runtime unit tests.
 */

export const RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES = 160
export const CONTINUE_TOOL_TAIL_WINDOW_MESSAGES = 120
export const DEFAULT_AGENT_MAX_ITERATIONS = 0

export const QUEUED_MESSAGE_SYSTEM_REMIND = `<system-reminder>
A new user message was queued while you were still processing the previous request.
This message was inserted after that run finished.
Treat the following user query as the latest instruction and respond to it directly.
</system-reminder>`

export const PERSISTED_TASK_TOOL_NAMES = new Set([
  'TaskCreate',
  'TaskGet',
  'TaskUpdate',
  'TaskDelete',
  'TaskList'
])

export const NATIVE_GOAL_TOOL_NAMES = new Set(['get_goal', 'create_goal', 'update_goal'])

export const LONG_RUNNING_COMPLETION_RE =
  /(全部(?:任务|工作|事项).{0,12}(?:完成|已完成)|任务(?:已|已经)?全部完成|all tasks? (?:are )?(?:complete|completed)|work is complete|completed successfully|finished successfully|no further action(?:s)? needed)/i

export interface TurnContentBlockLike {
  type: string
  text?: string
  id?: string
  toolUseId?: string
}

export interface TurnMessageLike {
  id: string
  role: string
  content: string | readonly TurnContentBlockLike[]
}

export type TurnToolResultContentLike =
  | string
  | readonly { type: string; text?: string }[]
  | undefined

export interface LongRunningAutoContinueInput {
  loopEndReason: 'completed' | 'max_iterations' | 'aborted' | 'error' | null
  hasPendingSessionMessages: boolean
  isPendingSessionDispatchPaused: boolean
  activeRunStatus: string | undefined
  assistantMessage?: TurnMessageLike
  taskSnapshotChanged: boolean
  hasUnfinishedTasks: boolean
  hasPendingToolExecution: boolean
  hasLiveToolOrBackgroundWork: boolean
  runUsedTools: boolean
  verificationPassIndex: number
}

export interface TurnGoalSummaryInput {
  status: string
  objective: string
  timeUsedSeconds: number
  tokensUsed: number
  tokenBudget?: number | null
}

export function requestLikelyRequiresExecute(input: string): boolean {
  const normalized = input.trim().toLowerCase()
  if (!normalized) return false
  if (
    /\b(how (?:do|can|to)|explain|what is|show me how)\b|(?:怎么|如何|是什么|解释一下)/i.test(
      normalized
    )
  ) {
    return false
  }
  return /\b(create|write|edit|modify|delete|remove|rename|move|copy|run|execute|install|uninstall|build|test|commit|push|pull|merge|deploy|publish|send|post|order|upload|download)\b|(?:帮我|请|直接).*(?:创建|新建|写入|修改|编辑|删除|移除|重命名|移动|复制|运行|执行|安装|卸载|构建|测试|提交|推送|拉取|合并|部署|发布|发送|下单|上传|下载)/i.test(
    normalized
  )
}

export function escapeGoalXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function buildGoalMessageSystemReminder(objective: string): string {
  return (
    `<system-reminder>\n` +
    `The user has started a goal pursuit. Treat the current user message as the goal objective and continue working toward it across turns until the goal is completed, paused, or cleared.\n` +
    `Goal objective:\n${escapeGoalXmlText(objective)}\n` +
    `</system-reminder>`
  )
}

export function extractMessagePlainText(message?: TurnMessageLike): string {
  if (!message) return ''
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => (block.type === 'text' ? (block.text ?? '') : ''))
    .join('\n')
    .trim()
}

export function extractToolResultText(content?: TurnToolResultContentLike): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('\n')
    .trim()
}

export function extractApiErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null

  const record = payload as Record<string, unknown>
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim()
  }

  const error = record.error
  if (typeof error === 'string' && error.trim()) {
    return error.trim()
  }

  if (error && typeof error === 'object') {
    const nestedError = error as Record<string, unknown>
    if (typeof nestedError.message === 'string' && nestedError.message.trim()) {
      return nestedError.message.trim()
    }
    if (typeof nestedError.error === 'string' && nestedError.error.trim()) {
      return nestedError.error.trim()
    }
  }

  return null
}

export function parseJsonErrorCandidate(candidate: string): unknown | null {
  const trimmed = candidate.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null

  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

export function normalizeContinuationErrorMessage(message: string): string {
  const trimmed = message.trim()
  if (!trimmed) return 'Tool continuation failed'

  const withoutHttpPrefix = trimmed.replace(/^HTTP\s+\d{3}:\s*/i, '').trim()
  const withoutProviderPrefix = withoutHttpPrefix
    .replace(/^(?:OpenAI response error|Response error|API error):\s*/i, '')
    .trim()

  for (const candidate of [withoutProviderPrefix, withoutHttpPrefix, trimmed]) {
    const parsed = parseJsonErrorCandidate(candidate)
    const extracted = extractApiErrorMessage(parsed)
    if (!extracted) continue
    if (/No tool output found for function call/i.test(extracted)) {
      return 'Model requests previous function call tool output, but no matching result in current session'
    }
    return extracted
  }

  if (/No tool output found for function call/i.test(withoutProviderPrefix)) {
    return 'Model requests previous function call tool output, but no matching result in current session'
  }

  return withoutProviderPrefix || withoutHttpPrefix || trimmed
}

export function shouldSuppressTransientRuntimeError(
  message: string | null | undefined,
  cancelledMessage?: string
): boolean {
  const normalized = message?.trim()
  if (!normalized) return false

  if (cancelledMessage && normalized === cancelledMessage) return true

  return (
    /CancellationTokenSource has been disposed/i.test(normalized) ||
    (/Cannot access a disposed object\./i.test(normalized) &&
      /CancellationTokenSource/i.test(normalized))
  )
}

export function assistantLooksComplete(message?: TurnMessageLike): boolean {
  return LONG_RUNNING_COMPLETION_RE.test(extractMessagePlainText(message))
}

export function evaluateLongRunningAutoContinue(input: LongRunningAutoContinueInput): boolean {
  if (input.loopEndReason === 'aborted' || input.loopEndReason === 'error') return false
  if (input.hasPendingSessionMessages || input.isPendingSessionDispatchPaused) return false
  if (input.activeRunStatus === 'running' || input.activeRunStatus === 'retrying') return false

  const completeBySelfReport = assistantLooksComplete(input.assistantMessage)

  if (
    input.hasUnfinishedTasks ||
    input.hasPendingToolExecution ||
    input.hasLiveToolOrBackgroundWork
  ) {
    return true
  }

  if (input.loopEndReason !== 'completed') {
    return true
  }

  if (input.taskSnapshotChanged) {
    return !completeBySelfReport && input.verificationPassIndex < 2
  }

  if (input.runUsedTools) {
    return !completeBySelfReport && input.verificationPassIndex < 1
  }

  if (!completeBySelfReport) {
    return input.verificationPassIndex < 2
  }

  return false
}

export function formatTaskProgressSnapshot(tasks: readonly { status: string }[]): string {
  const pending = tasks.filter((task) => task.status === 'pending').length
  const inProgress = tasks.filter((task) => task.status === 'in_progress').length
  const completed = tasks.filter((task) => task.status === 'completed').length
  return `${tasks.length}:${pending}:${inProgress}:${completed}`
}

export function areAllTasksCompleted(tasks: readonly { status: string }[]): boolean {
  return tasks.length > 0 && tasks.every((task) => task.status === 'completed')
}

export function canAutoGenerateSessionTitle(currentTitle: string | undefined): boolean {
  const title = (currentTitle ?? '').trim()
  return (
    title.length === 0 ||
    title === 'New Conversation' ||
    title === 'New Chat' ||
    /^oc_/i.test(title) ||
    /^Plugin\s+/i.test(title)
  )
}

export function messageContainsImage(message: TurnMessageLike): boolean {
  return Array.isArray(message.content) && message.content.some((block) => block.type === 'image')
}

export function latestUserMessageContainsImage(messages: readonly TurnMessageLike[]): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    return messageContainsImage(message)
  }
  return false
}

export function collectMessageToolUseIds(message: TurnMessageLike | undefined): Set<string> {
  const ids = new Set<string>()
  if (!message || !Array.isArray(message.content)) return ids

  for (const block of message.content) {
    if (block.type !== 'tool_use' || !block.id) continue
    ids.add(block.id)
  }
  return ids
}

export function collectMessageToolResultIds(message: TurnMessageLike | undefined): Set<string> {
  const ids = new Set<string>()
  if (!message || !Array.isArray(message.content)) return ids

  for (const block of message.content) {
    if (block.type !== 'tool_result' || !block.toolUseId) continue
    ids.add(block.toolUseId)
  }
  return ids
}

export function hasUnresolvedTailToolUseInMessages(
  messages: readonly TurnMessageLike[],
  streamingMessageId?: string | null
): boolean {
  const preferredAssistantIndex = streamingMessageId
    ? messages.findIndex((message) => message.id === streamingMessageId)
    : -1
  const startIndex = preferredAssistantIndex >= 0 ? preferredAssistantIndex : messages.length - 1

  for (let index = startIndex; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'assistant') continue

    const toolUseIds = collectMessageToolUseIds(message)
    if (toolUseIds.size === 0) {
      return false
    }

    const pairedToolUseIds = new Set<string>()
    for (let candidateIndex = index + 1; candidateIndex < messages.length; candidateIndex += 1) {
      const candidate = messages[candidateIndex]
      if (candidate?.role !== 'user') break

      const resultIds = collectMessageToolResultIds(candidate)
      if (resultIds.size === 0) break

      for (const resultId of resultIds) {
        if (toolUseIds.has(resultId)) pairedToolUseIds.add(resultId)
      }
      if (pairedToolUseIds.size === toolUseIds.size) return false
    }

    return true
  }

  return false
}

export function isToolResultOnlyUserMessage(message: TurnMessageLike): boolean {
  return (
    message.role === 'user' &&
    Array.isArray(message.content) &&
    message.content.every((block) => block.type === 'tool_result')
  )
}

export function buildDeletedMessagesWithPredicate<T extends TurnMessageLike>(
  messages: readonly T[],
  messageId: string,
  isEditableUserMessage: (message: T) => boolean
): T[] | null {
  const targetIndex = messages.findIndex((message) => message.id === messageId)
  if (targetIndex < 0) return null

  const target = messages[targetIndex]
  let deleteEnd = targetIndex + 1

  if (target.role === 'assistant') {
    while (deleteEnd < messages.length && isToolResultOnlyUserMessage(messages[deleteEnd])) {
      deleteEnd += 1
    }
  } else if (isEditableUserMessage(target)) {
    while (deleteEnd < messages.length && !isEditableUserMessage(messages[deleteEnd])) {
      deleteEnd += 1
    }
  } else {
    return null
  }

  return [...messages.slice(0, targetIndex), ...messages.slice(deleteEnd)]
}

export function ensureRequestContainsExpectedUserMessage<T extends TurnMessageLike>(
  messages: readonly T[],
  expectedUserMessage?: T | null,
  onRestore?: (info: { messageId: string; role: string; existingMessageIds: string[] }) => void
): T[] {
  if (!expectedUserMessage || expectedUserMessage.role !== 'user') {
    return [...messages]
  }

  if (messages.some((message) => message.id === expectedUserMessage.id)) {
    return [...messages]
  }

  onRestore?.({
    messageId: expectedUserMessage.id,
    role: expectedUserMessage.role,
    existingMessageIds: messages.map((message) => message.id)
  })

  return [...messages, expectedUserMessage]
}

export function formatGoalSummaryMarkdown(goal: TurnGoalSummaryInput, statusLabel: string): string {
  const lines = [
    '**Goal**',
    `Status: ${statusLabel}`,
    `Objective: ${goal.objective}`,
    `Time used: ${goal.timeUsedSeconds}s`,
    `Tokens used: ${goal.tokensUsed}`
  ]
  if (goal.tokenBudget !== undefined && goal.tokenBudget !== null) {
    lines.push(`Token budget: ${goal.tokenBudget}`)
  }
  const commands =
    goal.status === 'active'
      ? '/goal edit, /goal pause, /goal clear'
      : goal.status === 'complete'
        ? '/goal edit, /goal clear'
        : goal.status === 'paused' ||
            goal.status === 'blocked' ||
            goal.status === 'usage_limited' ||
            goal.status === 'budget_limited'
          ? '/goal edit, /goal resume, /goal clear'
          : '/goal edit, /goal clear'
  lines.push('', `Commands: ${commands}`)
  return lines.join('\n')
}

export function formatTeamLeadDrainMessage(
  batch: readonly { from: string; content: string }[],
  team?: { tasks: readonly { status: string }[] } | null
): string {
  const parts = batch.map((msg) => `[Team message from ${msg.from}]:\n${msg.content}`)

  if (team) {
    const total = team.tasks.length
    const completed = team.tasks.filter((t) => t.status === 'completed').length
    const inProgress = team.tasks.filter((t) => t.status === 'in_progress').length
    const pending = team.tasks.filter((t) => t.status === 'pending').length
    parts.push(
      `\n---\n**Team Progress**: ${completed}/${total} tasks completed` +
        (inProgress > 0 ? `, ${inProgress} in progress` : '') +
        (pending > 0 ? `, ${pending} pending` : '') +
        (completed < total
          ? '. Other teammates are still working — review the report(s) above, then end your turn and wait for remaining reports unless immediate action is needed.'
          : '. All tasks completed — compile the final summary from all reports and then call TeamDelete to clean up the team.')
    )
  }

  return parts.join('\n\n')
}
