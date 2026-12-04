import { create } from 'zustand'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import type { AcpSessionEvent, AcpSessionStatus } from '../../../shared/acp/contracts'
import {
  type AcpUiItem,
  projectAcpEvent,
  resetAcpProjectionSession
} from '@renderer/lib/acp/acp-projection'

export interface AcpSessionView {
  id: string
  status: AcpSessionStatus
  items: AcpUiItem[]
  pendingPermission?: Extract<AcpSessionEvent, { type: 'acp:permission_request' }>['request']
}

interface AcpStore {
  sessions: Record<string, AcpSessionView>
  dialogOpen: boolean
  activeSessionId: string
  prefillCwd: string
  setDialogOpen(open: boolean): void
  setActiveSessionId(id: string): void
  openDialogWithCwd(cwd?: string): void
  appendUserMessage(sessionId: string, text: string): void
  applyEvent(event: AcpSessionEvent): void
  registerSession(id: string): void
  removeSession(id: string): void
}

export const useAcpStore = create<AcpStore>((set) => ({
  sessions: {},
  dialogOpen: false,
  activeSessionId: '',
  prefillCwd: '',
  setDialogOpen: (open) => set({ dialogOpen: open }),
  setActiveSessionId: (id) => set({ activeSessionId: id }),
  openDialogWithCwd: (cwd) =>
    set({
      dialogOpen: true,
      activeSessionId: '',
      prefillCwd: cwd ?? ''
    }),
  registerSession: (id) =>
    set((state) => ({
      sessions: { ...state.sessions, [id]: { id, status: 'starting', items: [] } },
      activeSessionId: id
    })),
  removeSession: (id) =>
    set((state) => {
      resetAcpProjectionSession(id)
      const sessions = { ...state.sessions }
      delete sessions[id]
      const nextActive =
        state.activeSessionId === id ? (Object.keys(sessions)[0] ?? '') : state.activeSessionId
      return { sessions, activeSessionId: nextActive }
    }),
  appendUserMessage: (sessionId, text) =>
    set((state) => {
      const current = state.sessions[sessionId]
      if (!current || !text.trim()) return state
      const item: AcpUiItem = {
        kind: 'user',
        id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        text
      }
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: { ...current, items: [...current.items, item] }
        }
      }
    }),
  applyEvent: (event) =>
    set((state) => {
      const current = state.sessions[event.sessionId] ?? {
        id: event.sessionId,
        status: 'starting' as const,
        items: []
      }
      const projected = projectAcpEvent(event)
      let next: AcpSessionView = current
      if (event.type === 'acp:status') {
        next = {
          ...current,
          status: event.status,
          pendingPermission:
            event.status === 'waiting_permission' ? current.pendingPermission : undefined
        }
      } else if (event.type === 'acp:permission_request') {
        next = { ...current, status: 'waiting_permission', pendingPermission: event.request }
      } else if (event.type === 'acp:turn_done') {
        next = { ...current, pendingPermission: undefined }
      }
      if (projected) {
        const index = current.items.findIndex((item) => item.id === projected.id)
        const items = [...current.items]
        if (index < 0) items.push(projected)
        else if (projected.kind === 'text' || projected.kind === 'thought') {
          const previous = items[index]
          items[index] = {
            ...projected,
            text: previous.kind === projected.kind ? previous.text + projected.text : projected.text
          }
        } else items[index] = projected
        next = { ...next, items }
      }
      return { sessions: { ...state.sessions, [event.sessionId]: next } }
    })
}))

let listening = false

export function installAcpEventListener(): () => void {
  if (listening) return () => {}
  listening = true
  const unsubscribe = ipcClient.on(IPC.ACP_EVENT, (raw) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw) || !('sessionId' in raw)) return
    useAcpStore.getState().applyEvent(raw as AcpSessionEvent)
  })
  return () => {
    listening = false
    unsubscribe()
  }
}
