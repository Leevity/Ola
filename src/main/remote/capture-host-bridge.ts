import { randomUUID } from 'node:crypto'
import type {
  RemoteCaptureHostCommandEvent,
  RemoteCaptureHostCommandRequest,
  RemoteCaptureHostCommandResult,
  RemoteCaptureHostState
} from '../../shared/remote-control'

const START_COMMAND_TIMEOUT_MS = 30_000
const DEFAULT_COMMAND_TIMEOUT_MS = 10_000

export type RemoteCaptureHostCommandResponse = {
  delegated: boolean
  ok: boolean
  error?: string
}

type PendingCommand = {
  resolve: (result: RemoteCaptureHostCommandResponse) => void
  timer: ReturnType<typeof setTimeout>
}

export function createInitialCaptureHostState(hostAvailable = false): RemoteCaptureHostState {
  return {
    hostAvailable,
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
    inboundPeerDeviceName: null
  }
}

export interface CaptureHostBridgeTransport {
  sendCommandToHost: (hostWebContentsId: number, event: RemoteCaptureHostCommandEvent) => boolean
  broadcastState: (state: RemoteCaptureHostState) => void
}

/**
 * Coordinates the single authoritative screen-capture & inbound-peer host
 * (`RemoteControlHost` in the main window) with secondary windows (such as the
 * detached remote-control window).
 *
 * Because Chromium `MediaStream` instances cannot cross Electron BrowserWindow
 * processes, secondary windows delegate capture actions (`start`, `stop`,
 * `load-sources`, `select-source`, `disconnect-inbound`) through this broker to
 * the host window and receive live serializable state broadcasts in return.
 */
export class RemoteCaptureHostBridge {
  private hostWebContentsId: number | null = null
  private state: RemoteCaptureHostState = createInitialCaptureHostState(false)
  private readonly pendingCommands = new Map<string, PendingCommand>()
  private readonly transport: CaptureHostBridgeTransport

  constructor(transport: CaptureHostBridgeTransport) {
    this.transport = transport
  }

  getHostWebContentsId(): number | null {
    return this.hostWebContentsId
  }

  getState(): RemoteCaptureHostState {
    return { ...this.state, sources: [...this.state.sources] }
  }

  registerHost(webContentsId: number): void {
    if (this.hostWebContentsId !== null && this.hostWebContentsId !== webContentsId) {
      this.failPendingCommands('Remote capture host window was replaced')
    }
    this.hostWebContentsId = webContentsId
    this.state = { ...this.state, hostAvailable: true }
    this.transport.broadcastState(this.getState())
  }

  unregisterHost(webContentsId: number): void {
    if (this.hostWebContentsId !== webContentsId) return
    this.hostWebContentsId = null
    this.failPendingCommands('Remote capture host window closed')
    this.state = createInitialCaptureHostState(false)
    this.transport.broadcastState(this.getState())
  }

  publishState(
    senderWebContentsId: number,
    next: Omit<RemoteCaptureHostState, 'hostAvailable'>
  ): boolean {
    if (this.hostWebContentsId !== senderWebContentsId) return false
    this.state = {
      ...next,
      sources: Array.isArray(next.sources) ? [...next.sources] : [],
      hostAvailable: true
    }
    this.transport.broadcastState(this.getState())
    return true
  }

  dispatchCommand(
    senderWebContentsId: number,
    request: RemoteCaptureHostCommandRequest
  ): Promise<RemoteCaptureHostCommandResponse> {
    if (this.hostWebContentsId === null || this.hostWebContentsId === senderWebContentsId) {
      return Promise.resolve({ delegated: false, ok: false })
    }
    const requestId = randomUUID()
    const event: RemoteCaptureHostCommandEvent = {
      requestId,
      action: request.action,
      ...(request.sourceId !== undefined ? { sourceId: request.sourceId } : {})
    }
    const sent = this.transport.sendCommandToHost(this.hostWebContentsId, event)
    if (!sent) {
      this.unregisterHost(this.hostWebContentsId)
      return Promise.resolve({ delegated: false, ok: false })
    }

    const timeoutMs =
      request.action === 'start' ? START_COMMAND_TIMEOUT_MS : DEFAULT_COMMAND_TIMEOUT_MS

    return new Promise<RemoteCaptureHostCommandResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pendingCommands.delete(requestId)) return
        resolve({
          delegated: true,
          ok: false,
          error: `Remote capture host timed out handling "${request.action}"`
        })
      }, timeoutMs)
      this.pendingCommands.set(requestId, { resolve, timer })
    })
  }

  resolveCommandResult(
    senderWebContentsId: number,
    result: RemoteCaptureHostCommandResult
  ): boolean {
    if (this.hostWebContentsId !== senderWebContentsId) return false
    const pending = this.pendingCommands.get(result.requestId)
    if (!pending) return false
    this.pendingCommands.delete(result.requestId)
    clearTimeout(pending.timer)
    pending.resolve({
      delegated: true,
      ok: result.ok,
      ...(result.error ? { error: result.error } : {})
    })
    return true
  }

  private failPendingCommands(error: string): void {
    for (const [requestId, pending] of this.pendingCommands.entries()) {
      this.pendingCommands.delete(requestId)
      clearTimeout(pending.timer)
      pending.resolve({ delegated: true, ok: false, error })
    }
  }
}
