import { create } from 'zustand'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { useRemotePeerStore } from '@renderer/stores/remote-peer-store'

export type RemoteCaptureProbeStatus = 'idle' | 'requesting' | 'capturing' | 'error'
export type RemoteCaptureSource = {
  id: string
  name: string
  displayId: string
  primary: boolean
}

type RemoteCaptureStore = {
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
  loadSources: () => Promise<void>
  selectSource: (sourceId: string) => void
  stop: () => void
  startProbe: () => Promise<void>
  openPrivacySettings: (pane: 'screen' | 'accessibility') => Promise<void>
}

let captureStream: MediaStream | null = null
/**
 * An in-flight startProbe, so concurrent callers share one attempt. Unattended
 * access starts capture on its own AND the inbound offer starts one; without
 * coalescing, the second call's stopStream() tears down the stream the first
 * call just built, and the controller receives an answer with no video track.
 */
let probeInFlight: Promise<void> | null = null

export function getRemoteCaptureStream(): MediaStream | null {
  return captureStream
}

export function getRemoteCaptureDisplayId(): string | null {
  return useRemoteCaptureStore.getState().displayId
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

export const useRemoteCaptureStore = create<RemoteCaptureStore>((set) => ({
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
  loadSources: async () => {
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
  },
  startProbe: () => {
    if (probeInFlight) return probeInFlight
    const attempt = runProbe()
    probeInFlight = attempt.finally(() => {
      if (probeInFlight === attempt) probeInFlight = null
    })
    return probeInFlight
  },
  openPrivacySettings: async (pane) => {
    await ipcClient.invoke(IPC.REMOTE_CAPTURE_OPEN_PRIVACY_SETTINGS, { pane })
  }
}))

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
