import type { PanelScope, PreviewPanelState, PreviewPanelTab, RightPanelTabInstance } from './types'

export const RIGHT_PANEL_REVIEW_TAB_ID = 'review'

export function createReviewTab(): RightPanelTabInstance {
  return {
    id: RIGHT_PANEL_REVIEW_TAB_ID,
    kind: 'review',
    title: 'Review',
    closable: true,
    createdAt: 0
  }
}

export function createFilesTab(): RightPanelTabInstance {
  return {
    id: 'files',
    kind: 'files',
    title: 'Files',
    closable: true,
    createdAt: 0
  }
}

export function createExecutionTab(): RightPanelTabInstance {
  return {
    id: 'execution',
    kind: 'execution',
    title: 'Execution',
    closable: true,
    createdAt: 0
  }
}

// Sanitize the tab list. Tabs can be closed freely; this never re-injects the
// built-in Review tab. It only normalizes a present Review tab to be closable.
export function ensureRightPanelTabs(
  tabs: RightPanelTabInstance[] | null | undefined
): RightPanelTabInstance[] {
  return (tabs ?? []).map((tab) =>
    tab.id === RIGHT_PANEL_REVIEW_TAB_ID ? { ...tab, closable: true } : tab
  )
}

// Guarantee the Review tab exists. Used by the default/built-in entry points
// and when opening an otherwise-empty panel.
export function ensureReviewTab(
  tabs: RightPanelTabInstance[] | null | undefined
): RightPanelTabInstance[] {
  const safeTabs = ensureRightPanelTabs(tabs)
  return safeTabs.some((tab) => tab.id === RIGHT_PANEL_REVIEW_TAB_ID)
    ? safeTabs
    : [createReviewTab(), ...safeTabs]
}

export function getDefaultRightPanelTabs(): RightPanelTabInstance[] {
  return [createReviewTab()]
}

export function keepGlobalRightPanelTabs(
  tabs: RightPanelTabInstance[] | null | undefined
): RightPanelTabInstance[] {
  return ensureReviewTab(
    (tabs ?? []).filter(
      (tab) =>
        tab.kind === 'files' ||
        tab.kind === 'review' ||
        tab.kind === 'browser' ||
        tab.kind === 'execution'
    )
  )
}

export function nextRightPanelActiveTab(
  tabs: RightPanelTabInstance[] | null | undefined,
  closedTabId: string
): string {
  const safeTabs = ensureRightPanelTabs(tabs)
  const index = safeTabs.findIndex((tab) => tab.id === closedTabId)
  const nextTabs = safeTabs.filter((tab) => tab.id !== closedTabId)
  return (
    nextTabs[Math.min(Math.max(index, 0), nextTabs.length - 1)]?.id ?? RIGHT_PANEL_REVIEW_TAB_ID
  )
}

export function normalizeAgentChangeKey(initialChangeId?: string | null): string | null {
  if (!initialChangeId) return null
  return initialChangeId.includes(':') ? initialChangeId : `agent:${initialChangeId}`
}

export function closeRightSidePanels(): { rightPanelOpen: false; workingFolderSheetOpen: false } {
  return {
    rightPanelOpen: false,
    workingFolderSheetOpen: false
  }
}

export function rightPanelPreviewTabId(previewTabId: string): string {
  return `preview:${previewTabId}`
}

export function normalizeScopeId(value?: string | null): string | null {
  const trimmed = value?.trim()
  return trimmed || null
}

const PREVIEW_EXTS = new Set(['.html', '.htm', '.xhtml', '.shtml'])
const SPREADSHEET_EXTS = new Set(['.csv', '.tsv', '.xls', '.xlsx', '.xlsm', '.xlsb', '.ods'])
const MARKDOWN_EXTS = new Set(['.md', '.mdx', '.markdown', '.mdown', '.mkd', '.mkdn', '.mdwn'])
const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.jfif',
  '.pjpeg',
  '.pjp',
  '.gif',
  '.apng',
  '.bmp',
  '.webp',
  '.avif',
  '.ico',
  '.cur',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
  '.jxl'
])
const VIDEO_EXTS = new Set([
  '.mp4',
  '.webm',
  '.ogv',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.mpeg',
  '.mpg',
  '.3gp',
  '.3g2',
  '.mts',
  '.m2ts'
])
const AUDIO_EXTS = new Set([
  '.mp3',
  '.wav',
  '.wave',
  '.ogg',
  '.oga',
  '.m4a',
  '.aac',
  '.flac',
  '.opus',
  '.weba',
  '.aif',
  '.aiff'
])
const SVG_EXTS = new Set(['.svg'])
const FONT_EXTS = new Set(['.ttf', '.otf', '.woff', '.woff2'])
const DOCX_EXTS = new Set(['.docx', '.docm', '.dotx', '.dotm'])
const OFFICE_ONLINE_EXTS = new Set([
  '.doc',
  '.docx',
  '.docm',
  '.dotx',
  '.dotm',
  '.ppt',
  '.pptx',
  '.pps',
  '.ppsx',
  '.odp',
  '.odt',
  '.ott',
  '.rtf',
  '.xls',
  '.xlsx',
  '.xlsm'
])
const PDF_EXTS = new Set(['.pdf'])
const BINARY_EXTS = new Set([
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.zst',
  '.jar',
  '.war',
  '.ear',
  '.dmg',
  '.iso',
  '.img',
  '.exe',
  '.msi',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dat',
  '.sqlite',
  '.sqlite3',
  '.db'
])
const PREVIEW_TYPES = new Set([
  'html',
  'markdown',
  'svg',
  'docx',
  'office-online',
  'pdf',
  'image',
  'video',
  'audio',
  'font',
  'binary',
  'spreadsheet'
])

export function buildFilePreviewState(
  filePath: string,
  viewMode?: 'preview' | 'code',
  sshConnectionId?: string,
  sessionId?: string | null,
  projectId?: string | null,
  targetLine?: number,
  targetColumn?: number
): PreviewPanelState {
  const pathWithoutQuery = filePath.split(/[?#]/)[0] ?? filePath
  const ext =
    pathWithoutQuery.lastIndexOf('.') >= 0
      ? pathWithoutQuery.slice(pathWithoutQuery.lastIndexOf('.')).toLowerCase()
      : ''
  const onlineOfficeFile = /^https:\/\/\S+/i.test(filePath)
  let viewerType = 'fallback'
  if (onlineOfficeFile && OFFICE_ONLINE_EXTS.has(ext)) viewerType = 'office-online'
  else if (PREVIEW_EXTS.has(ext)) viewerType = 'html'
  else if (SPREADSHEET_EXTS.has(ext)) viewerType = 'spreadsheet'
  else if (MARKDOWN_EXTS.has(ext)) viewerType = 'markdown'
  else if (SVG_EXTS.has(ext)) viewerType = 'svg'
  else if (IMAGE_EXTS.has(ext)) viewerType = 'image'
  else if (VIDEO_EXTS.has(ext)) viewerType = 'video'
  else if (AUDIO_EXTS.has(ext)) viewerType = 'audio'
  else if (FONT_EXTS.has(ext)) viewerType = 'font'
  else if (DOCX_EXTS.has(ext)) viewerType = 'docx'
  else if (OFFICE_ONLINE_EXTS.has(ext)) viewerType = 'office-online'
  else if (PDF_EXTS.has(ext)) viewerType = 'pdf'
  else if (BINARY_EXTS.has(ext)) viewerType = 'binary'

  const defaultMode = PREVIEW_TYPES.has(viewerType) ? 'preview' : 'code'

  return {
    source: 'file',
    filePath,
    viewMode: viewMode ?? (targetLine ? 'code' : defaultMode),
    viewerType,
    sshConnectionId: sshConnectionId || undefined,
    sessionId: sessionId === undefined ? undefined : normalizeScopeId(sessionId),
    projectId: projectId === undefined ? undefined : normalizeScopeId(projectId),
    targetLine,
    targetColumn,
    targetPositionKey: targetLine ? Date.now() : undefined
  }
}

export function previewScopeKey(state: Pick<PreviewPanelState, 'sessionId' | 'projectId'>): string {
  const sessionId = normalizeScopeId(state.sessionId)
  if (sessionId) return `session:${sessionId}`
  const projectId = normalizeScopeId(state.projectId)
  return projectId ? `project:${projectId}` : 'global'
}

export function previewTabId(state: PreviewPanelState): string {
  const scopeKey = previewScopeKey(state)
  if (state.source === 'file') {
    return `file:${scopeKey}:${state.sshConnectionId ?? 'local'}:${state.filePath}`
  }
  if (state.source === 'dev-server') {
    return `dev-server:${scopeKey}:${state.projectDir ?? ''}:${state.port ?? ''}`
  }
  if (state.source === 'diff') {
    const variant = state.gitSection ?? state.agentRunId ?? state.diffSource ?? 'git'
    return `diff:${scopeKey}:${variant}:${state.filePath}`
  }
  return `markdown:${scopeKey}:${state.markdownTitle ?? ''}`
}

export function previewTabTitle(state: PreviewPanelState): string {
  if (state.source === 'markdown') return state.markdownTitle || 'Markdown Preview'
  if (state.source === 'dev-server') return state.port ? `localhost:${state.port}` : 'Dev Server'
  const name = state.filePath.split(/[\\/]/).pop() || state.filePath
  if (state.source === 'diff') return `${name} ⇄`
  return name
}

export function withPreviewTab(state: PreviewPanelState): PreviewPanelTab {
  return {
    ...state,
    id: previewTabId(state),
    title: previewTabTitle(state)
  }
}

export function withPreviewScope(state: PreviewPanelState, scope: PanelScope): PreviewPanelState {
  return {
    ...state,
    sessionId: scope.sessionId,
    projectId: scope.projectId
  }
}

export function activatePreviewTab(
  tabs: PreviewPanelTab[],
  activeId: string | null
): PreviewPanelTab | null {
  if (!activeId) return null
  return tabs.find((tab) => tab.id === activeId) ?? null
}
