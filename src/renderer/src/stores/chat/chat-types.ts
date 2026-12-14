import type { ModelSource } from '../../../../shared/runtime/model-source'
import type {
  ContentBlock,
  ImageBlock,
  ToolDefinition,
  ToolUseBlock,
  UnifiedMessage
} from '../../lib/api/types'
import type { TaskProfile, TaskProfileConfig } from '../../lib/task-profile'

export type SessionMode = 'chat' | 'clarify' | 'execute'
/** Modes persisted by earlier releases; `acp` is read back as `execute`. */
export type LegacySessionMode = 'cowork' | 'code' | 'acp'

export function normalizeSessionMode(mode: unknown): SessionMode {
  if (mode === 'cowork' || mode === 'code' || mode === 'execute' || mode === 'acp') return 'execute'
  if (mode === 'clarify') return 'clarify'
  return 'chat'
}

export type SessionModelSelectionMode = 'inherit' | 'auto' | 'manual'

export interface SessionPromptSnapshot {
  mode: SessionMode
  planMode: boolean
  systemPrompt: string
  toolDefs: ToolDefinition[]
  projectId?: string
  workingFolder?: string
  sshConnectionId?: string | null
  contextCacheKey?: string
  systemHash?: string
  toolsHash?: string
  toolCount?: number
  createdAt?: number
}

export interface Project {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  workingFolder?: string
  sshConnectionId?: string
  pluginId?: string
  pinned?: boolean
  providerId?: string
  modelId?: string
  modelSource?: ModelSource
  workspaceId?: string
}

export interface Session {
  id: string
  title: string
  icon?: string
  mode: SessionMode
  taskProfile: TaskProfile
  taskProfileLocked: boolean
  scenarioPolicy?: 'project-read-only' | 'ssh-read-only' | 'materials-no-tools' | null
  profileConfigSnapshot?: TaskProfileConfig
  messages: UnifiedMessage[]
  messageCount: number
  messagesLoaded: boolean
  loadedRangeStart: number
  loadedRangeEnd: number
  lastKnownMessageCount?: number
  createdAt: number
  updatedAt: number
  projectId?: string
  workingFolder?: string
  sshConnectionId?: string
  planId?: string
  pinned?: boolean
  /** Plugin ID if this session was created by auto-reply pipeline */
  pluginId?: string
  /** Composite key: plugin:{id}:chat:{chatId} */
  externalChatId?: string
  /** Plugin chat type (p2p | group) */
  pluginChatType?: 'p2p' | 'group'
  /** Plugin sender identifiers (last known) */
  pluginSenderId?: string
  pluginSenderName?: string
  /** How this session resolves its main model. */
  modelSelectionMode?: SessionModelSelectionMode
  /** Bound provider ID when modelSelectionMode is manual. */
  providerId?: string
  /** Bound model ID when modelSelectionMode is manual. */
  modelId?: string
  /** Typed, public binding. It supersedes the legacy provider/model pair. */
  modelSource?: ModelSource
  workspaceId?: string
  /** In-memory prompt snapshot reused within the current app session */
  promptSnapshot?: SessionPromptSnapshot
}

export function createRestorableSessionSnapshot(session: Session): Session {
  return {
    id: session.id,
    title: session.title,
    icon: session.icon,
    mode: session.mode,
    taskProfile: session.taskProfile,
    taskProfileLocked: session.taskProfileLocked,
    scenarioPolicy: session.scenarioPolicy,
    profileConfigSnapshot: session.profileConfigSnapshot,
    messages: session.messages,
    messageCount: session.messageCount,
    messagesLoaded: session.messagesLoaded,
    loadedRangeStart: session.loadedRangeStart,
    loadedRangeEnd: session.loadedRangeEnd,
    lastKnownMessageCount: session.lastKnownMessageCount,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    projectId: session.projectId,
    workingFolder: session.workingFolder,
    sshConnectionId: session.sshConnectionId,
    planId: session.planId,
    pinned: session.pinned,
    pluginId: session.pluginId,
    externalChatId: session.externalChatId,
    pluginChatType: session.pluginChatType,
    pluginSenderId: session.pluginSenderId,
    pluginSenderName: session.pluginSenderName,
    modelSelectionMode: session.modelSelectionMode,
    providerId: session.providerId,
    modelId: session.modelId,
    modelSource: session.modelSource,
    workspaceId: session.workspaceId,
    promptSnapshot: undefined
  }
}

export interface ImageGenerationTiming {
  startedAt: number
  completedAt?: number
}

export interface CreateSessionOptions {
  preserveProjectless?: boolean
  planId?: string | null
  workingFolder?: string | null
  sshConnectionId?: string | null
  taskProfile?: TaskProfile
  profileConfigSnapshot?: TaskProfileConfig
  scenarioPolicy?: 'project-read-only' | 'ssh-read-only' | 'materials-no-tools'
}

export interface ProjectRow {
  id: string
  name: string
  created_at: number
  updated_at: number
  working_folder: string | null
  ssh_connection_id: string | null
  plugin_id?: string | null
  pinned: number
  workspace_id?: string | null
  model_source?: string | null
}

export interface SessionRow {
  id: string
  title: string
  icon: string | null
  mode: string
  task_profile?: string | null
  task_profile_locked?: number | null
  scenario_policy?: 'project-read-only' | 'ssh-read-only' | 'materials-no-tools' | null
  created_at: number
  updated_at: number
  project_id?: string | null
  working_folder: string | null
  ssh_connection_id?: string | null
  plan_id?: string | null
  pinned: number
  message_count?: number
  plugin_id?: string | null
  external_chat_id?: string | null
  provider_id?: string | null
  model_id?: string | null
  model_selection_mode?: string | null
  model_source?: string | null
  workspace_id?: string | null
}

export interface MessageRow {
  id: string
  session_id: string
  role: string
  content: string
  meta: string | null
  created_at: number
  usage: string | null
  sort_order: number
}

export interface MessageWindowResult {
  success: boolean
  rows: MessageRow[]
  start: number
  end: number
  total: number
  anchorSortOrder: number
  error?: string | null
}

export interface MessageInsertArtifactsResult {
  success: boolean
  inserted: number
  start: number
  end: number
  total: number
  error?: string | null
}

export type SyncedSessionRow = SessionRow

export type StreamDelta =
  | { kind: 'text'; sessionId: string; msgId: string; text: string }
  | { kind: 'thinking'; sessionId: string; msgId: string; thinking: string }

export interface ChatStore {
  projects: Project[]
  sessions: Session[]
  /**
   * sessionId -> index into `sessions`. Maintained by syncSessionsById whenever the sessions
   * array shape changes. Enables O(1) per-session lookups (hot path: flushStreamDeltas,
   * MessageList selector), replacing previous O(n) sessions.find() scans.
   */
  sessionsById: Record<string, number>
  activeProjectId: string | null
  activeSessionId: string | null
  _loaded: boolean

  // Initialization
  loadFromDb: () => Promise<void>
  loadRecentSessionMessages: (sessionId: string, force?: boolean, limit?: number) => Promise<void>
  loadOlderSessionMessages: (sessionId: string, limit?: number) => Promise<number>
  loadNewerSessionMessages: (sessionId: string, limit?: number) => Promise<number>
  loadMessageWindowAround: (
    sessionId: string,
    anchor: { messageId?: string | null; sortOrder?: number | null },
    limit?: number
  ) => Promise<void>
  loadSessionMessages: (sessionId: string, force?: boolean) => Promise<void>
  loadWindowSessionMessages: (sessionId: string, offset: number, limit: number) => Promise<void>
  insertCompactArtifacts: (
    sessionId: string,
    artifacts: UnifiedMessage[],
    options?: {
      insertBeforeMessageId?: string | null
      insertSortOrder?: number | null
      insertAtEnd?: boolean
    }
  ) => Promise<boolean>
  getSessionMessagesForRequest: (
    sessionId: string,
    options?: {
      includeTrailingAssistantPlaceholder?: boolean
      requestContextMaxMessages?: number | null
    }
  ) => Promise<UnifiedMessage[]>
  getFullSessionMessagesForMutation: (sessionId: string) => Promise<UnifiedMessage[]>
  ensureDefaultProject: () => Promise<Project | null>

  // Project CRUD
  setActiveProject: (id: string | null) => void
  setActiveProjectHome: (id: string | null) => void
  createProject: (
    input?: Partial<Pick<Project, 'name' | 'workingFolder' | 'sshConnectionId' | 'pluginId'>>
  ) => Promise<string>
  renameProject: (projectId: string, name: string) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  togglePinProject: (projectId: string) => Promise<boolean>
  updateProjectDirectory: (
    projectId: string,
    patch: Partial<{
      workingFolder: string | null
      sshConnectionId: string | null
    }>
  ) => Promise<boolean>
  upsertProjectFromSync: (row: ProjectRow) => void
  removeProjectFromSync: (projectId: string) => void

  // Session CRUD
  createSession: (
    mode: SessionMode,
    projectId?: string | null,
    options?: CreateSessionOptions
  ) => string
  deleteSession: (id: string) => Promise<boolean>
  setActiveSession: (id: string | null) => void
  updateSessionTitle: (id: string, title: string) => void
  updateSessionIcon: (id: string, icon: string) => void
  updateSessionMode: (id: string, mode: SessionMode) => void
  updateSessionTaskProfile: (id: string, taskProfile: TaskProfile) => boolean
  lockSessionTaskProfile: (id: string) => void
  setWorkingFolder: (sessionId: string, folder: string) => void
  setSshConnectionId: (sessionId: string, connectionId: string | null) => void
  setSessionModelManual: (sessionId: string, providerId: string, modelId: string) => void
  setSessionModelAuto: (sessionId: string) => void
  setSessionModelInherit: (sessionId: string) => void
  updateSessionModel: (sessionId: string, providerId: string, modelId: string) => void
  clearSessionModelBinding: (sessionId: string) => void
  setSessionPlanId: (sessionId: string, planId: string | null) => void
  setSessionPromptSnapshot: (sessionId: string, snapshot: SessionPromptSnapshot) => void
  clearSessionPromptSnapshot: (sessionId: string) => void
  clearSessionMessages: (sessionId: string) => Promise<boolean>
  duplicateSession: (sessionId: string) => Promise<string | null>
  forkSessionFromMessage: (sessionId: string, messageId: string) => Promise<string | null>
  togglePinSession: (sessionId: string) => void
  restoreSession: (session: Session) => void
  importSession: (session: Session, projectId?: string | null) => string
  importProjectArchive: (payload: { project: Project; sessions: Session[] }) => string
  clearAllSessions: () => void
  upsertSessionFromSync: (
    row: SyncedSessionRow,
    options?: { preserveLoadedMessages?: boolean }
  ) => void
  removeSessionFromSync: (sessionId: string) => void
  removeLastAssistantMessage: (sessionId: string) => boolean
  removeLastUserMessage: (sessionId: string) => void
  truncateMessagesFrom: (sessionId: string, fromIndex: number) => void
  replaceSessionMessages: (
    sessionId: string,
    messages: UnifiedMessage[],
    alreadyPersisted?: boolean
  ) => void
  replaceSessionMessagesPersisted: (
    sessionId: string,
    messages: UnifiedMessage[]
  ) => Promise<boolean>
  sanitizeToolErrorsForResend: (sessionId: string) => void
  stripOldSystemReminders: (sessionId: string) => void

  // Message operations
  addMessage: (sessionId: string, msg: UnifiedMessage) => void
  beginUserTurn: (
    sessionId: string,
    userMsg: UnifiedMessage | null,
    assistantMsg: UnifiedMessage | null,
    streamingMessageId: string | null
  ) => void
  updateMessage: (sessionId: string, msgId: string, patch: Partial<UnifiedMessage>) => void
  removeMessageById: (sessionId: string, msgId: string) => boolean
  appendTextDelta: (sessionId: string, msgId: string, text: string) => void
  appendThinkingDelta: (sessionId: string, msgId: string, thinking: string) => void
  setThinkingEncryptedContent: (
    sessionId: string,
    msgId: string,
    encryptedContent: string,
    provider: 'anthropic' | 'openai-responses' | 'google'
  ) => void
  completeThinking: (sessionId: string, msgId: string) => void
  appendToolUse: (sessionId: string, msgId: string, toolUse: ToolUseBlock) => void
  updateToolUseInput: (
    sessionId: string,
    msgId: string,
    toolUseId: string,
    input: Record<string, unknown>
  ) => void
  appendContentBlock: (sessionId: string, msgId: string, block: ContentBlock) => void

  /**
   * Atomically merge a background-session snapshot into the foreground chat-store.
   * Called by flushBackgroundSessionToForeground after a session is brought back to the front.
   * Handles both patched (existing message updates) and added (new messages) without relying
   * on the loaded window — if a patched message isn't currently resident, it's inserted as new.
   */
  applyBackgroundSnapshot: (
    sessionId: string,
    snapshot: {
      patchedMessagesById: Record<string, UnifiedMessage>
      addedMessagesById: Record<string, UnifiedMessage>
      addedMessageIds: string[]
    }
  ) => void

  // Streaming state (per-session)
  streamingMessageId: string | null
  /** Per-session streaming message map — allows concurrent agents across sessions */
  streamingMessages: Record<string, string>
  setStreamingMessageId: (sessionId: string, id: string | null) => void
  /** Image generation state (per-message) - using Record instead of Set for Immer compatibility */
  generatingImageMessages: Record<string, boolean>
  imageGenerationTimings: Record<string, ImageGenerationTiming>
  generatingImagePreviews: Record<string, ImageBlock>
  setGeneratingImage: (msgId: string, generating: boolean, occurredAt?: number) => void
  setGeneratingImagePreview: (msgId: string, preview: ImageBlock | null) => void

  // Helpers
  getActiveSession: () => Session | undefined
  getLatestSessionByPlanId: (planId: string) => Session | undefined
  getSessionMessages: (sessionId: string) => UnifiedMessage[]
  recoverFromRendererOom: (sessionId?: string | null) => Promise<void>
  releaseDormantSessions: () => void
  trimResidentMessageWindows: () => void
  scheduleSessionMaintenance: () => void
}

export type ChatStoreSet = (
  updater: ((state: ChatStore) => void) | Partial<ChatStore>
) => void

export type ChatStoreGet = () => ChatStore
