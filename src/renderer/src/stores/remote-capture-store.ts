import { create } from 'zustand'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { useRemotePeerStore } from '@renderer/stores/remote-peer-store'
import type {
  RemoteCaptureHostCommandRequest,
  RemoteCaptureHostState,
  RemoteCaptureProbeStatus,
  RemoteCaptureSource,
  RemoteHostPeerStatus
} from '../../../shared/remote-control'

export type { RemoteCaptureProbeStatus, RemoteCaptureSource }

type HostCommandResponse = {
  delegated: boolean
  ok: boolean
  error?: string
}

type RemoteCaptureStore = {
  hostAvailable: boolean
  status: RemoteCaptureProbeStatus
  error: string | null
  permissionBlocked: 'screen' | 'accessibility' | null
  accessibilityGranted: boolean
  isPackaged: boolean
  label: string | null
  width: number | null
  height: number | null
  startedAt: number | null
  sources: RemoteCaptureSource[]
  selectedSourceId: string | null
  displayId: string | null
  inboundPeerStatus: RemoteHostPeerStatus
  inboundSessionId: string | null
  inboundPeerDeviceName: string | null
  hydrateFromHost: () => Promise<void>
  loadSources: () => Promise<void>
  selectSource: (sourceId: string) => void
  stop: () => void
  startProbe: () => Promise<void>
  disconnectInboundSession: () => Promise<void>
  openPrivacySettings: (pane: 'screen' | 'accessibility') => Promise<void>
}

let captureStream: MediaStream | null = null
/**
 * True only in the renderer hosting `RemoteControlHost` (main window).
 * Secondary windows (such as the detached remote-control window) proxy capture
 * commands to the host so the real Chromium `MediaStream` always lives in the
 * same renderer as the inbound WebRTC peer connection.
 */
let isCaptureHost = false
/**
 * An in-flight startProbe, so concurrent callers share one attempt. Unattended
 * access starts capture on its own AND the inbound offer starts one; without
 * coalescing, the second call's stopStream() tears down the stream the first
 * call just built, and the controller receives an answer with no video track.
 */
let probeInFlight: Promise<void> | null = null

export function setRemoteCaptureHostMode(enabled: boolean): void {
  isCaptureHost = enabled
  useRemoteCaptureStore.setState({ hostAvailable: enabled })
}

export function isRemoteCaptureHostMode(): boolean {
  return isCaptureHost
}

export function getRemoteCaptureStream(): MediaStream | null {
  return captureStream
}

export function getRemoteCaptureDisplayId(): string | null {
  return useRemoteCaptureStore.getState().displayId
}

export function buildRemoteCaptureHostStatePayload(): Omit<
  RemoteCaptureHostState,
  'hostAvailable'
> {
  const capture = useRemoteCaptureStore.getState()
  const peer = useRemotePeerStore.getState()
  const isControlled = peer.role === 'controlled'
  return {
    status: capture.status,
    error: capture.error,
    permissionBlocked: capture.permissionBlocked,
    accessibilityGranted: capture.accessibilityGranted,
    isPackaged: capture.isPackaged,
    label: capture.label,
    width: capture.width,
    height: capture.height,
    startedAt: capture.startedAt,
    sources: capture.sources,
    selectedSourceId: capture.selectedSourceId,
    displayId: capture.displayId,
    inboundPeerStatus: isControlled ? peer.status : 'idle',
    inboundSessionId: isControlled ? peer.sessionId : null,
    inboundPeerDeviceName: isControlled ? peer.peerDeviceName : null
  }
}

function applyMirroredHostState(snapshot: RemoteCaptureHostState): void {
  if (isCaptureHost) return
  useRemoteCaptureStore.setState({
    hostAvailable: snapshot.hostAvailable,
    status: snapshot.status,
    error: snapshot.error,
    permissionBlocked: snapshot.permissionBlocked,
    accessibilityGranted: snapshot.accessibilityGranted,
    isPackaged: snapshot.isPackaged,
    label: snapshot.label,
    width: snapshot.width,
    height: snapshot.height,
    startedAt: snapshot.startedAt,
    sources: Array.isArray(snapshot.sources) ? snapshot.sources : [],
    selectedSourceId: snapshot.selectedSourceId,
    displayId: snapshot.displayId,
    inboundPeerStatus: snapshot.inboundPeerStatus,
    inboundSessionId: snapshot.inboundSessionId,
    inboundPeerDeviceName: snapshot.inboundPeerDeviceName
  })
}

async function sendHostCommand(
  request: RemoteCaptureHostCommandRequest
): Promise<HostCommandResponse> {
  try {
    const result = (await ipcClient.invoke(
      IPC.REMOTE_CAPTURE_HOST_COMMAND,
      request
    )) as HostCommandResponse | null
    if (result && typeof result.delegated === 'boolean') return result
  } catch {
    // Fall back to local execution when the host bridge is unavailable (e.g. unit tests).
  }
  return { delegated: false, ok: false }
}

async function fetchCaptureSources(): Promise<RemoteCaptureSource[]> {
  const result = (await ipcClient.invoke(IPC.REMOTE_CAPTURE_SOURCES)) as {
    sources: RemoteCaptureSource[]
  }
  return result.sources
}

function stopStream(): void {
  captureStream?.getTracks().forEach((track) => track.stop())
  captureStream = null
}

function stopLocalCapture(set: (patch: Partial<RemoteCaptureStore>) => void): void {
  stopStream()
  set({
    status: 'idle',
    error: null,
    permissionBlocked: null,
    label: null,
    width: null,
    height: null,
    startedAt: null,
    displayId: null
  })
}

export const useRemoteCaptureStore = create<RemoteCaptureStore>((set) => ({
  hostAvailable: false,
  status: 'idle',
  error: null,
  permissionBlocked: null,
  accessibilityGranted: true,
  isPackaged: true,
  label: null,
  width: null,
  height: null,
  startedAt: null,
  sources: [],
  selectedSourceId: null,
  displayId: null,
  inboundPeerStatus: 'idle',
  inboundSessionId: null,
  inboundPeerDeviceName: null,
  hydrateFromHost: async () => {
    if (isCaptureHost) return
    try {
      const snapshot = (await ipcClient.invoke(
        IPC.REMOTE_CAPTURE_STATE_GET
      )) as RemoteCaptureHostState | null
      if (snapshot && typeof snapshot === 'object') {
        applyMirroredHostState(snapshot)
      }
    } catch {
      // Ignore when main host bridge is unavailable.
    }
  },
  loadSources: async () => {
    if (!isCaptureHost) {
      const delegated = await sendHostCommand({ action: 'load-sources' })
      if (delegated.delegated) {
        await useRemoteCaptureStore.getState().hydrateFromHost()
        if (!delegated.ok) {
          throw new Error(delegated.error || 'Failed to load capture sources')
        }
        return
      }
    }
    const sources = await fetchCaptureSources()
    const current = useRemoteCaptureStore.getState().selectedSourceId
    const selected =
      sources.find((source) => source.id === current) ??
      sources.find((source) => source.primary) ??
      sources[0] ??
      null
    set({ sources, selectedSourceId: selected?.id ?? null })
  },
  selectSource: (sourceId) => {
    if (!isCaptureHost) {
      void sendHostCommand({ action: 'select-source', sourceId }).then((delegated) => {
        if (delegated.delegated) return
        const state = useRemoteCaptureStore.getState()
        const source = state.sources.find((item) => item.id === sourceId)
        if (source) set({ selectedSourceId: source.id, displayId: source.displayId })
      })
      return
    }
    const state = useRemoteCaptureStore.getState()
    const source = state.sources.find((item) => item.id === sourceId)
    if (!source) return
    set({ selectedSourceId: source.id, displayId: source.displayId })
    if (state.status === 'capturing') {
      const peerState = useRemotePeerStore.getState()
      if (peerState.role === 'controlled' && peerState.sessionId) {
        void ipcClient.invoke(IPC.REMOTE_INPUT_SET_SESSION, {
          sessionId: peerState.sessionId,
          displayId: source.displayId,
          peerDeviceId: peerState.peerDeviceId
        })
      }
    }
  },
  stop: () => {
    if (!isCaptureHost) {
      void sendHostCommand({ action: 'stop' }).then((delegated) => {
        if (!delegated.delegated) stopLocalCapture(set)
      })
      return
    }
    stopLocalCapture(set)
  },
  startProbe: () => {
    if (probeInFlight) return probeInFlight
    const attempt = (async () => {
      if (!isCaptureHost) {
        const delegated = await sendHostCommand({ action: 'start' })
        if (delegated.delegated) {
          await useRemoteCaptureStore.getState().hydrateFromHost()
          if (!delegated.ok) {
            throw new Error(delegated.error || 'Failed to start screen capture')
          }
          return
        }
      }
      await runProbe()
    })()
    probeInFlight = attempt.finally(() => {
      if (probeInFlight === attempt) probeInFlight = null
    })
    return probeInFlight
  },
  disconnectInboundSession: async () => {
    if (!isCaptureHost) {
      const delegated = await sendHostCommand({ action: 'disconnect-inbound' })
      if (delegated.delegated) {
        await useRemoteCaptureStore.getState().hydrateFromHost()
        return
      }
    }
    if (useRemotePeerStore.getState().role === 'controlled') {
      useRemotePeerStore.getState().closeSession()
    }
  },
  openPrivacySettings: async (pane) => {
    await ipcClient.invoke(IPC.REMOTE_CAPTURE_OPEN_PRIVACY_SETTINGS, { pane })
  }
}))

if (
  typeof window !== 'undefined' &&
  typeof (window as { electron?: { ipcRenderer?: { on?: unknown } } }).electron?.ipcRenderer?.on ===
    'function'
) {
  ipcClient.on(IPC.REMOTE_CAPTURE_STATE_CHANGED, (payload) => {
    if (!payload || typeof payload !== 'object') return
    applyMirroredHostState(payload as RemoteCaptureHostState)
  })
}

/**
 * getDisplayMedia is the supported path. Main answers it with the display named
 * here rather than showing a system picker, which is what keeps unattended
 * capture from waiting for someone to choose a screen. The legacy
 * chromeMediaSource call stays as the fallback: it is the path that has shipped,
 * and a renderer whose display-media request goes unanswered must still share.
 */
async function openCaptureStream(source: RemoteCaptureSource): Promise<MediaStream> {
  await ipcClient.invoke(IPC.REMOTE_CAPTURE_SELECT, { displayId: source.displayId })
  if (navigator.mediaDevices.getDisplayMedia) {
    try {
      return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    } catch {
      // The legacy error below is the one worth surfacing: it names the source
      // it actually tried, where getDisplayMedia only reports a bare denial.
    }
  }
  return await navigator.mediaDevices.getUserMedia({
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: source.id
      }
    } as MediaTrackConstraints,
    audio: false
  })
}

async function runProbe(): Promise<void> {
  {
    stopStream()
    useRemoteCaptureStore.setState({
      status: 'requesting',
      error: null,
      permissionBlocked: null,
      label: null,
      width: null,
      height: null,
      startedAt: null
    })
    try {
      const permission = (await ipcClient.invoke(IPC.REMOTE_CAPTURE_PERMISSION)) as {
        status: string
        accessibility?: string
        isPackaged?: boolean
      }
      const isPackaged = permission.isPackaged !== false
      const accessibilityGranted = permission.accessibility !== 'denied'
      useRemoteCaptureStore.setState({ accessibilityGranted, isPackaged })
      if (permission.status === 'denied' || permission.status === 'restricted') {
        // Trigger desktopCapturer once so macOS registers Ola/Electron in the TCC list.
        await fetchCaptureSources().catch(() => undefined)
        useRemoteCaptureStore.setState({ permissionBlocked: 'screen' })
        throw new Error(
          isPackaged
            ? 'Screen Recording permission is required. Enable Ola in System Settings > Privacy & Security > Screen Recording, then restart Ola.'
            : 'Screen Recording permission is required (dev mode: enable Electron / your terminal or IDE in System Settings > Privacy & Security > Screen Recording, then restart).'
        )
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Desktop capture is not available in this renderer')
      }
      const sources = await fetchCaptureSources()
      const current = useRemoteCaptureStore.getState().selectedSourceId
      const source =
        sources.find((item) => item.id === current) ??
        sources.find((item) => item.primary) ??
        sources[0]
      if (!source) throw new Error('No screen capture source is available')
      const stream = await openCaptureStream(source)
      captureStream = stream
      const [track] = stream.getVideoTracks()
      if (!track) throw new Error('No video track was returned')
      const settings = track.getSettings()
      track.onended = () => {
        captureStream = null
        useRemoteCaptureStore.setState({ status: 'idle' })
      }
      useRemoteCaptureStore.setState({
        status: 'capturing',
        error: null,
        label: track.label || 'Screen capture track',
        width: settings.width ?? null,
        height: settings.height ?? null,
        startedAt: Date.now(),
        sources,
        selectedSourceId: source.id,
        displayId: source.displayId
      })
    } catch (error) {
      stopStream()
      useRemoteCaptureStore.setState({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        label: null,
        width: null,
        height: null,
        startedAt: null,
        displayId: null
      })
      throw error
    }
  }
}
