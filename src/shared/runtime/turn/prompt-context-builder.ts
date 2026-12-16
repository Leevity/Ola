/**
 * Pure prompt-context and provider lookup builders for turn orchestration.
 *
 * Strictly shared and runtime-isolated: zero Electron, Main, Preload, Renderer, or DOM imports.
 */

export const SELECTED_FILE_READ_MAX_LINES = 1_000

export interface TurnActiveTeamLike {
  name: string
  permissionMode?: string
  defaultBackend?: string
  members: readonly { name: string }[]
}

export interface TurnModelCatalogEntry {
  id: string
  name?: string
}

export interface TurnProviderCatalogEntry<TModel extends TurnModelCatalogEntry> {
  id: string
  name?: string
  models: readonly TModel[]
}

export interface TurnSelectedFileReferenceLike {
  id: string
  name: string
  originalPath: string
  sendPath: string
  previewPath: string
  isWorkspaceFile?: boolean
}

export function extractPluginChatId(externalChatId?: string): string | undefined {
  if (!externalChatId) return undefined
  const match = externalChatId.match(/^plugin:[^:]+:chat:(.+?)(?::message:.+)?$/)
  if (!match?.[1]) return undefined
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function resolveSessionWorkingFolderFromRecords(
  session: { projectId?: string; workingFolder?: string | null } | null | undefined,
  projects: readonly { id: string; workingFolder?: string | null }[],
  fallbackWorkingFolder?: string | null
): string | undefined {
  const direct = session?.workingFolder?.trim() || fallbackWorkingFolder?.trim()
  if (direct) return direct
  const projectId = session?.projectId
  if (!projectId) return undefined
  const project = projects.find((item) => item.id === projectId)
  return project?.workingFolder?.trim() || undefined
}

export function summarizeActiveTeamForPromptCache(
  activeTeam: TurnActiveTeamLike | null | undefined
): {
  name: string
  permissionMode?: string
  defaultBackend?: string
  members: string[]
} | null {
  if (!activeTeam) return null
  return {
    name: activeTeam.name,
    permissionMode: activeTeam.permissionMode,
    defaultBackend: activeTeam.defaultBackend,
    members: activeTeam.members.map((member) => member.name)
  }
}

export function findProviderModelInCatalog<
  TModel extends TurnModelCatalogEntry,
  TProvider extends TurnProviderCatalogEntry<TModel>
>(
  providers: readonly TProvider[],
  providerId: string | null | undefined,
  modelId: string | null | undefined
): { providerName?: string; modelName?: string; modelConfig: TModel | null } {
  if (!providerId || !modelId) {
    return { modelConfig: null }
  }

  const provider = providers.find((item) => item.id === providerId)
  const model = provider?.models.find((item) => item.id === modelId) ?? null

  return {
    providerName: provider?.name,
    modelName: model?.name ?? modelId,
    modelConfig: model
  }
}

export function buildUserMessageContentBlocks<
  TTextBlock extends { type: 'text'; text: string },
  TImageAttachment,
  TImageBlock
>(
  text: string,
  images: readonly TImageAttachment[] | undefined,
  prefixBlocks: readonly TTextBlock[],
  toImageBlock: (image: TImageAttachment) => TImageBlock
): string | Array<TTextBlock | TImageBlock> {
  const blocks: TTextBlock[] = [...prefixBlocks]
  if (text) blocks.push({ type: 'text', text } as TTextBlock)

  if (images && images.length > 0) {
    return [...blocks, ...images.map(toImageBlock)]
  }

  if (blocks.length === 1 && blocks[0]) return blocks[0].text
  return blocks
}

export function normalizeFilePath(value: string): string {
  return value.replace(/\\/g, '/').trim()
}

export function normalizeFilePathKey(value: string): string {
  return normalizeFilePath(value).toLowerCase()
}

export function isAbsoluteFilePath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/')
}

export function getBaseNameFromPath(value: string): string {
  const normalized = normalizeFilePath(value)
  const parts = normalized.split('/').filter(Boolean)
  return parts[parts.length - 1] || normalized || 'file'
}

export function resolvePreviewPath(sendPath: string, workingFolder?: string): string {
  const normalized = normalizeFilePath(sendPath)
  if (!normalized || isAbsoluteFilePath(normalized) || !workingFolder) return normalized
  return `${normalizeFilePath(workingFolder).replace(/\/+$/, '')}/${normalized.replace(/^\/+/, '')}`
}

export function sanitizeSelectedFileReference(
  value: TurnSelectedFileReferenceLike
): (TurnSelectedFileReferenceLike & { isWorkspaceFile: boolean }) | null {
  const sendPath = normalizeFilePath(value.sendPath)
  const previewPath = normalizeFilePath(value.previewPath || value.originalPath || sendPath)
  const originalPath = normalizeFilePath(value.originalPath || previewPath || sendPath)
  const name = value.name.trim() || getBaseNameFromPath(sendPath || previewPath || originalPath)

  if (!sendPath && !previewPath && !originalPath) return null

  return {
    id: value.id,
    name,
    originalPath,
    sendPath,
    previewPath,
    isWorkspaceFile: Boolean(value.isWorkspaceFile)
  }
}

export function formatReadError(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error || 'Failed to read file')
}

export function sanitizeSelectedFileContextContent(content: string): string {
  return content.replace(/<\/system-reminder>/gi, '<\\/system-reminder>')
}

export function formatSelectedFileSection(
  displayPath: string,
  content: string,
  lineCount: number,
  truncated: boolean
): string {
  return [
    `## ${displayPath}`,
    sanitizeSelectedFileContextContent(content),
    truncated ? `[Only the first ${lineCount} lines were read.]` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

export function formatSelectedFilesContextReminder(
  contextSections: readonly string[]
): string | undefined {
  if (contextSections.length === 0) return undefined
  return [
    '<system-reminder>',
    'The user selected file references in this message. The application read the following file contents directly before sending. Use this as user-provided context.',
    '<selected_files>',
    ...contextSections,
    '</selected_files>',
    '</system-reminder>'
  ].join('\n')
}
