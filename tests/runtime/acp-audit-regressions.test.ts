import { describe, expect, it } from 'vitest'
import { IPC } from '../../src/shared/ipc/contract'
import {
  shouldUseMessagePackEvent,
  shouldUseMessagePackInvoke
} from '../../src/renderer/src/lib/ipc/messagepack-channel-routing'
import { useAcpStore } from '../../src/renderer/src/stores/acp-store'

describe('ACP MessagePack routing and store regressions', () => {
  it('routes all ACP invoke channels and event channel through MessagePack', () => {
    for (const channel of [
      IPC.ACP_CATALOG_LIST,
      IPC.ACP_CATALOG_RESCAN,
      IPC.ACP_SESSION_CREATE,
      IPC.ACP_SESSION_PROMPT,
      IPC.ACP_SESSION_CANCEL,
      IPC.ACP_SESSION_CLOSE,
      IPC.ACP_PERMISSION_RESPOND
    ]) {
      expect(shouldUseMessagePackInvoke(channel, 1)).toBe(true)
    }
    expect(shouldUseMessagePackEvent(IPC.ACP_EVENT)).toBe(true)
  })

  it('clears pendingPermission when status leaves waiting_permission', () => {
    const sessionId = 'acp-regression-1'
    const store = useAcpStore.getState()
    store.registerSession(sessionId)

    store.applyEvent({
      type: 'acp:permission_request',
      sessionId,
      request: {
        requestId: 'req-1',
        sessionId,
        toolName: 'bash',
        title: 'Run command',
        options: [{ optionId: 'opt-1', label: 'Allow', kind: 'allow_once' }]
      }
    })
    expect(useAcpStore.getState().sessions[sessionId]?.pendingPermission?.requestId).toBe('req-1')

    store.applyEvent({ type: 'acp:status', sessionId, status: 'waiting_permission' })
    expect(useAcpStore.getState().sessions[sessionId]?.pendingPermission?.requestId).toBe('req-1')

    store.applyEvent({ type: 'acp:status', sessionId, status: 'running' })
    expect(useAcpStore.getState().sessions[sessionId]?.pendingPermission).toBeUndefined()

    store.removeSession(sessionId)
  })

  it('tracks dialog state, prefillCwd, and activeSessionId across multi-session lifecycle', () => {
    const store = useAcpStore.getState()
    store.openDialogWithCwd('/tmp/worktree-a')
    expect(useAcpStore.getState().dialogOpen).toBe(true)
    expect(useAcpStore.getState().prefillCwd).toBe('/tmp/worktree-a')

    store.registerSession('sess-1')
    store.registerSession('sess-2')
    expect(useAcpStore.getState().activeSessionId).toBe('sess-2')

    store.removeSession('sess-2')
    expect(useAcpStore.getState().activeSessionId).toBe('sess-1')

    store.removeSession('sess-1')
    store.setDialogOpen(false)
    expect(useAcpStore.getState().activeSessionId).toBe('')
    expect(useAcpStore.getState().dialogOpen).toBe(false)
  })
})
