/**
 * Dependency-inversion port interfaces for headless turn orchestration.
 *
 * Strictly runtime-isolated: zero Electron, Main, Renderer, or DOM imports.
 * Both the desktop renderer adapter and headless Main/Remote runners (Stage 4 T18)
 * implement `TurnOrchestratorHost` to drive a full conversation turn without
 * coupling to renderer Zustand stores.
 */

import type { ConversationMode } from '../../shared/runtime/conversation-mode'
import type { TurnMessageLike } from './turn-policy'

export type TurnMessageSource =
  | 'user'
  | 'queued'
  | 'quoted'
  | 'continue'
  | 'team'
  | 'remote'
  | 'cron'

export type TurnLoopEndReason = 'completed' | 'max_iterations' | 'aborted' | 'error' | null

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

export interface TurnSessionSnapshot {
  id: string
  mode: string
  title?: string
  workingFolder?: string | null
  projectId?: string | null
  workspaceId?: string | null
  sshConnectionId?: string | null
  taskProfile?: string | null
  scenarioPolicy?: string | null
  messages: readonly TurnMessageLike[]
}

export interface TurnProviderDescriptor {
  providerId: string
  modelId: string
  supportsVision?: boolean
  explicitlyRejectsVision?: boolean
}

export interface TurnRunDispatchInput {
  sessionId: string
  assistantMessageId: string
  userText: string
  source: TurnMessageSource
  conversationMode?: ConversationMode
  provider: TurnProviderDescriptor
  messages: readonly TurnMessageLike[]
  signal: AbortSignal
  isContinue: boolean
  verificationPassIndex: number
}

export interface TurnRunDispatchResult {
  loopEndReason: TurnLoopEndReason
  runUsedTools: boolean
  usage?: TurnTokenUsage
  errorMessage?: string | null
}

export interface TurnContinuationSnapshot {
  hasPendingSessionMessages: boolean
  isPendingSessionDispatchPaused: boolean
  activeRunStatus?: string
  assistantMessage?: TurnMessageLike
  taskProgressSnapshot: string
  hasUnfinishedTasks: boolean
  hasPendingToolExecution: boolean
  hasLiveToolOrBackgroundWork: boolean
}

export interface HeadlessTurnRequest {
  sessionId?: string
  text: string
  hasImages?: boolean
  source?: TurnMessageSource
  conversationMode?: ConversationMode
  maxContextMessages?: number
  maxAutoContinuePasses?: number
  cancelledMessage?: string
}

export type HeadlessTurnStatus =
  | 'completed'
  | 'canceled'
  | 'failed'
  | 'rejected_vision'
  | 'missing_provider'
  | 'missing_session'

export interface HeadlessTurnResult {
  status: HeadlessTurnStatus
  sessionId: string | null
  assistantMessageId: string | null
  passesExecuted: number
  loopEndReason: TurnLoopEndReason
  usage: TurnTokenUsage
  errorMessage?: string
}

export interface TurnOrchestratorHost {
  getSession(sessionId: string): Promise<TurnSessionSnapshot | null>
  createSession?(input: { conversationMode?: ConversationMode }): Promise<TurnSessionSnapshot>
  resolveProvider(input: {
    session: TurnSessionSnapshot
    latestUserInput: string
    requiresVision: boolean
    isContinue: boolean
    signal: AbortSignal
  }): Promise<TurnProviderDescriptor | null>
  appendUserMessage(input: {
    sessionId: string
    text: string
    source: TurnMessageSource
  }): Promise<TurnMessageLike>
  createAssistantPlaceholder(input: { sessionId: string }): Promise<{ id: string }>
  setSessionRunStatus(
    sessionId: string,
    status: 'running' | 'completed' | 'canceled' | 'failed'
  ): void
  registerAbortController(sessionId: string, controller: AbortController): void
  clearAbortController(sessionId: string, controller: AbortController): void
  getContinuationSnapshot(
    sessionId: string,
    assistantMessageId: string
  ): Promise<TurnContinuationSnapshot>
  dispatchRun(input: TurnRunDispatchInput): Promise<TurnRunDispatchResult>
  onTurnCompleted?(result: HeadlessTurnResult): Promise<void> | void
  onTurnError?(input: { sessionId: string; message: string; suppressed: boolean }): void
}
