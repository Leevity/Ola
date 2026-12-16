/**
 * Pure turn-pipeline helpers shared across runtime orchestration and renderer adapters.
 *
 * Strictly shared and runtime-isolated: zero Electron, Main, Preload, Renderer, or DOM imports.
 */

import { RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES, type TurnMessageLike } from './turn-policy'

export interface TurnTokenUsage {
  inputTokens: number
  outputTokens: number
  billableInputTokens?: number
  cacheCreationTokens?: number
  cacheCreation5mTokens?: number
  cacheCreation1hTokens?: number
  cacheReadTokens?: number
  cacheReadRatio?: number
  reasoningTokens?: number
  contextLength?: number
}

export function calculateTokenCacheReadRatio(usage: TurnTokenUsage): number | undefined {
  const cacheRead = usage.cacheReadTokens ?? 0
  const totalInput = usage.inputTokens + cacheRead + (usage.cacheCreationTokens ?? 0)
  if (totalInput <= 0 || cacheRead <= 0) return undefined
  return cacheRead / totalInput
}

export function mergeTokenUsage(
  target: TurnTokenUsage,
  incoming: TurnTokenUsage,
  computeCacheReadRatio: (
    usage: TurnTokenUsage
  ) => number | undefined = calculateTokenCacheReadRatio
): void {
  target.inputTokens += incoming.inputTokens
  target.outputTokens += incoming.outputTokens
  if (incoming.billableInputTokens != null) {
    target.billableInputTokens = (target.billableInputTokens ?? 0) + incoming.billableInputTokens
  }
  if (incoming.cacheCreationTokens) {
    target.cacheCreationTokens = (target.cacheCreationTokens ?? 0) + incoming.cacheCreationTokens
  }
  if (incoming.cacheCreation5mTokens) {
    target.cacheCreation5mTokens =
      (target.cacheCreation5mTokens ?? 0) + incoming.cacheCreation5mTokens
  }
  if (incoming.cacheCreation1hTokens) {
    target.cacheCreation1hTokens =
      (target.cacheCreation1hTokens ?? 0) + incoming.cacheCreation1hTokens
  }
  if (incoming.cacheReadTokens) {
    target.cacheReadTokens = (target.cacheReadTokens ?? 0) + incoming.cacheReadTokens
  }
  const cacheReadRatio = computeCacheReadRatio(target)
  if (cacheReadRatio !== undefined) {
    target.cacheReadRatio = cacheReadRatio
  } else {
    delete target.cacheReadRatio
  }
  if (incoming.reasoningTokens) {
    target.reasoningTokens = (target.reasoningTokens ?? 0) + incoming.reasoningTokens
  }
  if (incoming.contextLength) {
    target.contextLength = incoming.contextLength
  }
}

export function sliceContextWindowMessages<T extends TurnMessageLike>(
  messages: readonly T[],
  maxMessages = RUNTIME_CONTEXT_SOURCE_MAX_MESSAGES
): T[] {
  if (maxMessages <= 0 || messages.length <= maxMessages) {
    return [...messages]
  }
  return messages.slice(messages.length - maxMessages)
}

export function buildPlanRevisionPrompt(
  planTitle: string,
  planFilePath: string | undefined,
  feedback: string
): string {
  return [
    `The plan **${planTitle}** was rejected.`,
    planFilePath ? `Plan file: ${planFilePath}` : '',
    feedback.trim()
      ? `Feedback:\n${feedback.trim()}`
      : 'Feedback:\nNo additional feedback provided.',
    '',
    'Please revise the current plan file accordingly with Write/Edit, then call ExitPlanMode.'
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildPlanExecutionPrompt(
  plan: { filePath?: string },
  options?: { delegate?: boolean }
): string {
  const basePrompt = plan.filePath
    ? `Execute the approved plan from this file:\n${plan.filePath}`
    : 'Execute the approved plan'

  if (!options?.delegate) {
    return basePrompt
  }

  return [
    basePrompt,
    'Do not directly edit files or run implementation commands yourself.',
    'Break the plan into concrete tasks, keep task tracking up to date, and delegate implementation through Task / sub-agents / teammates.',
    'Review sub-agent outputs, continue delegation until the approved plan is completed, and report progress plus remaining risks after each wave.'
  ].join('\n')
}
