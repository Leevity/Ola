import { randomUUID } from 'node:crypto'
import type { RunEvent, RunSnapshot } from '../../shared/runtime/contracts'
import { getMessages as getDbMessages } from '../db/messages-dao'
import { listSessions as listDbSessions } from '../db/sessions-dao'
import { getProviderMainMirrorSnapshot } from '../providers/provider-main-store'
import { desktopRuntime } from '../runtime/desktop-runtime'
import type {
  RemoteAcpApproval,
  RemoteAcpSessionSummary,
  RemoteAcpSnapshot
} from '../../shared/remote-terminal-protocol'
import { trimSnapshotEntries, type AcpAdapter, type AcpUpdateEvent } from './rpc-dispatcher'

interface DesktopAcpSessionState {
  sessionId: string
  title: string
  status: RemoteAcpSnapshot['status']
  seq: number
  updatedAt: number
  entries: RemoteAcpSnapshot['entries']
  pendingApproval: RemoteAcpApproval | null
  activeRunId: string | null
  activeWorkspaceId: string
  activeInteractionId: string | null
  closeStream: (() => Promise<void>) | null
  assistantText: string
  hydratedFromDb?: boolean
}

function extractMessageEntries(
  rawContent: string,
  rawRole: string,
  id: string,
  timestamp: number
): RemoteAcpSnapshot['entries'] {
  if (rawRole === 'system') return []
  const trimmed = rawContent.trim()
  if (!trimmed) return []
  if (trimmed.startsWith('"') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (typeof parsed === 'string') {
        const clean = parsed.trim()
        if (!clean || clean.startsWith('<system-reminder>')) return []
        return [{ id, role: rawRole === 'user' ? 'user' : 'assistant', text: clean, timestamp }]
      }
      if (Array.isArray(parsed)) {
        const textParts: string[] = []
        const toolEntries: RemoteAcpSnapshot['entries'] = []
        for (const item of parsed) {
          if (!item || typeof item !== 'object') {
            if (typeof item === 'string' && item.trim()) textParts.push(item.trim())
            continue
          }
          const rec = item as Record<string, unknown>
          if (rec.type === 'thinking' || rec.type === 'tool_result') continue
          if (rec.type === 'tool_use' && typeof rec.name === 'string') {
            toolEntries.push({
              id: `${id}-tool-${toolEntries.length}`,
              role: 'tool',
              text: `[tool] ${rec.name}`,
              timestamp
            })
            continue
          }
          if (typeof rec.text === 'string' && rec.text.trim()) {
            textParts.push(rec.text.trim())
          } else if (typeof rec.content === 'string' && rec.content.trim()) {
            textParts.push(rec.content.trim())
          }
        }
        const out = [...toolEntries]
        if (textParts.length > 0) {
          out.push({
            id,
            role: rawRole === 'user' ? 'user' : 'assistant',
            text: textParts.join('\n\n'),
            timestamp
          })
        }
        return out
      } else if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>
        if (typeof rec.text === 'string' && rec.text.trim()) {
          return [
            {
              id,
              role: rawRole === 'user' ? 'user' : 'assistant',
              text: rec.text.trim(),
              timestamp
            }
          ]
        }
        if (typeof rec.content === 'string' && rec.content.trim()) {
          return [
            {
              id,
              role: rawRole === 'user' ? 'user' : 'assistant',
              text: rec.content.trim(),
              timestamp
            }
          ]
        }
      }
    } catch {
      // Fall back to raw string
    }
  }
  if (trimmed.startsWith('<system-reminder>')) return []
  return [{ id, role: rawRole === 'user' ? 'user' : 'assistant', text: trimmed, timestamp }]
}

function summarizeInteraction(data: unknown): { toolName: string; summary: string } {
  if (!data || typeof data !== 'object') {
    return { toolName: 'tool', summary: 'Approval requested' }
  }
  const record = data as Record<string, unknown>
  const payload =
    record.payload && typeof record.payload === 'object'
      ? (record.payload as Record<string, unknown>)
      : record
  const toolName =
    typeof payload.name === 'string'
      ? payload.name
      : typeof record.kind === 'string'
        ? record.kind
        : 'tool'
  let summary = toolName
  if (payload.input && typeof payload.input === 'object') {
    try {
      const serialized = JSON.stringify(payload.input)
      summary = serialized.length > 240 ? `${serialized.slice(0, 237)}...` : serialized
    } catch {
      summary = toolName
    }
  }
  return { toolName, summary }
}

function resolveDefaultLocalModelSource(): { providerId: string; modelId: string } {
  const snapshot = getProviderMainMirrorSnapshot()
  if (snapshot.activeProviderId && snapshot.activeModelId) {
    const activeProvider = snapshot.providers.find(
      (p) => p.id === snapshot.activeProviderId && p.enabled
    )
    if (activeProvider && activeProvider.modelIds.includes(snapshot.activeModelId)) {
      return { providerId: activeProvider.id, modelId: snapshot.activeModelId }
    }
  }
  for (const provider of snapshot.providers) {
    if (provider.enabled && provider.modelIds.length > 0) {
      return { providerId: provider.id, modelId: provider.modelIds[0] }
    }
  }
  throw new Error('No enabled AI model provider is configured on this desktop')
}

export function createDesktopAcpAdapter(getDefaultCwd: () => Promise<string>): AcpAdapter {
  const sessions = new Map<string, DesktopAcpSessionState>()
  const approvalLookup = new Map<
    string,
    { acpSessionId: string; runId: string; interactionId: string; workspaceId: string }
  >()
  const updateListeners = new Set<(update: AcpUpdateEvent) => void>()

  const getOrCreateSession = (sessionId = 'default'): DesktopAcpSessionState => {
    const existing = sessions.get(sessionId)
    if (existing) return existing
    const created: DesktopAcpSessionState = {
      sessionId,
      title: sessionId === 'default' ? 'Ola Desktop Agent' : `Session ${sessionId.slice(0, 8)}`,
      status: 'idle',
      seq: 0,
      updatedAt: Date.now(),
      entries: [],
      pendingApproval: null,
      activeRunId: null,
      activeWorkspaceId: 'local-personal',
      activeInteractionId: null,
      closeStream: null,
      assistantText: ''
    }
    sessions.set(sessionId, created)
    return created
  }

  const hydrateFromDb = async (state: DesktopAcpSessionState): Promise<void> => {
    if (state.hydratedFromDb || state.sessionId === 'default' || state.entries.length > 0) return
    state.hydratedFromDb = true
    try {
      const rows = await getDbMessages(state.sessionId, 'local-personal')
      if (!Array.isArray(rows) || rows.length === 0) return
      for (const row of rows.slice(-200)) {
        const entries = extractMessageEntries(
          row.content,
          row.role,
          row.id || randomUUID(),
          row.created_at || Date.now()
        )
        for (const entry of entries) state.entries.push(entry)
      }
      state.seq = state.entries.length
      const lastRow = rows[rows.length - 1]
      if (lastRow?.created_at) state.updatedAt = lastRow.created_at
    } catch {
      // Database may not be initialized in standalone test contexts.
    }
  }

  const emitUpdate = (state: DesktopAcpSessionState, text: string): void => {
    state.seq += 1
    state.updatedAt = Date.now()
    const update: AcpUpdateEvent = {
      sessionId: state.sessionId,
      seq: state.seq,
      text,
      status: state.status,
      pendingApproval: state.pendingApproval
    }
    updateListeners.forEach((listener) => listener(update))
  }

  const pushEntry = (
    state: DesktopAcpSessionState,
    role: RemoteAcpSnapshot['entries'][number]['role'],
    text: string
  ): void => {
    const now = Date.now()
    state.updatedAt = now
    state.entries.push({
      id: randomUUID(),
      role,
      text,
      timestamp: now
    })
    if (state.entries.length > 200) {
      state.entries.splice(0, state.entries.length - 200)
    }
  }

  const handleRunEvent = (state: DesktopAcpSessionState, event: RunEvent): void => {
    const data =
      event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : {}
    if (event.type === 'message.delta' && typeof data.text === 'string') {
      state.assistantText += data.text
      state.status = 'working'
      emitUpdate(state, data.text)
      return
    }
    if (event.type === 'tool.generated' && typeof data.name === 'string') {
      const msg = `\n[tool] ${data.name}\n`
      pushEntry(state, 'tool', `[tool] ${data.name}`)
      emitUpdate(state, msg)
      return
    }
    if (event.type === 'interaction.requested') {
      const interactionId =
        typeof data.interactionId === 'string' ? data.interactionId : `interaction-${event.seq}`
      const { toolName, summary } = summarizeInteraction(data)
      const requestId = `${event.runId}::${interactionId}`
      approvalLookup.set(requestId, {
        acpSessionId: state.sessionId,
        runId: event.runId,
        interactionId,
        workspaceId: event.workspaceId
      })
      state.activeInteractionId = interactionId
      state.status = 'waiting_approval'
      state.pendingApproval = { requestId, toolName, summary }
      pushEntry(state, 'approval', `${toolName}: ${summary}`)
      emitUpdate(state, `\n[approval required] ${toolName}: ${summary}\n`)
      return
    }
    if (event.type === 'interaction.resolved') {
      state.pendingApproval = null
      state.activeInteractionId = null
      state.status = 'working'
      emitUpdate(state, '')
      return
    }
    if (
      event.type === 'run.completed' ||
      event.type === 'run.failed' ||
      event.type === 'run.cancelled' ||
      event.type === 'run.interrupted'
    ) {
      if (state.assistantText) {
        pushEntry(state, 'assistant', state.assistantText)
        state.assistantText = ''
      }
      state.pendingApproval = null
      state.activeInteractionId = null
      state.activeRunId = null
      state.status = event.type === 'run.failed' ? 'error' : 'idle'
      const errorText =
        event.type === 'run.failed' && typeof data.error === 'string'
          ? `\n[error] ${data.error}\n`
          : ''
      if (errorText) pushEntry(state, 'assistant', errorText.trim())
      emitUpdate(state, errorText)
      const closeStream = state.closeStream
      state.closeStream = null
      if (closeStream) void closeStream().catch(() => undefined)
    }
  }

  return {
    listSessions: async (): Promise<RemoteAcpSessionSummary[]> => {
      const merged = new Map<string, RemoteAcpSessionSummary>()
      for (const s of sessions.values()) {
        const lastEntry = [...s.entries].reverse().find((e) => e.role !== 'tool' && e.text.trim())
        const preview = lastEntry ? lastEntry.text.replace(/\s+/g, ' ').trim() : undefined
        merged.set(s.sessionId, {
          sessionId: s.sessionId,
          title: s.title,
          status: s.status,
          updatedAt: s.updatedAt,
          messageCount: s.entries.length,
          preview: preview && preview.length > 80 ? `${preview.slice(0, 77)}...` : preview
        })
      }
      try {
        const dbRows = await listDbSessions(50, 0, 'local-personal')
        for (const row of dbRows) {
          const existing = merged.get(row.id)
          if (!existing || (existing.messageCount === 0 && (row.message_count ?? 0) > 0)) {
            merged.set(row.id, {
              sessionId: row.id,
              title: row.title || '未命名对话',
              status: existing?.status ?? 'idle',
              updatedAt: row.updated_at || existing?.updatedAt || Date.now(),
              messageCount: Math.max(existing?.messageCount ?? 0, row.message_count ?? 0),
              preview: existing?.preview,
              workingFolder: row.working_folder
            })
          }
        }
      } catch {
        // DB unavailable; use in-memory sessions only.
      }
      if (merged.size === 0) {
        const def = getOrCreateSession('default')
        merged.set(def.sessionId, {
          sessionId: def.sessionId,
          title: def.title,
          status: def.status,
          updatedAt: def.updatedAt,
          messageCount: 0
        })
      }
      return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    },
    getSnapshot: async (sessionId) => {
      const state = getOrCreateSession(sessionId || 'default')
      await hydrateFromDb(state)
      return {
        sessionId: state.sessionId,
        title: state.title,
        status: state.status,
        seq: state.seq,
        entries: trimSnapshotEntries(state.entries),
        pendingApproval: state.pendingApproval
      }
    },
    prompt: async (sessionId, text) => {
      const state = getOrCreateSession(sessionId || 'default')
      await hydrateFromDb(state)
      if (!desktopRuntime.isAvailable) {
        throw new Error('Ola desktop runtime is not ready')
      }
      if (state.closeStream) {
        await state.closeStream().catch(() => undefined)
        state.closeStream = null
      }
      const { providerId, modelId } = resolveDefaultLocalModelSource()
      const workingDirectory = await getDefaultCwd()
      const runId = randomUUID()
      state.activeRunId = runId
      state.activeWorkspaceId = 'local-personal'
      state.assistantText = ''
      state.pendingApproval = null
      state.status = 'working'
      pushEntry(state, 'user', text)
      emitUpdate(state, '')

      const history = state.entries
        .slice(0, -1)
        .filter((item) => item.role === 'user' || item.role === 'assistant')
        .slice(-16)
        .map((item) =>
          item.role === 'user'
            ? ({ role: 'user', text: item.text } as const)
            : ({ role: 'assistant', text: item.text, toolCalls: [] } as const)
        )

      await desktopRuntime.request('run.submit', {
        runId,
        requestId: runId,
        traceId: runId,
        taskId: runId,
        workspaceId: 'local-personal',
        sessionId: state.sessionId,
        environmentId: 'local',
        workingDirectory,
        toolNames: [
          'read_file',
          'list_directory',
          'find_files',
          'glob_files',
          'git_status',
          'create_file',
          'write_file',
          'shell_command'
        ],
        prompt: text,
        ...(history.length > 0 ? { history } : {}),
        unattended: false,
        modelSource: { kind: 'local', providerId, modelId }
      })

      if (desktopRuntime.supportsRunStream) {
        const stream = await desktopRuntime.openRunStream({
          workspaceId: 'local-personal',
          runId,
          afterSeq: 0,
          onEvent: (event) => handleRunEvent(state, event),
          onResync: () => {
            void desktopRuntime
              .request<RunSnapshot | null>('run.snapshot', {
                workspaceId: 'local-personal',
                runId,
                afterSeq: 0
              })
              .then((snap) => {
                if (!snap) return
                for (const ev of snap.events) handleRunEvent(state, ev)
              })
              .catch(() => undefined)
          }
        })
        state.closeStream = stream.close
        for (const event of stream.snapshot.events) {
          handleRunEvent(state, event)
        }
      }
      return { sessionId: state.sessionId }
    },
    cancel: async (sessionId) => {
      const state = sessions.get(sessionId || 'default')
      if (!state?.activeRunId) return
      await desktopRuntime.request('run.cancel', {
        workspaceId: state.activeWorkspaceId,
        runId: state.activeRunId
      })
    },
    respond: async (requestId, approved) => {
      const entry = approvalLookup.get(requestId)
      if (!entry) {
        throw new Error(`Approval request not found: ${requestId}`)
      }
      approvalLookup.delete(requestId)
      await desktopRuntime.request('run.interact', {
        workspaceId: entry.workspaceId,
        runId: entry.runId,
        interactionId: entry.interactionId,
        response: { approved }
      })
      const state = sessions.get(entry.acpSessionId)
      if (state) {
        state.pendingApproval = null
        state.activeInteractionId = null
        state.status = 'working'
        emitUpdate(state, '')
      }
    },
    onUpdate: (listener) => {
      updateListeners.add(listener)
      return () => updateListeners.delete(listener)
    }
  }
}
