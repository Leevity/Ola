import type { AgentRunChangeSet } from '../agent-types'
import { truncateText } from './tool-call-helpers'

export const MAX_BACKGROUND_PROCESS_OUTPUT_CHARS = 12_000
export const MAX_BACKGROUND_PROCESS_ENTRIES = 60
export const MAX_RUN_CHANGESETS = 40
export const BACKGROUND_PROCESS_OUTPUT_FLUSH_MS = 80

export interface BackgroundProcessState {
  id: string
  command: string
  cwd?: string
  sessionId?: string
  toolUseId?: string
  description?: string
  source?: string
  terminalId?: string
  status: 'running' | 'exited' | 'stopped' | 'error'
  output: string
  port?: number
  exitCode?: number | null
  createdAt: number
  updatedAt: number
}

export interface ForegroundShellExecState {
  execId: string
  processId?: string
  terminalId?: string
  command?: string
  cwd?: string
  sessionId?: string
  startedAt: number
  updatedAt: number
}

export interface ProcessListItem {
  id: string
  command: string
  cwd?: string
  port?: number
  createdAt?: number
  running?: boolean
  exitCode?: number | null
  metadata?: {
    source?: string
    sessionId?: string
    toolUseId?: string
    description?: string
    terminalId?: string
  }
}

export interface ProcessOutputEvent {
  id: string
  data?: string
  port?: number
  exited?: boolean
  exitCode?: number | null
  metadata?: {
    source?: string
    sessionId?: string
    toolUseId?: string
    description?: string
    terminalId?: string
  }
}

export interface BufferedProcessOutputEvent {
  id: string
  data: string
  port?: number
  exited?: boolean
  exitCode?: number | null
  metadata?: {
    source?: string
    sessionId?: string
    toolUseId?: string
    description?: string
    terminalId?: string
  }
}

export function appendBackgroundOutput(existing: string, chunk: string): string {
  const next = `${existing}${chunk}`
  if (next.length <= MAX_BACKGROUND_PROCESS_OUTPUT_CHARS) return next
  return truncateText(next, MAX_BACKGROUND_PROCESS_OUTPUT_CHARS)
}

export function trimBackgroundProcessMap(map: Record<string, BackgroundProcessState>): void {
  const entries = Object.entries(map).sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  if (entries.length <= MAX_BACKGROUND_PROCESS_ENTRIES) return
  const removeCount = entries.length - MAX_BACKGROUND_PROCESS_ENTRIES
  for (let i = 0; i < removeCount; i++) {
    delete map[entries[i][0]]
  }
}

export function buildBackgroundProcessSummary(
  process: BackgroundProcessState
): BackgroundProcessState {
  return {
    ...process,
    output: ''
  }
}

export function applyProcessOutputEvent(
  existing: BackgroundProcessState | undefined,
  payload: BufferedProcessOutputEvent,
  now: number
): BackgroundProcessState {
  const next: BackgroundProcessState = existing
    ? { ...existing }
    : {
        id: payload.id,
        command: '',
        cwd: undefined,
        sessionId: payload.metadata?.sessionId,
        toolUseId: payload.metadata?.toolUseId,
        description: payload.metadata?.description,
        source: payload.metadata?.source,
        terminalId: payload.metadata?.terminalId,
        status: payload.exited ? 'exited' : 'running',
        output: '',
        port: payload.port,
        exitCode: payload.exitCode,
        createdAt: now,
        updatedAt: now
      }

  if (payload.data) {
    next.output = appendBackgroundOutput(next.output, payload.data)
  }
  if (payload.port) next.port = payload.port
  if (payload.metadata) {
    next.sessionId = payload.metadata.sessionId ?? next.sessionId
    next.toolUseId = payload.metadata.toolUseId ?? next.toolUseId
    next.description = payload.metadata.description ?? next.description
    next.source = payload.metadata.source ?? next.source
    next.terminalId = payload.metadata.terminalId ?? next.terminalId
  }
  if (payload.exited) {
    next.status = next.status === 'stopped' ? 'stopped' : 'exited'
    next.exitCode = payload.exitCode
  }
  next.updatedAt = now

  return next
}

export function isAgentChangeError(value: unknown): value is { error: string } {
  if (!value || typeof value !== 'object') return false
  return typeof (value as { error?: unknown }).error === 'string'
}

export function trimRunChangesMap(map: Record<string, AgentRunChangeSet>): void {
  const entries = Object.entries(map).sort((a, b) => a[1].updatedAt - b[1].updatedAt)
  if (entries.length <= MAX_RUN_CHANGESETS) return
  const removeCount = entries.length - MAX_RUN_CHANGESETS
  for (let index = 0; index < removeCount; index += 1) {
    delete map[entries[index][0]]
  }
}

export function cacheRunChangeSet(
  map: Record<string, AgentRunChangeSet>,
  changeSet: AgentRunChangeSet,
  alias?: string | null
): void {
  map[changeSet.runId] = changeSet
  map[changeSet.assistantMessageId] = changeSet
  if (alias) {
    map[alias] = changeSet
  }
}

export function changeSetBelongsToSession(
  changeSet: AgentRunChangeSet,
  sessionId: string
): boolean {
  return (
    changeSet.sessionId === sessionId ||
    changeSet.changes.some((change) => change.sessionId === sessionId)
  )
}

export function clearSessionRunChangeCache(
  map: Record<string, AgentRunChangeSet>,
  sessionId: string
): void {
  for (const [key, changeSet] of Object.entries(map)) {
    if (changeSetBelongsToSession(changeSet, sessionId)) {
      delete map[key]
    }
  }
}
