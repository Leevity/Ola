import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { RequestRetryState, ToolCallState } from '../lib/agent/types'
import type { AgentRunChangeSet, SessionExecutionStatus, SubAgentState } from './agent-types'
export type {
  AgentFileSnapshot,
  AgentRunChangeSet,
  AgentRunFileChange,
  SessionExecutionStatus,
  SubAgentReportStatus,
  SubAgentState
} from './agent-types'
import type { SubAgentEvent } from '../lib/agent/sub-agents/types'
import { ipcStorage } from '../lib/ipc/ipc-storage'
import { ipcClient } from '../lib/ipc/ipc-client'
import { invokeMessagePackBinary } from '../lib/ipc/messagepack-ipc-client'
import { IPC } from '../lib/ipc/channels'
import { emitAgentRuntimeSync, isAgentRuntimeSyncSuppressed } from '../lib/agent-runtime-sync'
import { playNotificationSound } from '../lib/notification-sounds'
import { useTeamStore } from './team-store'
import { useWorkspaceStore } from './workspace-store'
import {
  sendApprovalResponse,
  sendPlanApprovalResponse
} from '../lib/agent/teams/team-approval-ipc'
import { toMessagePackChannel } from '../../../shared/messagepack/binary-ipc'
import {
  buildSubAgentHistoryUpsert,
  flushSubAgentHistoryApplyNow,
  getSessionSubAgentHistoryRows,
  migrateLegacySubAgentHistory,
  parseSubAgentHistorySnapshot,
  scheduleSubAgentHistoryApply
} from './sub-agent-history-persist'

import {
  applyToolCallPatchToBuckets,
  applyToolCallToBuckets,
  cloneToolCallArray,
  normalizeToolCall,
  rejectPendingApprovalsInBuckets,
  resolveApprovalInBuckets,
  resolveSessionToolCallTarget,
  sigHasEntry,
  trimToolCallArray,
  truncateText,
  type SessionToolCallCache
} from './agent/tool-call-helpers'
import {
  appendBlockToSubAgent,
  appendTextToSubAgent,
  appendThinkingEncryptedToSubAgent,
  appendThinkingToSubAgent,
  buildSubAgentSummary,
  cloneSubAgentMap,
  compactSessionSubAgentSummariesForPersistence,
  compactSubAgentForHistory,
  compactSubAgentListForPersistence,
  finalizeAssistantMessage,
  findSubAgentState,
  hasAgentHistoryPayload,
  MAX_STREAMING_TEXT_CHARS,
  MAX_SUBAGENT_HISTORY,
  MAX_TRACKED_SUBAGENT_TOOL_CALLS,
  mergeMessageUsage,
  normalizePersistedAgentRecord,
  normalizePersistedSessionSummaries,
  normalizePersistedSubAgentList,
  rebuildRunningSubAgentDerived,
  syncSessionSubAgentState,
  trimCompletedSubAgentsMap,
  trimSubAgentHistory,
  trimSubAgentTranscript,
  updateToolUseInputInSubAgent,
  upsertSubAgentHistory,
  upsertToolUseBlockInSubAgent,
  type PersistedAgentHistoryState,
  type SessionSubAgentLiveState
} from './agent/sub-agent-helpers'
import {
  appendBackgroundOutput,
  applyProcessOutputEvent,
  BACKGROUND_PROCESS_OUTPUT_FLUSH_MS,
  buildBackgroundProcessSummary,
  cacheRunChangeSet,
  changeSetBelongsToSession,
  clearSessionRunChangeCache,
  isAgentChangeError,
  MAX_BACKGROUND_PROCESS_ENTRIES,
  trimBackgroundProcessMap,
  trimRunChangesMap,
  type BackgroundProcessState,
  type BufferedProcessOutputEvent,
  type ForegroundShellExecState,
  type ProcessListItem,
  type ProcessOutputEvent
} from './agent/background-process-helpers'
export type {
  BackgroundProcessState,
  ForegroundShellExecState
} from './agent/background-process-helpers'

// Approval resolvers live outside the store — they hold non-serializable
// callbacks and don't need to trigger React re-renders.
const approvalResolvers = new Map<string, (approved: boolean) => void>()
const approvalMetadata = new Map<
  string,
  { requestId: string; replyTo: string; source: 'teammate' | 'teammate-plan' }
>()

// Kept as an explicit constant here so desktop AX snapshot gate checks stay anchored.
export const MAX_TOOL_OUTPUT_TEXT_CHARS = 8_000
const AGENT_STORE_STORAGE_KEY = 'ola-agent'
const AGENT_HISTORY_STORAGE_KEY = 'ola-agent-history'
const AGENT_HISTORY_PERSIST_DEBOUNCE_MS = 500

let agentHistoryPersistenceHydrated = false
let agentHistoryPersistencePending = false
let agentHistoryPersistenceTimer: ReturnType<typeof setTimeout> | null = null

function enqueueSubAgentHistoryApply(
  sa: SubAgentState | null | undefined,
  sessionId: string | undefined
): void {
  if (!sa) return
  const sid = sa.sessionId ?? sessionId
  if (!sid) return
  try {
    scheduleSubAgentHistoryApply(
      buildSubAgentHistoryUpsert(sa as unknown as Record<string, unknown>, sid, 0)
    )
  } catch (err) {
    console.warn('[AgentStore] failed to schedule sub-agent history apply:', err)
  }
}

async function readPersistedAgentHistory(): Promise<{
  snapshot: PersistedAgentHistoryState | null
  migratedFromLegacy: boolean
}> {
  const primaryRaw = await ipcStorage.getItem(AGENT_HISTORY_STORAGE_KEY)
  const primaryRecord = normalizePersistedAgentRecord(primaryRaw)
  if (primaryRaw !== null) {
    return {
      snapshot: {
        subAgentHistory: normalizePersistedSubAgentList(primaryRecord?.subAgentHistory),
        sessionSubAgentSummaries: normalizePersistedSessionSummaries(
          primaryRecord?.sessionSubAgentSummaries
        )
      },
      migratedFromLegacy: false
    }
  }

  const legacyRecord = normalizePersistedAgentRecord(
    await ipcStorage.getItem(AGENT_STORE_STORAGE_KEY)
  )
  if (!hasAgentHistoryPayload(legacyRecord)) {
    return { snapshot: null, migratedFromLegacy: false }
  }

  return {
    snapshot: {
      subAgentHistory: normalizePersistedSubAgentList(legacyRecord?.subAgentHistory),
      sessionSubAgentSummaries: normalizePersistedSessionSummaries(
        legacyRecord?.sessionSubAgentSummaries
      )
    },
    migratedFromLegacy: true
  }
}

async function flushAgentHistoryPersistence(): Promise<void> {
  // Sub-agent history now persists to the native sub_agent_history table via
  // the streaming apply helpers in sub-agent-history-persist. The legacy
  // localStorage write path is intentionally a no-op now; older builds will
  // continue to mirror data to the IPC storage key until they refresh.
  if (!agentHistoryPersistenceHydrated) return
  await flushSubAgentHistoryApplyNow()
}

function queueAgentHistoryPersistence(): void {
  agentHistoryPersistencePending = true
  if (!agentHistoryPersistenceHydrated) return
  if (agentHistoryPersistenceTimer) return

  agentHistoryPersistenceTimer = setTimeout(() => {
    agentHistoryPersistenceTimer = null
    void flushAgentHistoryPersistence()
  }, AGENT_HISTORY_PERSIST_DEBOUNCE_MS)
}

async function hydrateAgentHistoryPersistence(): Promise<void> {
  try {
    await migrateLegacySubAgentHistoryToSqlite()
    agentHistoryPersistenceHydrated = true
    if (agentHistoryPersistencePending) {
      queueAgentHistoryPersistence()
    }
  } catch (error) {
    console.warn('[AgentStore] Failed to hydrate sub-agent history:', error)
    agentHistoryPersistenceHydrated = true
    if (agentHistoryPersistencePending) {
      queueAgentHistoryPersistence()
    }
    void migrateLegacySubAgentHistoryToSqlite().catch((retryError) => {
      console.warn('[AgentStore] Deferred sub-agent history retry failed:', retryError)
    })
  }
}

async function migrateLegacySubAgentHistoryToSqlite(): Promise<void> {
  const result = await migrateLegacySubAgentHistory(async () => {
    const persisted = await readPersistedAgentHistory()
    return persisted.snapshot?.sessionSubAgentSummaries ?? {}
  })
  if (!result.applied) {
    throw new Error(result.reason ?? 'Sub-agent history migration failed')
  }
  await clearLegacyAgentHistory()
}

async function clearLegacyAgentHistory(): Promise<void> {
  await ipcStorage.removeItem(AGENT_HISTORY_STORAGE_KEY)
  const raw = await ipcStorage.getItem(AGENT_STORE_STORAGE_KEY)
  if (!raw) return
  const parsed = JSON.parse(raw) as Record<string, unknown>
  const state =
    parsed.state && typeof parsed.state === 'object' && !Array.isArray(parsed.state)
      ? (parsed.state as Record<string, unknown>)
      : parsed
  delete state.subAgentHistory
  delete state.sessionSubAgentSummaries
  await ipcStorage.setItem(AGENT_STORE_STORAGE_KEY, JSON.stringify(parsed))
}

async function refreshSessionSubAgentHistoryFromSqlite(sessionId: string): Promise<void> {
  if (!sessionId) return
  const rows = await getSessionSubAgentHistoryRows(sessionId, 50)
  if (rows.length === 0) return
  const live = useAgentStore.getState()
  const liveToolUseIds = new Set<string>()
  const cached = live.sessionSubAgentLiveCache[sessionId]
  if (cached) {
    for (const key of Object.keys(cached.active)) liveToolUseIds.add(key)
    for (const key of Object.keys(cached.completed)) liveToolUseIds.add(key)
  }
  const existing = live.sessionSubAgentSummaries[sessionId] ?? []
  const fetchedSummaries: SubAgentState[] = []
  for (const row of rows) {
    if (row.status === 'running') continue
    const snapshot = parseSubAgentHistorySnapshot(row)
    if (!snapshot) continue
    const toolUseId = typeof snapshot.toolUseId === 'string' ? snapshot.toolUseId : row.toolUseId
    if (!toolUseId) continue
    const hydrated: SubAgentState = {
      ...(snapshot as unknown as SubAgentState),
      toolUseId,
      sessionId
    }
    fetchedSummaries.push(hydrated)
  }
  if (fetchedSummaries.length === 0) return
  useAgentStore.setState((state) => {
    const seen = new Set<string>()
    const merged: SubAgentState[] = []
    for (const sa of fetchedSummaries) {
      if (liveToolUseIds.has(sa.toolUseId)) continue
      if (seen.has(sa.toolUseId)) continue
      seen.add(sa.toolUseId)
      merged.push(sa)
    }
    for (const sa of state.sessionSubAgentSummaries[sessionId] ?? existing) {
      if (sa.isRunning) {
        merged.unshift(sa)
        continue
      }
      if (liveToolUseIds.has(sa.toolUseId)) continue
      if (seen.has(sa.toolUseId)) continue
      seen.add(sa.toolUseId)
      merged.push(sa)
    }
    state.sessionSubAgentSummaries[sessionId] = merged.slice(0, MAX_SUBAGENT_HISTORY)
  })
}

interface AgentStore {
  isRunning: boolean
  currentLoopId: string | null
  liveSessionId: string | null
  pendingToolCalls: ToolCallState[]
  executedToolCalls: ToolCallState[]
  runChangesByRunId: Record<string, AgentRunChangeSet>
  sessionSubAgentSummaries: Record<string, SubAgentState[]>
  sessionBackgroundProcessSummaries: Record<string, BackgroundProcessState[]>

  /** Per-session agent running state for sidebar indicators */
  runningSessions: Record<string, SessionExecutionStatus>
  sessionRequestRetryState: Record<string, RequestRetryState>

  /** Per-session tool-call cache — stores tool calls when switching away from a session */
  sessionToolCallsCache: Record<string, SessionToolCallCache>
  sessionSubAgentLiveCache: Record<string, SessionSubAgentLiveState>

  // SubAgent state keyed by toolUseId (supports multiple same-name SubAgent calls)
  activeSubAgents: Record<string, SubAgentState>
  /** Completed SubAgent results keyed by toolUseId — survives until clearToolCalls */
  completedSubAgents: Record<string, SubAgentState>
  /** Historical SubAgent records — persisted across agent runs */
  subAgentHistory: SubAgentState[]
  /** Derived signature of currently running SubAgent names */
  runningSubAgentNamesSig: string
  /** Derived signature of session IDs that currently have running SubAgents */
  runningSubAgentSessionIdsSig: string

  /** Tool names approved by user during this session — auto-approve on repeat */
  approvedToolNames: string[]
  addApprovedTool: (name: string) => void

  /** Background command sessions (spawned by Bash with run_in_background=true) */
  backgroundProcesses: Record<string, BackgroundProcessState>
  /** Foreground shell exec mapping, used for in-card terminal display and stop actions */
  foregroundShellExecByToolUseId: Record<string, ForegroundShellExecState>
  initBackgroundProcessTracking: () => Promise<void>
  registerForegroundShellExec: (
    toolUseId: string,
    execId: string,
    metadata?: { command?: string; cwd?: string; sessionId?: string }
  ) => void
  updateForegroundShellExec: (
    toolUseId: string,
    patch: Partial<
      Pick<ForegroundShellExecState, 'processId' | 'terminalId' | 'command' | 'cwd' | 'sessionId'>
    >
  ) => void
  clearForegroundShellExec: (toolUseId: string) => void
  abortForegroundShellExec: (toolUseId: string) => Promise<void>
  registerBackgroundProcess: (process: {
    id: string
    command: string
    cwd?: string
    sessionId?: string
    toolUseId?: string
    description?: string
    source?: string
    terminalId?: string
  }) => void
  stopBackgroundProcess: (id: string) => Promise<void>
  sendBackgroundProcessInput: (id: string, input: string, appendNewline?: boolean) => Promise<void>
  removeBackgroundProcess: (id: string) => void

  setRunning: (running: boolean) => void
  setCurrentLoopId: (id: string | null) => void
  /** Update the canonical per-session lifecycle. Terminal states auto-clear after ~3 s. */
  setSessionStatus: (sessionId: string, status: SessionExecutionStatus | null) => void
  setSessionRequestRetryState: (sessionId: string, state: RequestRetryState | null) => void
  isSessionActive: (sessionId: string | null | undefined) => boolean
  /** Switch active tool-call context: save current tool calls for prevSession, restore for nextSession */
  switchToolCallSession: (prevSessionId: string | null, nextSessionId: string | null) => void
  resetLiveSessionExecution: (sessionId: string) => void
  addToolCall: (tc: ToolCallState, sessionId?: string | null) => void
  updateToolCall: (id: string, patch: Partial<ToolCallState>, sessionId?: string | null) => void
  refreshRunChanges: (
    runId: string,
    query?: { sessionId?: string; toolUseIds?: string[] }
  ) => Promise<void>
  refreshSessionRunChanges: (
    sessionId: string,
    query?: { assistantMessageIds?: string[]; toolUseIds?: string[] }
  ) => Promise<void>
  undoRunChanges: (runId: string) => Promise<{ error?: string }>
  undoFileChange: (runId: string, changeId: string) => Promise<{ error?: string }>
  clearToolCalls: () => void
  abort: () => void

  // SubAgent events
  handleSubAgentEvent: (event: SubAgentEvent, sessionId?: string) => void

  /** Remove all subagent / tool-call data that belongs to the given session */
  clearSessionData: (sessionId: string) => void
  releaseDormantSessionData: (residentSessionIds: string[]) => void
  compactMemoryFootprint: () => void

  /** Refresh the in-memory session summary list from SQLite (post-reload / fallback). */
  refreshSessionSubAgentHistory: (sessionId: string) => Promise<void>

  // Approval flow
  requestApproval: (toolCallId: string) => Promise<boolean>
  registerApprovalSource: (
    toolCallId: string,
    meta: { requestId: string; replyTo: string; source?: 'teammate' | 'teammate-plan' }
  ) => void
  resolveApproval: (toolCallId: string, approved: boolean) => void
  /** Resolve all pending approvals as denied and clear pendingToolCalls (e.g. on team delete) */
  clearPendingApprovals: () => void
}

let processTrackingInitialized = false

export const useAgentStore = create<AgentStore>()(
  persist(
    immer((set, get) => ({
      isRunning: false,
      currentLoopId: null,
      liveSessionId: null,
      pendingToolCalls: [],
      executedToolCalls: [],
      runChangesByRunId: {},
      runningSessions: {},
      sessionRequestRetryState: {},
      sessionToolCallsCache: {},
      sessionSubAgentLiveCache: {},
      activeSubAgents: {},
      completedSubAgents: {},
      subAgentHistory: [],
      runningSubAgentNamesSig: '',
      runningSubAgentSessionIdsSig: '',
      approvedToolNames: [],
      sessionSubAgentSummaries: {},
      sessionBackgroundProcessSummaries: {},
      backgroundProcesses: {},
      foregroundShellExecByToolUseId: {},

      setRunning: (running) => {
        set({ isRunning: running })
        if (!isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({ kind: 'set_running', running })
        }
      },

      setCurrentLoopId: (id) => set({ currentLoopId: id }),

      setSessionStatus: (sessionId, status) => {
        set((state) => {
          if (status) {
            state.runningSessions[sessionId] = status
          } else {
            delete state.runningSessions[sessionId]
            delete state.sessionRequestRetryState[sessionId]
          }
        })
        if (!isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({ kind: 'set_session_status', sessionId, status })
          if (status === 'completed') {
            playNotificationSound('taskComplete')
          }
        }
        // Terminal state remains visible briefly for sidebar feedback.
        if (
          status === 'completed' ||
          status === 'partial' ||
          status === 'failed' ||
          status === 'canceled'
        ) {
          setTimeout(() => {
            set((state) => {
              if (state.runningSessions[sessionId] === status) {
                delete state.runningSessions[sessionId]
                delete state.sessionRequestRetryState[sessionId]
              }
            })
          }, 3000)
        }
      },

      setSessionRequestRetryState: (sessionId, requestRetryState) => {
        const previousStatus = get().runningSessions[sessionId]
        set((state) => {
          if (requestRetryState) {
            state.sessionRequestRetryState[sessionId] = requestRetryState
            state.runningSessions[sessionId] = 'retrying'
          } else {
            delete state.sessionRequestRetryState[sessionId]
            if (state.runningSessions[sessionId] === 'retrying') {
              state.runningSessions[sessionId] = 'running'
            }
          }
        })
        const nextStatus = get().runningSessions[sessionId] ?? null
        if (!isAgentRuntimeSyncSuppressed() && previousStatus !== nextStatus) {
          emitAgentRuntimeSync({ kind: 'set_session_status', sessionId, status: nextStatus })
        }
      },

      isSessionActive: (sessionId) => {
        if (!sessionId) return false
        const state = get()
        if (
          state.runningSessions[sessionId] === 'running' ||
          state.runningSessions[sessionId] === 'retrying'
        ) {
          return true
        }
        if (sigHasEntry(state.runningSubAgentSessionIdsSig, sessionId)) return true
        if (
          Object.values(state.backgroundProcesses).some(
            (process) => process.sessionId === sessionId && process.status === 'running'
          )
        ) {
          return true
        }
        if (useTeamStore.getState().activeTeam?.sessionId === sessionId) return true
        return false
      },

      switchToolCallSession: (prevSessionId, nextSessionId) => {
        set((state) => {
          if (prevSessionId) {
            state.sessionToolCallsCache[prevSessionId] = {
              pending: cloneToolCallArray(state.pendingToolCalls),
              executed: cloneToolCallArray(state.executedToolCalls)
            }
            state.sessionSubAgentLiveCache[prevSessionId] = {
              active: cloneSubAgentMap(state.activeSubAgents),
              completed: cloneSubAgentMap(state.completedSubAgents)
            }
          }

          const cached = nextSessionId ? state.sessionToolCallsCache[nextSessionId] : undefined
          const subAgentCache = nextSessionId
            ? state.sessionSubAgentLiveCache[nextSessionId]
            : undefined
          state.liveSessionId = nextSessionId
          state.pendingToolCalls = cloneToolCallArray(cached?.pending ?? [])
          state.executedToolCalls = cloneToolCallArray(cached?.executed ?? [])
          state.activeSubAgents = cloneSubAgentMap(subAgentCache?.active ?? {})
          state.completedSubAgents = cloneSubAgentMap(subAgentCache?.completed ?? {})
          rebuildRunningSubAgentDerived(state)

          const cacheKeys = Object.keys(state.sessionToolCallsCache)
          if (cacheKeys.length > 10) {
            const toRemove = cacheKeys.slice(0, cacheKeys.length - 10)
            for (const key of toRemove) {
              delete state.sessionToolCallsCache[key]
              delete state.sessionSubAgentLiveCache[key]
            }
          }
        })
      },

      resetLiveSessionExecution: (sessionId) => {
        set((state) => {
          delete state.sessionToolCallsCache[sessionId]
          delete state.sessionSubAgentLiveCache[sessionId]
          delete state.sessionSubAgentSummaries[sessionId]

          if (state.liveSessionId !== sessionId) return
          state.pendingToolCalls = []
          state.executedToolCalls = []
          state.activeSubAgents = {}
          state.completedSubAgents = {}
          rebuildRunningSubAgentDerived(state)
        })
        queueAgentHistoryPersistence()
      },

      addToolCall: (tc, sessionId) => {
        const resolvedSessionId = sessionId ?? tc.sessionId ?? get().liveSessionId
        set((state) => {
          const target = resolveSessionToolCallTarget(state, resolvedSessionId)
          applyToolCallToBuckets(target.pending, target.executed, {
            ...tc,
            ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {})
          })
        })
        if (!isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({
            kind: 'add_tool_call',
            toolCall: tc,
            sessionId: resolvedSessionId
          })
        }
      },

      updateToolCall: (id, patch, sessionId) => {
        let changed = false
        let resolvedSessionId = sessionId ?? patch.sessionId ?? get().liveSessionId ?? null
        set((state) => {
          const explicitSessionId = sessionId ?? patch.sessionId ?? null
          if (explicitSessionId) {
            const target = resolveSessionToolCallTarget(state, explicitSessionId)
            if (applyToolCallPatchToBuckets(target.pending, target.executed, id, patch)) {
              changed = true
              resolvedSessionId = explicitSessionId
              return
            }
          }

          if (
            applyToolCallPatchToBuckets(state.pendingToolCalls, state.executedToolCalls, id, patch)
          ) {
            changed = true
            resolvedSessionId = state.liveSessionId
            return
          }

          for (const [cacheSessionId, cache] of Object.entries(state.sessionToolCallsCache)) {
            if (applyToolCallPatchToBuckets(cache.pending, cache.executed, id, patch)) {
              changed = true
              resolvedSessionId = cacheSessionId
              return
            }
          }
        })
        if (changed && !isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({
            kind: 'update_tool_call',
            id,
            patch,
            sessionId: resolvedSessionId
          })
        }
      },

      addApprovedTool: (name) => {
        set((state) => {
          if (!state.approvedToolNames.includes(name)) {
            state.approvedToolNames.push(name)
          }
        })
      },

      registerForegroundShellExec: (toolUseId, execId, metadata) => {
        set((state) => {
          const now = Date.now()
          state.foregroundShellExecByToolUseId[toolUseId] = {
            execId,
            command: metadata?.command,
            cwd: metadata?.cwd,
            sessionId: metadata?.sessionId,
            startedAt: state.foregroundShellExecByToolUseId[toolUseId]?.startedAt ?? now,
            updatedAt: now
          }
        })
      },

      updateForegroundShellExec: (toolUseId, patch) => {
        set((state) => {
          const current = state.foregroundShellExecByToolUseId[toolUseId]
          if (!current) return
          state.foregroundShellExecByToolUseId[toolUseId] = {
            ...current,
            ...patch,
            updatedAt: Date.now()
          }
        })
      },

      clearForegroundShellExec: (toolUseId) => {
        set((state) => {
          delete state.foregroundShellExecByToolUseId[toolUseId]
        })
      },

      abortForegroundShellExec: async (toolUseId) => {
        const exec = useAgentStore.getState().foregroundShellExecByToolUseId[toolUseId]
        if (!exec?.execId) return
        ipcClient.send(IPC.SHELL_ABORT, { execId: exec.execId })
        set((state) => {
          delete state.foregroundShellExecByToolUseId[toolUseId]
        })
      },

      initBackgroundProcessTracking: async () => {
        if (processTrackingInitialized) return
        processTrackingInitialized = true

        try {
          const list = (await ipcClient.invoke(IPC.PROCESS_LIST)) as ProcessListItem[]
          set((state) => {
            for (const item of list) {
              const existing = state.backgroundProcesses[item.id]
              const nextProcess = {
                id: item.id,
                command: item.command ?? existing?.command ?? '',
                cwd: item.cwd ?? existing?.cwd,
                sessionId: item.metadata?.sessionId ?? existing?.sessionId,
                toolUseId: item.metadata?.toolUseId ?? existing?.toolUseId,
                description: item.metadata?.description ?? existing?.description,
                source: item.metadata?.source ?? existing?.source,
                terminalId: item.metadata?.terminalId ?? existing?.terminalId,
                status: item.running === false ? 'exited' : 'running',
                output: existing?.output ?? '',
                port: item.port ?? existing?.port,
                exitCode: item.exitCode ?? existing?.exitCode,
                createdAt: item.createdAt ?? existing?.createdAt ?? Date.now(),
                updatedAt: Date.now()
              } satisfies BackgroundProcessState
              state.backgroundProcesses[item.id] = nextProcess
              if (nextProcess.sessionId) {
                const previous =
                  state.sessionBackgroundProcessSummaries[nextProcess.sessionId] ?? []
                state.sessionBackgroundProcessSummaries[nextProcess.sessionId] = [
                  buildBackgroundProcessSummary(nextProcess),
                  ...previous.filter((process) => process.id !== nextProcess.id)
                ].slice(0, MAX_BACKGROUND_PROCESS_ENTRIES)
              }
            }
            trimBackgroundProcessMap(state.backgroundProcesses)
          })
        } catch (err) {
          console.error('[AgentStore] Failed to load process list:', err)
        }

        const bufferedProcessOutputs = new Map<string, BufferedProcessOutputEvent>()
        let bufferedProcessOutputTimer: ReturnType<typeof setTimeout> | null = null

        const flushBufferedProcessOutputs = (): void => {
          if (bufferedProcessOutputTimer) {
            clearTimeout(bufferedProcessOutputTimer)
            bufferedProcessOutputTimer = null
          }
          if (bufferedProcessOutputs.size === 0) return

          const pending = Array.from(bufferedProcessOutputs.values())
          bufferedProcessOutputs.clear()
          set((state) => {
            const now = Date.now()
            for (const payload of pending) {
              const nextProcess = applyProcessOutputEvent(
                state.backgroundProcesses[payload.id],
                payload,
                now
              )
              state.backgroundProcesses[payload.id] = nextProcess
              if (nextProcess.sessionId) {
                const previous =
                  state.sessionBackgroundProcessSummaries[nextProcess.sessionId] ?? []
                state.sessionBackgroundProcessSummaries[nextProcess.sessionId] = [
                  buildBackgroundProcessSummary(nextProcess),
                  ...previous.filter((process) => process.id !== nextProcess.id)
                ].slice(0, MAX_BACKGROUND_PROCESS_ENTRIES)
              }
            }
            trimBackgroundProcessMap(state.backgroundProcesses)
          })
        }

        const scheduleBufferedProcessOutputFlush = (): void => {
          if (bufferedProcessOutputTimer) return
          bufferedProcessOutputTimer = setTimeout(() => {
            flushBufferedProcessOutputs()
          }, BACKGROUND_PROCESS_OUTPUT_FLUSH_MS)
        }

        ipcClient.on(IPC.PROCESS_OUTPUT, (...args: unknown[]) => {
          const payload = args[0] as ProcessOutputEvent | undefined
          if (!payload?.id) return

          const existing = bufferedProcessOutputs.get(payload.id)
          bufferedProcessOutputs.set(payload.id, {
            id: payload.id,
            data: `${existing?.data ?? ''}${payload.data ?? ''}`,
            port: payload.port ?? existing?.port,
            exited: payload.exited ?? existing?.exited,
            exitCode: payload.exitCode ?? existing?.exitCode,
            metadata: payload.metadata
              ? { ...(existing?.metadata ?? {}), ...payload.metadata }
              : existing?.metadata
          })

          if (payload.exited) {
            flushBufferedProcessOutputs()
            return
          }

          scheduleBufferedProcessOutputFlush()
        })
      },

      registerBackgroundProcess: (process) => {
        set((state) => {
          const now = Date.now()
          const nextProcess = {
            id: process.id,
            command: process.command,
            cwd: process.cwd,
            sessionId: process.sessionId,
            toolUseId: process.toolUseId,
            description: process.description,
            source: process.source,
            terminalId: process.terminalId,
            status: 'running',
            output: state.backgroundProcesses[process.id]?.output ?? '',
            port: state.backgroundProcesses[process.id]?.port,
            exitCode: undefined,
            createdAt: state.backgroundProcesses[process.id]?.createdAt ?? now,
            updatedAt: now
          } satisfies BackgroundProcessState
          state.backgroundProcesses[process.id] = nextProcess
          if (nextProcess.sessionId) {
            const previous = state.sessionBackgroundProcessSummaries[nextProcess.sessionId] ?? []
            state.sessionBackgroundProcessSummaries[nextProcess.sessionId] = [
              buildBackgroundProcessSummary(nextProcess),
              ...previous.filter((item) => item.id !== nextProcess.id)
            ].slice(0, MAX_BACKGROUND_PROCESS_ENTRIES)
          }
          trimBackgroundProcessMap(state.backgroundProcesses)
        })
      },

      stopBackgroundProcess: async (id) => {
        set((state) => {
          const process = state.backgroundProcesses[id]
          if (!process) return
          process.updatedAt = Date.now()
          process.status = 'stopped'
          process.output = appendBackgroundOutput(process.output, '\n[Stopping process...]\n')
        })

        const result = (await ipcClient.invoke(IPC.PROCESS_KILL, { id })) as {
          success?: boolean
          error?: string
        }

        set((state) => {
          const process = state.backgroundProcesses[id]
          if (!process) return
          process.updatedAt = Date.now()
          if (result?.success) {
            process.output = appendBackgroundOutput(process.output, '[Stopped by user]\n')
            return
          }
          if (result?.error && result.error.includes('Process not found')) {
            process.output = appendBackgroundOutput(process.output, '[Process already exited]\n')
            return
          }
          process.status = 'error'
          process.output = appendBackgroundOutput(
            process.output,
            `[Stop failed: ${result?.error ?? 'Unknown error'}]\n`
          )
        })
      },

      sendBackgroundProcessInput: async (id, input, appendNewline = true) => {
        const result = (await ipcClient.invoke(IPC.PROCESS_WRITE, {
          id,
          input,
          appendNewline
        })) as { success?: boolean; error?: string }
        set((state) => {
          const process = state.backgroundProcesses[id]
          if (!process) return
          process.updatedAt = Date.now()
          if (result?.success) {
            const displayInput = input === '\u0003' ? '^C' : input
            process.output = appendBackgroundOutput(process.output, `\n$ ${displayInput}\n`)
            return
          }
          process.status = 'error'
          process.output = appendBackgroundOutput(
            process.output,
            `\n[Input failed: ${result?.error ?? 'Unknown error'}]\n`
          )
        })
      },

      removeBackgroundProcess: (id) => {
        set((state) => {
          delete state.backgroundProcesses[id]
        })
      },

      clearToolCalls: () => {
        set((state) => {
          state.liveSessionId = null
          state.pendingToolCalls = []
          state.executedToolCalls = []
          state.activeSubAgents = {}
          state.completedSubAgents = {}
          state.runningSubAgentNamesSig = ''
          state.runningSubAgentSessionIdsSig = ''
          state.approvedToolNames = []
          state.foregroundShellExecByToolUseId = {}
          state.sessionToolCallsCache = {}
          state.sessionSubAgentLiveCache = {}
          state.sessionSubAgentSummaries = {}
          state.sessionBackgroundProcessSummaries = {}
        })
        queueAgentHistoryPersistence()
      },

      refreshRunChanges: async (runId, query) => {
        if (!runId) return
        const sessionId = query?.sessionId?.trim()
        if (!sessionId) return
        await get().refreshSessionRunChanges(sessionId)
      },

      refreshSessionRunChanges: async (sessionId) => {
        if (!sessionId) return
        const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
        try {
          const result = await invokeMessagePackBinary(
            toMessagePackChannel(IPC.AGENT_CHANGES_LIST_SESSION),
            { sessionId, workspaceId }
          )
          if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return
          if (isAgentChangeError(result) || !Array.isArray(result)) return
          set((state) => {
            clearSessionRunChangeCache(state.runChangesByRunId, sessionId)
            for (const item of result) {
              if (!item || typeof item !== 'object' || !('runId' in item)) continue
              const changeSet = item as AgentRunChangeSet
              cacheRunChangeSet(state.runChangesByRunId, changeSet)
            }
            trimRunChangesMap(state.runChangesByRunId)
          })
        } catch {
          // ignore fetch failures for ephemeral change journal state
        }
      },

      undoRunChanges: async (runId) => {
        if (!runId) return { error: 'runId is required' }
        const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
        try {
          const result = await invokeMessagePackBinary(
            toMessagePackChannel(IPC.AGENT_CHANGES_UNDO_RUN),
            { runId, workspaceId }
          )
          if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId)
            return { error: 'Workspace changed during file rollback' }
          if (isAgentChangeError(result)) return { error: result.error }
          const changeset =
            result && typeof result === 'object' && 'changeset' in result
              ? (result as { changeset?: AgentRunChangeSet }).changeset
              : undefined
          set((state) => {
            if (changeset) {
              cacheRunChangeSet(state.runChangesByRunId, changeset, runId)
              trimRunChangesMap(state.runChangesByRunId)
            }
          })
          return {}
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) }
        }
      },

      undoFileChange: async (runId, changeId) => {
        if (!runId || !changeId) return { error: 'runId and changeId are required' }
        const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
        try {
          const result = await invokeMessagePackBinary(
            toMessagePackChannel(IPC.AGENT_CHANGES_UNDO_FILE),
            {
              runId,
              changeId,
              workspaceId
            }
          )
          if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId)
            return { error: 'Workspace changed during file rollback' }
          if (isAgentChangeError(result)) return { error: result.error }
          const changeset =
            result && typeof result === 'object' && 'changeset' in result
              ? (result as { changeset?: AgentRunChangeSet }).changeset
              : undefined
          set((state) => {
            if (changeset) {
              cacheRunChangeSet(state.runChangesByRunId, changeset, runId)
              trimRunChangesMap(state.runChangesByRunId)
            }
          })
          return {}
        } catch (error) {
          return { error: error instanceof Error ? error.message : String(error) }
        }
      },

      handleSubAgentEvent: (event, sessionId) => {
        let shouldPersistSubAgentHistory = false
        set((state) => {
          const id = event.toolUseId
          const existing = findSubAgentState(state, id, sessionId)
          switch (event.type) {
            case 'sub_agent_queued': {
              if (existing) return
              state.activeSubAgents[id] = {
                name: event.subAgentName,
                displayName: String(event.input.subagent_type ?? event.subAgentName),
                toolUseId: id,
                sessionId,
                description: String(event.input.description ?? ''),
                prompt: String(
                  event.input.prompt ??
                    event.input.query ??
                    event.input.task ??
                    event.input.target ??
                    ''
                ),
                isRunning: false,
                isQueued: true,
                success: null,
                errorMessage: null,
                iteration: 0,
                toolCalls: [],
                streamingText: '',
                transcript: [],
                currentAssistantMessageId: null,
                report: '',
                reportStatus: 'queued',
                usage: undefined,
                requestModel: undefined,
                startedAt: Date.now(),
                completedAt: null
              }
              if (sessionId) {
                syncSessionSubAgentState(state, sessionId, id, state.activeSubAgents[id])
                const previous = state.sessionSubAgentSummaries[sessionId] ?? []
                state.sessionSubAgentSummaries[sessionId] = [
                  buildSubAgentSummary(state.activeSubAgents[id]),
                  ...previous.filter((item) => item.toolUseId !== id)
                ].slice(0, MAX_SUBAGENT_HISTORY)
                shouldPersistSubAgentHistory = true
              }
              // A queued sub-agent is not "running" — derived running state is
              // keyed off isRunning, so this intentionally does not flip the
              // session into a running indicator.
              rebuildRunningSubAgentDerived(state)
              break
            }
            case 'sub_agent_dequeued': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isQueued) {
                delete state.activeSubAgents[id]
                if (sessionId) {
                  const previous = state.sessionSubAgentSummaries[sessionId] ?? []
                  state.sessionSubAgentSummaries[sessionId] = previous.filter(
                    (item) => item.toolUseId !== id
                  )
                  shouldPersistSubAgentHistory = true
                }
                rebuildRunningSubAgentDerived(state)
              }
              break
            }
            case 'sub_agent_start': {
              // Upgrade an existing queued record in place rather than recreating.
              if (existing?.isQueued) {
                existing.isRunning = true
                existing.isQueued = false
                existing.reportStatus = 'pending'
                existing.transcript = [event.promptMessage]
                existing.startedAt = Date.now()
                if (sessionId) {
                  syncSessionSubAgentState(state, sessionId, id, existing)
                  const previous = state.sessionSubAgentSummaries[sessionId] ?? []
                  state.sessionSubAgentSummaries[sessionId] = [
                    buildSubAgentSummary(existing),
                    ...previous.filter((item) => item.toolUseId !== id)
                  ].slice(0, MAX_SUBAGENT_HISTORY)
                  shouldPersistSubAgentHistory = true
                }
                rebuildRunningSubAgentDerived(state)
                break
              }
              if (existing) return
              state.activeSubAgents[id] = {
                name: event.subAgentName,
                displayName: String(event.input.subagent_type ?? event.subAgentName),
                toolUseId: id,
                sessionId,
                description: String(event.input.description ?? ''),
                prompt: String(
                  event.input.prompt ??
                    event.input.query ??
                    event.input.task ??
                    event.input.target ??
                    ''
                ),
                isRunning: true,
                isQueued: false,
                success: null,
                errorMessage: null,
                iteration: 0,
                toolCalls: [],
                streamingText: '',
                transcript: [event.promptMessage],
                currentAssistantMessageId: null,
                report: '',
                reportStatus: 'pending',
                usage: undefined,
                requestModel: undefined,
                startedAt: Date.now(),
                completedAt: null
              }
              if (sessionId) {
                syncSessionSubAgentState(state, sessionId, id, state.activeSubAgents[id])
                const previous = state.sessionSubAgentSummaries[sessionId] ?? []
                state.sessionSubAgentSummaries[sessionId] = [
                  buildSubAgentSummary(state.activeSubAgents[id]),
                  ...previous.filter((item) => item.toolUseId !== id)
                ].slice(0, MAX_SUBAGENT_HISTORY)
                shouldPersistSubAgentHistory = true
              }
              rebuildRunningSubAgentDerived(state)
              break
            }
            case 'sub_agent_iteration': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                sa.iteration = event.iteration
                sa.requestModel = event.assistantMessage.meta?.requestModel ?? sa.requestModel
                const currentAssistant = sa.currentAssistantMessageId
                  ? sa.transcript.find((item) => item.id === sa.currentAssistantMessageId)
                  : null
                if (!currentAssistant || currentAssistant.role !== 'assistant') {
                  sa.currentAssistantMessageId = event.assistantMessage.id
                  sa.transcript.push(event.assistantMessage)
                }
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_thinking_delta': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) appendThinkingToSubAgent(sa, event.thinking)
              break
            }
            case 'sub_agent_thinking_encrypted': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                appendThinkingEncryptedToSubAgent(
                  sa,
                  event.thinkingEncryptedContent,
                  event.thinkingEncryptedProvider
                )
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_tool_use_streaming_start': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                upsertToolUseBlockInSubAgent(sa, {
                  type: 'tool_use',
                  id: event.toolCallId,
                  name: event.toolName,
                  input: {},
                  ...(event.toolCallExtraContent
                    ? { extraContent: event.toolCallExtraContent }
                    : {})
                })
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_tool_use_args_delta': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                updateToolUseInputInSubAgent(sa, event.toolCallId, event.partialInput)
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_tool_use_generated': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                upsertToolUseBlockInSubAgent(sa, event.toolUseBlock)
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_image_generated': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                appendBlockToSubAgent(sa, event.imageBlock)
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_image_error': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                appendBlockToSubAgent(sa, {
                  type: 'image_error',
                  code: event.imageError.code,
                  message: event.imageError.message
                })
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_message_end': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                finalizeAssistantMessage(
                  sa,
                  event.usage,
                  event.providerResponseId,
                  false,
                  event.requestModel
                )
                sa.requestModel = event.requestModel ?? sa.requestModel
                if (event.usage) {
                  sa.usage = mergeMessageUsage(sa.usage, event.usage)
                }
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_tool_result_message': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                sa.transcript.push(event.message)
                trimSubAgentTranscript(sa)
                upsertSubAgentHistory(state.subAgentHistory, sa)
                shouldPersistSubAgentHistory = true
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_user_message': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                finalizeAssistantMessage(sa)
                sa.transcript.push(event.message)
                trimSubAgentTranscript(sa)
                upsertSubAgentHistory(state.subAgentHistory, sa)
                shouldPersistSubAgentHistory = true
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_report_update': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa) {
                sa.report = event.report
                sa.reportStatus = event.status
                upsertSubAgentHistory(state.subAgentHistory, sa)
                shouldPersistSubAgentHistory = true
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_tool_call': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                const normalizedToolCall = normalizeToolCall(event.toolCall)
                upsertToolUseBlockInSubAgent(sa, {
                  type: 'tool_use',
                  id: normalizedToolCall.id,
                  name: normalizedToolCall.name,
                  input: normalizedToolCall.input,
                  ...(normalizedToolCall.extraContent
                    ? { extraContent: normalizedToolCall.extraContent }
                    : {})
                })
                const existing = sa.toolCalls.find((t) => t.id === normalizedToolCall.id)
                if (existing) {
                  Object.assign(existing, normalizedToolCall)
                } else {
                  sa.toolCalls.push(normalizedToolCall)
                }
                if (sa.toolCalls.length > MAX_TRACKED_SUBAGENT_TOOL_CALLS) {
                  sa.toolCalls.splice(0, sa.toolCalls.length - MAX_TRACKED_SUBAGENT_TOOL_CALLS)
                }
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_text_delta': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa?.isRunning) {
                sa.streamingText = truncateText(
                  sa.streamingText + event.text,
                  MAX_STREAMING_TEXT_CHARS
                )
                appendTextToSubAgent(sa, event.text)
                enqueueSubAgentHistoryApply(sa, sessionId)
              }
              break
            }
            case 'sub_agent_end': {
              const sa = findSubAgentState(state, id, sessionId)
              if (sa) {
                sa.isRunning = false
                sa.success = event.result.success
                sa.cancelled = event.result.cancelled === true
                sa.errorMessage = event.result.error ?? null
                sa.completedAt = Date.now()
                finalizeAssistantMessage(sa)
                if (!sa.report.trim() && event.result.output.trim()) {
                  sa.report = event.result.output
                }
                sa.usage = event.result.usage
                sa.reportStatus = sa.report.trim()
                  ? sa.reportStatus === 'fallback'
                    ? 'fallback'
                    : 'submitted'
                  : 'missing'
                state.completedSubAgents[id] = sa
                const targetSessionId = sa.sessionId ?? sessionId
                if (targetSessionId) {
                  syncSessionSubAgentState(state, targetSessionId, id, sa)
                  const previous = state.sessionSubAgentSummaries[targetSessionId] ?? []
                  state.sessionSubAgentSummaries[targetSessionId] = [
                    buildSubAgentSummary(sa),
                    ...previous.filter((item) => item.toolUseId !== id)
                  ].slice(0, MAX_SUBAGENT_HISTORY)
                }
                upsertSubAgentHistory(state.subAgentHistory, sa)
                shouldPersistSubAgentHistory = true
                trimCompletedSubAgentsMap(state.completedSubAgents)
                delete state.activeSubAgents[id]
                rebuildRunningSubAgentDerived(state)
              }
              break
            }
          }
        })
        if (shouldPersistSubAgentHistory) {
          queueAgentHistoryPersistence()
          if (event.type === 'sub_agent_end') {
            // end events flush immediately so the terminal state lands in the
            // worker before any subsequent cancel races in
            void flushSubAgentHistoryApplyNow().catch((err) => {
              console.warn('[AgentStore] immediate sub-agent flush failed:', err)
            })
          }
        }
        if (!isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({ kind: 'subagent_event', event, sessionId })
        }
      },

      abort: () => {
        set({ isRunning: false, currentLoopId: null })
        for (const [, resolve] of approvalResolvers) {
          resolve(false)
        }
        approvalResolvers.clear()
      },

      refreshSessionSubAgentHistory: async (sessionId) => {
        await refreshSessionSubAgentHistoryFromSqlite(sessionId)
      },

      requestApproval: (toolCallId) => {
        playNotificationSound('permissionApproval')
        return new Promise<boolean>((resolve) => {
          approvalResolvers.set(toolCallId, resolve)
        })
      },

      registerApprovalSource: (toolCallId, meta) => {
        approvalMetadata.set(toolCallId, {
          requestId: meta.requestId,
          replyTo: meta.replyTo,
          source: meta.source ?? 'teammate'
        })
      },

      clearSessionData: (sessionId) => {
        const processIdsToKill: string[] = []
        const shellExecIdsToAbort: string[] = []
        set((state) => {
          // Remove active subagents belonging to the session
          for (const [key, sa] of Object.entries(state.activeSubAgents)) {
            if (sa.sessionId === sessionId) delete state.activeSubAgents[key]
          }
          rebuildRunningSubAgentDerived(state)
          // Remove completed subagents belonging to the session
          for (const [key, sa] of Object.entries(state.completedSubAgents)) {
            if (sa.sessionId === sessionId) delete state.completedSubAgents[key]
          }
          // Remove history entries belonging to the session
          state.subAgentHistory = state.subAgentHistory.filter((sa) => sa.sessionId !== sessionId)
          trimSubAgentHistory(state.subAgentHistory)
          delete state.sessionSubAgentSummaries[sessionId]

          // Remove cached tool calls for this session
          delete state.sessionToolCallsCache[sessionId]
          delete state.sessionSubAgentLiveCache[sessionId]

          if (state.liveSessionId === sessionId) {
            state.pendingToolCalls = []
            state.executedToolCalls = []
            state.activeSubAgents = {}
            state.completedSubAgents = {}
          }

          for (const [runId, changeSet] of Object.entries(state.runChangesByRunId)) {
            if (changeSetBelongsToSession(changeSet, sessionId)) {
              delete state.runChangesByRunId[runId]
            }
          }

          rebuildRunningSubAgentDerived(state)

          for (const [key, shellExec] of Object.entries(state.foregroundShellExecByToolUseId)) {
            if (shellExec.sessionId === sessionId) {
              shellExecIdsToAbort.push(shellExec.execId)
              delete state.foregroundShellExecByToolUseId[key]
            }
          }

          // Remove background processes bound to this session
          for (const [key, process] of Object.entries(state.backgroundProcesses)) {
            if (process.sessionId === sessionId) {
              processIdsToKill.push(key)
              delete state.backgroundProcesses[key]
            }
          }
          delete state.sessionBackgroundProcessSummaries[sessionId]
        })
        queueAgentHistoryPersistence()
        for (const id of processIdsToKill) {
          ipcClient.invoke(IPC.PROCESS_KILL, { id }).catch(() => {})
        }
        for (const execId of shellExecIdsToAbort) {
          ipcClient.send(IPC.SHELL_ABORT, { execId })
        }
      },

      releaseDormantSessionData: (residentSessionIds) => {
        const residentSet = new Set(residentSessionIds)
        set((state) => {
          const targetSessionIds = new Set<string>([
            ...Object.keys(state.sessionToolCallsCache),
            ...Object.keys(state.sessionSubAgentLiveCache),
            ...Object.keys(state.sessionSubAgentSummaries),
            ...Object.keys(state.sessionBackgroundProcessSummaries)
          ])

          for (const sessionId of targetSessionIds) {
            if (residentSet.has(sessionId)) continue

            delete state.sessionToolCallsCache[sessionId]
            delete state.sessionSubAgentLiveCache[sessionId]

            const subAgents = state.sessionSubAgentSummaries[sessionId]
            if (subAgents && subAgents.length > 0) {
              state.sessionSubAgentSummaries[sessionId] = subAgents.map(buildSubAgentSummary)
            }

            const processes = state.sessionBackgroundProcessSummaries[sessionId]
            if (processes && processes.length > 0) {
              state.sessionBackgroundProcessSummaries[sessionId] = processes.map(
                buildBackgroundProcessSummary
              )
            }
          }
        })
        queueAgentHistoryPersistence()
      },

      compactMemoryFootprint: () => {
        set((state) => {
          trimToolCallArray(state.pendingToolCalls)
          trimToolCallArray(state.executedToolCalls)

          for (const calls of Object.values(state.sessionToolCallsCache)) {
            trimToolCallArray(calls.pending)
            trimToolCallArray(calls.executed)
          }

          for (const subAgent of Object.values(state.activeSubAgents)) {
            trimSubAgentTranscript(subAgent)
            if (subAgent.streamingText.length > MAX_STREAMING_TEXT_CHARS) {
              subAgent.streamingText = truncateText(
                subAgent.streamingText,
                MAX_STREAMING_TEXT_CHARS
              )
            }
          }

          for (const [id, subAgent] of Object.entries(state.completedSubAgents)) {
            state.completedSubAgents[id] = compactSubAgentForHistory(subAgent)
          }
          trimCompletedSubAgentsMap(state.completedSubAgents)

          for (const liveState of Object.values(state.sessionSubAgentLiveCache)) {
            for (const subAgent of Object.values(liveState.active)) {
              trimSubAgentTranscript(subAgent)
            }
            for (const [id, subAgent] of Object.entries(liveState.completed)) {
              liveState.completed[id] = compactSubAgentForHistory(subAgent)
            }
            trimCompletedSubAgentsMap(liveState.completed)
          }

          state.subAgentHistory = compactSubAgentListForPersistence(state.subAgentHistory)
          state.sessionSubAgentSummaries = compactSessionSubAgentSummariesForPersistence(
            state.sessionSubAgentSummaries
          )
          rebuildRunningSubAgentDerived(state)
        })
        queueAgentHistoryPersistence()
      },

      clearPendingApprovals: () => {
        // Resolve all pending approval promises as denied
        for (const [, resolve] of approvalResolvers) {
          resolve(false)
        }
        approvalResolvers.clear()
        approvalMetadata.clear()
        // Move all pending tool calls to executed
        set((state) => {
          rejectPendingApprovalsInBuckets(
            state.pendingToolCalls,
            state.executedToolCalls,
            'Aborted (team deleted)'
          )
          for (const cache of Object.values(state.sessionToolCallsCache)) {
            if (!cache) continue
            rejectPendingApprovalsInBuckets(cache.pending, cache.executed, 'Aborted (team deleted)')
          }
        })
        if (!isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({ kind: 'clear_pending_approvals' })
        }
      },

      resolveApproval: (toolCallId, approved) => {
        const resolve = approvalResolvers.get(toolCallId)
        if (resolve) {
          resolve(approved)
          approvalResolvers.delete(toolCallId)
        }

        const meta = approvalMetadata.get(toolCallId)
        if (meta?.source === 'teammate') {
          void sendApprovalResponse({
            requestId: meta.requestId,
            approved,
            to: meta.replyTo,
            summary: approved ? 'Leader approved tool use' : 'Leader denied tool use'
          }).catch((error) => {
            console.error('[TeamRuntime] Failed to send approval response:', error)
          })
          approvalMetadata.delete(toolCallId)
        } else if (meta?.source === 'teammate-plan') {
          void sendPlanApprovalResponse({
            requestId: meta.requestId,
            approved,
            to: meta.replyTo,
            feedback: approved ? 'Leader approved plan' : 'Leader rejected plan'
          }).catch((error) => {
            console.error('[TeamRuntime] Failed to send plan approval response:', error)
          })
          approvalMetadata.delete(toolCallId)
        }

        // Move tool call from pending to executed so the dialog advances
        // to the next pending item. Approval requests can live either in the
        // current live bucket or in a per-session cache for detached/background
        // sessions, so check both locations.
        set((state) => {
          if (
            resolveApprovalInBuckets(
              state.pendingToolCalls,
              state.executedToolCalls,
              toolCallId,
              approved
            )
          ) {
            return
          }

          for (const cache of Object.values(state.sessionToolCallsCache)) {
            if (!cache) continue
            if (resolveApprovalInBuckets(cache.pending, cache.executed, toolCallId, approved)) {
              return
            }
          }
        })
        if (!isAgentRuntimeSyncSuppressed()) {
          emitAgentRuntimeSync({ kind: 'resolve_approval', toolCallId, approved })
        }
      }
    })),
    {
      name: AGENT_STORE_STORAGE_KEY,
      storage: createJSONStorage(() => ipcStorage),
      merge: (_persisted, current) => ({
        ...current
      }),
      partialize: () => ({}),
      onRehydrateStorage: () => () => {}
    }
  )
)

useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId !== previous.activeWorkspaceId)
    useAgentStore.setState({ runChangesByRunId: {} })
})

void hydrateAgentHistoryPersistence()
