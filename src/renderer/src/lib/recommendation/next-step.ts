import { nanoid } from 'nanoid'
import type { ContentBlock, ProviderConfig, UnifiedMessage } from '@renderer/lib/api/types'
import { RESPONSES_SESSION_SCOPE_PROMPT_RECOMMENDATION } from '@renderer/lib/api/responses-session-policy'
import { runTsTextRequest } from '@renderer/lib/ipc/agent-bridge'
import { resolveLanguageName, type AppLanguage } from '@renderer/lib/i18n-language'
import { useSettingsStore } from '@renderer/stores/settings-store'
import type { AppMode } from '@renderer/stores/ui-store'
import type { RuntimeProjectionStatus } from '@renderer/stores/runtime-projection-store'
import { canRunAssist } from './consent'
import { resolveRecommendationConfig } from './prompt-recommendation'

export const NEXT_STEP_TIMEOUT_MS = 5000
export const NEXT_STEP_MAX_INPUT_CODE_POINTS = 1000
export const NEXT_STEP_MAX_OUTPUT_CHARS = 100

export type NextInput = {
  workspaceId: string
  sessionId: string
  runId: string
  lastUser: string
  lastAssistant: string
}

const ACTIVE_RUN_STATUSES: ReadonlySet<RuntimeProjectionStatus> = new Set([
  'preparing',
  'thinking',
  'executing',
  'summarizing'
])

export function isCompletedRunTransition(
  prev: { runId: string | null; status: RuntimeProjectionStatus } | undefined,
  cur: { runId: string | null; status: RuntimeProjectionStatus } | undefined
): boolean {
  if (!prev || !cur || !cur.runId) return false
  return (
    prev.runId === cur.runId && ACTIVE_RUN_STATUSES.has(prev.status) && cur.status === 'completed'
  )
}

function stripSensitiveAndInternalArtifacts(value: string): string {
  return value
    .replace(/<\s*think\b[^>]*>[\s\S]*?(?:<\s*\/\s*think\s*>|$)/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<system-command\b[^>]*>[\s\S]*?<\/system-command>/gi, '')
    .replace(
      /\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password|authorization)\s*[:=]\s*\S+/gi,
      '[redacted]'
    )
    .replace(/\bsk-[a-zA-Z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/\bBearer\s+[a-zA-Z0-9._-]{12,}\b/gi, '[redacted]')
    .trim()
}

function clipCodePoints(text: string, maxCodePoints: number): string {
  const cleaned = stripSensitiveAndInternalArtifacts(text).replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  const codePoints = Array.from(cleaned)
  if (codePoints.length <= maxCodePoints) return cleaned
  return codePoints.slice(0, maxCodePoints).join('')
}

function extractPlainMessageText(message: UnifiedMessage): string {
  if (typeof message.content === 'string') {
    return clipCodePoints(message.content, NEXT_STEP_MAX_INPUT_CODE_POINTS)
  }
  if (!Array.isArray(message.content)) return ''
  const texts = message.content
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
  return clipCodePoints(texts, NEXT_STEP_MAX_INPUT_CODE_POINTS)
}

export function extractLastTurnPlainText(
  messages: readonly UnifiedMessage[],
  streamingMessageId?: string | null
): { lastUser: string; lastAssistant: string; lastAssistantId: string | null } | null {
  let lastAssistant: string | null = null
  let lastAssistantId: string | null = null
  let lastAssistantIndex = -1

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (!msg || msg.role !== 'assistant') continue
    if (streamingMessageId && msg.id === streamingMessageId) continue
    const text = extractPlainMessageText(msg)
    if (text) {
      lastAssistant = text
      lastAssistantId = msg.id
      lastAssistantIndex = i
      break
    }
  }

  if (!lastAssistant || lastAssistantIndex < 0) return null

  let lastUser = ''
  for (let i = lastAssistantIndex - 1; i >= 0; i -= 1) {
    const msg = messages[i]
    if (!msg || msg.role !== 'user') continue
    const text = extractPlainMessageText(msg)
    if (text) {
      lastUser = text
      break
    }
  }

  if (!lastUser) return null
  return { lastUser, lastAssistant, lastAssistantId }
}

export function sanitizeNextStepOutput(raw: string): string | null {
  const cleaned = stripSensitiveAndInternalArtifacts(raw)
    .replace(/```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)```/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  if (!cleaned) return null
  const codePoints = Array.from(cleaned)
  if (codePoints.length > NEXT_STEP_MAX_OUTPUT_CHARS) {
    return codePoints.slice(0, NEXT_STEP_MAX_OUTPUT_CHARS).join('').trim()
  }
  return cleaned
}

export interface SuggestNextDeps {
  mode?: AppMode
  language?: AppLanguage
  isHydrated?: () => boolean
  getSettings?: () => {
    assistConsent: unknown
    promptRecommendationModels: Record<string, unknown>
    language: AppLanguage
  }
  resolveConfig?: (mode: AppMode) => { config: ProviderConfig } | null
  runTextRequest?: typeof runTsTextRequest
  timeoutMs?: number
}

export async function suggestNext(
  input: NextInput,
  signal: AbortSignal,
  deps?: SuggestNextDeps
): Promise<string | null> {
  if (signal.aborted) return null
  if (!input.workspaceId || !input.sessionId || !input.runId) return null

  const mode = deps?.mode ?? 'chat'
  const settings = deps?.getSettings ? deps.getSettings() : useSettingsStore.getState()
  const hydrated = deps?.isHydrated
    ? deps.isHydrated()
    : (useSettingsStore.persist?.hasHydrated?.() ?? true)
  const resolved = deps?.resolveConfig
    ? deps.resolveConfig(mode)
    : resolveRecommendationConfig(mode)

  if (
    !canRunAssist({
      kind: 'next',
      hydrated,
      consent: settings.assistConsent,
      binding: settings.promptRecommendationModels[mode],
      providerAvailable: Boolean(resolved)
    }) ||
    !resolved
  ) {
    return null
  }

  const lastUser = clipCodePoints(input.lastUser, NEXT_STEP_MAX_INPUT_CODE_POINTS)
  const lastAssistant = clipCodePoints(input.lastAssistant, NEXT_STEP_MAX_INPUT_CODE_POINTS)
  if (!lastUser || !lastAssistant) return null

  const languageName = resolveLanguageName(deps?.language ?? settings.language)
  const systemPrompt = [
    'Predict one short single-line next message the user would type into an empty input box.',
    `Use ${languageName} or match the user's language.`,
    `Output at most ${NEXT_STEP_MAX_OUTPUT_CHARS} characters on a single line, plain text only, no markdown or explanations.`,
    'Return empty output if the next step is not obvious.'
  ].join('\n')

  const promptBody = [
    `Last user message:\n${lastUser}`,
    `Last assistant response:\n${lastAssistant}`,
    'Return the next likely user prompt on one short line.'
  ].join('\n\n')

  const timeoutController = new AbortController()
  const onCallerAbort = (): void => timeoutController.abort()
  signal.addEventListener('abort', onCallerAbort)
  const timeoutId = setTimeout(
    () => timeoutController.abort(),
    deps?.timeoutMs ?? NEXT_STEP_TIMEOUT_MS
  )

  try {
    const requestFn = deps?.runTextRequest ?? runTsTextRequest
    const raw = await requestFn({
      provider: {
        ...resolved.config,
        maxTokens: 96,
        temperature: 0.2,
        systemPrompt,
        sessionId: input.sessionId
      },
      messages: [
        {
          id: nanoid(),
          role: 'user',
          content: promptBody,
          createdAt: Date.now()
        }
      ],
      signal: timeoutController.signal,
      maxIterations: 1,
      responsesSessionScope: RESPONSES_SESSION_SCOPE_PROMPT_RECOMMENDATION
    })
    if (timeoutController.signal.aborted || signal.aborted) return null
    return sanitizeNextStepOutput(raw)
  } catch {
    return null
  } finally {
    clearTimeout(timeoutId)
    signal.removeEventListener('abort', onCallerAbort)
  }
}
