import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { useWorkspaceStore } from './workspace-store'
import { createChatMessageWindowSlice } from './chat/chat-message-window-slice'
import {
  awaitPendingSessionCreate,
  bindChatStoreRuntime,
  hasPendingSessionCreateFailure
} from './chat/chat-persistence-runtime'
import { createChatProjectSlice } from './chat/chat-project-slice'
import { createChatSessionSlice } from './chat/chat-session-slice'
import { createChatStreamingSlice } from './chat/chat-streaming-slice'
import {
  createRestorableSessionSnapshot,
  type ChatStore,
  type CreateSessionOptions,
  type ImageGenerationTiming,
  type Project,
  type Session,
  type SessionModelSelectionMode,
  type SessionPromptSnapshot
} from './chat/chat-types'

export type SessionMode = 'chat' | 'clarify' | 'execute'
/** Modes persisted by earlier releases; `acp` is read back as `execute`. */
export type LegacySessionMode = 'cowork' | 'code' | 'acp'

export function normalizeSessionMode(mode: unknown): SessionMode {
  if (mode === 'cowork' || mode === 'code' || mode === 'execute' || mode === 'acp') return 'execute'
  if (mode === 'clarify') return 'clarify'
  return 'chat'
}

export {
  awaitPendingSessionCreate,
  createRestorableSessionSnapshot,
  hasPendingSessionCreateFailure,
  type ChatStore,
  type CreateSessionOptions,
  type ImageGenerationTiming,
  type Project,
  type Session,
  type SessionModelSelectionMode,
  type SessionPromptSnapshot
}

export const useChatStore = create<ChatStore>()(
  immer((set, get) => {
    const projectSlice = createChatProjectSlice(set, get)
    const messageWindowSlice = createChatMessageWindowSlice(set, get)
    const sessionSlice = createChatSessionSlice(set, get)
    const streamingSlice = createChatStreamingSlice(set, get)

    return {
      projects: [],
      sessions: [],
      sessionsById: {},
      activeProjectId: null,
      activeSessionId: null,
      streamingMessageId: null,
      streamingMessages: {},
      generatingImageMessages: {},
      imageGenerationTimings: {},
      generatingImagePreviews: {},
      _loaded: false,

      ...projectSlice,
      ...messageWindowSlice,
      ...sessionSlice,
      ...streamingSlice,

      // Kept explicitly on the facade for static contract checks (`taskProfileLocked` / `lockSessionTaskProfile`).
      lockSessionTaskProfile: (id) => {
        sessionSlice.lockSessionTaskProfile(id)
      }
    }
  })
)

bindChatStoreRuntime(useChatStore.getState, useChatStore.setState)

// Membership refresh and logout may remove the visible space without a user switch.
useWorkspaceStore.subscribe((workspace, previous) => {
  if (workspace.activeWorkspaceId === previous.activeWorkspaceId) return
  const chat = useChatStore.getState()
  const active = chat.sessions.find((session) => session.id === chat.activeSessionId)
  if (active && (active.workspaceId ?? 'local-personal') !== workspace.activeWorkspaceId)
    chat.setActiveSession(null)
  const project = chat.projects.find((item) => item.id === chat.activeProjectId)
  if (project && (project.workspaceId ?? 'local-personal') !== workspace.activeWorkspaceId) {
    chat.setActiveProject(null)
    chat.setActiveProjectHome(null)
  }
})
