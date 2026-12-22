import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { MessageRequestModelMeta, SelectedFileReference } from '@renderer/lib/api/types'
import type { AppMode } from '@renderer/stores/ui-store'
import {
  isConversationMode,
  resolveEffectiveConversationMode,
  type ConversationMode
} from '@renderer/lib/conversation-mode'
import { hasInputDraftContent, type InputDraftValue } from '@renderer/stores/input-draft-store'
import { selectFileTextToPlainText } from '@renderer/lib/select-file-tags'
import type { EditorDocumentNode, SelectedFileItem } from '@renderer/lib/select-file-editor'
import { ModelIcon } from '@renderer/components/settings/provider-icons'
import type { CommandCatalogItem } from '@renderer/lib/commands/command-loader'
import {
  BROWSER_PLUGIN_ID,
  IMAGE_PLUGIN_ID,
  PRODUCT_DESIGN_PLUGIN_ID,
  type AppPluginId
} from '@renderer/lib/app-plugin/types'
import type {
  PendingSessionMessageItem,
  ManualCompressionResult
} from '@renderer/hooks/use-chat-actions'

export const placeholderKeys: Record<AppMode, string> = {
  chat: 'input.placeholder',
  clarify: 'input.placeholderClarify',
  execute: 'input.placeholderExecute'
}

export const defaultRecommendationKeys: Record<AppMode, string> = {
  chat: 'input.recommendationDefaultChat',
  clarify: 'input.recommendationDefaultClarify',
  execute: 'input.recommendationDefaultExecute'
}

export interface FileSearchItem {
  name: string
  path: string
}

export type MentionSuggestionItem =
  | {
      kind: 'acp'
      key: string
      targetId: string
      label: string
      permissionMode?: string
      description?: string
    }
  | {
      kind: 'subagent'
      key: string
      targetId: string
      label: string
      description?: string
    }
  | {
      kind: 'file'
      key: string
      name: string
      path: string
    }

export interface SlashSuggestionItem {
  key: string
  name: string
  label?: string
  summary: string
  kind: 'command' | 'skill' | 'plugin'
  pluginId?: AppPluginId
}

export interface AppPluginPromptItem {
  id: AppPluginId
  title: string
  description: string
}

export const EMPTY_QUEUED_MESSAGES: PendingSessionMessageItem[] = []
export const INTERNAL_FILE_DRAG_MIME = 'application/x-ola-file-paths'
export const IMAGE_MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
}
export const MIN_INPUT_HEIGHT = 120
export const DEFAULT_SESSION_INPUT_HEIGHT = 160
export const MAX_INPUT_HEIGHT = 500
export const MIN_MESSAGE_LIST_HEIGHT = 120
export const EDITOR_MIN_HEIGHT = 60
export const FALLBACK_MAX_VIEWPORT_RATIO = 0.6
export const MAX_SLASH_COMMAND_RESULTS = 8
export const BUILTIN_SLASH_COMMANDS: CommandCatalogItem[] = []
export type ContextCompressionStatus = 'idle' | 'compressing' | ManualCompressionResult

export function getAppPluginPromptContent(pluginId: AppPluginId): string {
  if (pluginId === PRODUCT_DESIGN_PLUGIN_ID) {
    return [
      `[Skill: ${PRODUCT_DESIGN_PLUGIN_ID}]`,
      'Use the Product Design workflow plugin for this request.',
      'Start by loading the product-design skill, confirm the design brief when needed, use saved Product Design context when relevant, and follow the workflow guardrails before building or handing off.'
    ].join('\n')
  }

  if (pluginId === IMAGE_PLUGIN_ID) {
    return [
      `[Plugin: ${pluginId}]`,
      'Use the Image Plugin for this request. When generating images, call ImageGenerate with a concrete prompt; when reference images are selected, pass them through reference_images.'
    ].join('\n')
  }

  if (pluginId === BROWSER_PLUGIN_ID) {
    return [
      `[Plugin: ${pluginId}]`,
      'Use the Browser Plugin for this request. Navigate, inspect, capture screenshots, and read page content with the browser tools when web evidence or prototype QA is needed.'
    ].join('\n')
  }

  return [
    `[Plugin: ${pluginId}]`,
    `Use the ${pluginId} plugin for this request when its tools or workflow are relevant.`
  ].join('\n')
}

export function getSlashCommandQuery(text: string): string | null {
  const normalized = text.trimStart()
  const match = normalized.match(/^\/([^\s]*)$/)
  return match ? (match[1] ?? '') : null
}

export function scoreSlashCommand(name: string, query: string): number {
  const normalizedName = name.toLowerCase()
  const normalizedQuery = query.trim().toLowerCase()

  if (!normalizedQuery) return 0
  if (normalizedName === normalizedQuery) return 0
  if (normalizedName.startsWith(normalizedQuery)) return 1

  const containsIndex = normalizedName.indexOf(normalizedQuery)
  if (containsIndex >= 0) return 10 + containsIndex

  let cursor = 0
  let gapScore = 0
  for (const char of normalizedQuery) {
    const nextIndex = normalizedName.indexOf(char, cursor)
    if (nextIndex < 0) return Number.POSITIVE_INFINITY
    gapScore += nextIndex - cursor
    cursor = nextIndex + 1
  }

  return 100 + gapScore
}

export function areQueuedMessagesEqual(
  left: PendingSessionMessageItem[],
  right: PendingSessionMessageItem[]
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const leftMsg = left[i]
    const rightMsg = right[i]
    if (leftMsg.id !== rightMsg.id) return false
    if (leftMsg.text !== rightMsg.text) return false
    if (leftMsg.createdAt !== rightMsg.createdAt) return false
    if (leftMsg.command?.name !== rightMsg.command?.name) return false
    if (leftMsg.command?.content !== rightMsg.command?.content) return false
    if (leftMsg.images.length !== rightMsg.images.length) return false
    for (let j = 0; j < leftMsg.images.length; j += 1) {
      if (leftMsg.images[j].id !== rightMsg.images[j].id) return false
    }
  }
  return true
}

export function summarizeQueuedMessage(text: string): string {
  const normalized = selectFileTextToPlainText(text).replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  return normalized.length > 72 ? `${normalized.slice(0, 72)}…` : normalized
}

export function isReferenceOnlyDocument(document: EditorDocumentNode[]): boolean {
  if (document.length === 0) return false

  return document.every((node) => node.type !== 'text' || node.text.trim().length === 0)
}

export function getImageMediaTypeForPath(filePath: string): string | null {
  const normalized = filePath.split(/[?#]/, 1)[0]?.toLowerCase() ?? ''
  const extension = normalized.match(/\.([a-z0-9]+)$/)?.[1]
  return extension ? (IMAGE_MEDIA_TYPE_BY_EXTENSION[extension] ?? null) : null
}

export function createImageAttachmentId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `image-${Date.now()}-${Math.random().toString(36)}`
}

export function selectedFileItemToReference(file: SelectedFileItem): SelectedFileReference {
  return {
    id: file.id,
    name: file.name,
    originalPath: file.originalPath,
    sendPath: file.sendPath,
    previewPath: file.previewPath,
    isWorkspaceFile: file.isWorkspaceFile
  }
}

export function ReadOnlyModelBadge({
  model
}: {
  model?: MessageRequestModelMeta | null
}): React.JSX.Element {
  const { t } = useTranslation('chat')
  const modelName =
    model?.modelName?.trim() ||
    model?.modelId?.trim() ||
    t('input.modelResolving', { defaultValue: 'Model pending' })
  const providerName =
    model?.providerName?.trim() ||
    model?.providerBuiltinId?.trim() ||
    model?.providerId?.trim() ||
    ''
  const title = providerName
    ? t('input.readOnlyModelWithProvider', {
        defaultValue: 'Sub-agent model: {{model}} · {{provider}}',
        model: modelName,
        provider: providerName
      })
    : t('input.readOnlyModel', {
        defaultValue: 'Sub-agent model: {{model}}',
        model: modelName
      })

  return (
    <div
      className="composer-control inline-flex h-8 max-w-[14rem] cursor-default items-center gap-2 rounded-lg border border-border/65 bg-muted/35 px-2 text-left text-foreground/85"
      title={title}
      aria-label={title}
      aria-readonly="true"
    >
      <ModelIcon
        icon={model?.modelIcon ?? undefined}
        modelId={model?.modelId ?? undefined}
        providerBuiltinId={model?.providerBuiltinId ?? undefined}
        size={16}
        className="shrink-0"
      />
      <span className="min-w-0 truncate text-xs font-medium">{modelName}</span>
    </div>
  )
}

export function makePendingComposerModeScope(
  workspaceId: string,
  draftKey: string | null,
  projectId: string | null,
  workingFolder: string | undefined,
  chatView: string
): string {
  return JSON.stringify([
    workspaceId,
    draftKey,
    projectId,
    projectId ? null : (workingFolder ?? null),
    chatView
  ])
}

export function getPendingComposerMode(
  selections: Readonly<Record<string, ConversationMode>>,
  scope: string
): ConversationMode | undefined {
  return selections[scope]
}

export function getRestoredComposerMode(
  draft: InputDraftValue | null,
  scope: string,
  projectScoped: boolean
): ConversationMode | undefined {
  if (!draft) return undefined
  const restored = draft.conversationMode
  return restored?.scope === scope &&
    isConversationMode(restored.mode) &&
    (restored.mode !== 'plan' || projectScoped)
    ? restored.mode
    : 'chat'
}

export function canRestoreSubmittedDraft(
  mounted: boolean,
  currentScope: object,
  submittedScope: object,
  currentDraft: InputDraftValue
): boolean {
  return mounted && currentScope === submittedScope && !hasInputDraftContent(currentDraft)
}

export function resolveComposerConversationMode(
  params: Parameters<typeof resolveEffectiveConversationMode>[0],
  pendingMode: ConversationMode | undefined
): ReturnType<typeof resolveEffectiveConversationMode> {
  return resolveEffectiveConversationMode({
    ...params,
    prefs: {
      defaultConversationMode: params.sessionId
        ? params.prefs?.defaultConversationMode
        : (pendingMode ?? params.prefs?.defaultConversationMode),
      nextBySession: params.prefs?.nextBySession ?? {}
    }
  })
}
