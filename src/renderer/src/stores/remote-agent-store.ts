import { create } from 'zustand'
import type { RemoteAgentAction } from '../../../shared/remote-agent-protocol'

/**
 * Bounded renderer state for Remote Agent Hub access visibility and revocation (T09).
 * Deliberately separated from signaling/WebRTC/capture stores: holds only
 * Main-authorized connection snapshots and never spawns processes or captures screens.
 */
export interface RemoteAgentConnectionView {
  connectionId: string
  connectionEpoch: string
  peerDeviceId: string
  peerName: string
  permissions: RemoteAgentAction[]
  attachedSessionIds: string[]
  pendingApprovalCount: number
  writeDisabled: boolean
  expiresAt: string
}

interface RemoteAgentStoreState {
  activeConnection: RemoteAgentConnectionView | null
  revoking: boolean
  lastError: string | null
  setActiveConnection: (next: RemoteAgentConnectionView | null) => void
  setWriteDisabledLocal: (disabled: boolean) => void
  setRevoking: (revoking: boolean) => void
  setLastError: (error: string | null) => void
  clear: () => void
}

export const useRemoteAgentStore = create<RemoteAgentStoreState>((set) => ({
  activeConnection: null,
  revoking: false,
  lastError: null,
  setActiveConnection: (next) =>
    set((state) => {
      if (
        next &&
        state.activeConnection &&
        state.activeConnection.connectionId === next.connectionId &&
        state.activeConnection.connectionEpoch !== next.connectionEpoch
      ) {
        // New connectionEpoch replaces stale state cleanly
        return { activeConnection: next, lastError: null }
      }
      return { activeConnection: next, lastError: null }
    }),
  setWriteDisabledLocal: (disabled) =>
    set((state) =>
      state.activeConnection
        ? { activeConnection: { ...state.activeConnection, writeDisabled: disabled } }
        : state
    ),
  setRevoking: (revoking) => set({ revoking }),
  setLastError: (lastError) => set({ lastError }),
  clear: () => set({ activeConnection: null, revoking: false, lastError: null })
}))
