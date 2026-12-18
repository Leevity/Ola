import { useEffect, useRef, useState } from 'react'
import RFB from '@novnc/novnc'
import { useTranslation } from 'react-i18next'
import { Maximize2, Minimize2, Monitor, Power, RefreshCw } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import type { RemoteConnection, RemoteViewerCredential } from '@renderer/lib/remote/remote-types'
import { useRemoteStore } from '@renderer/stores/remote-store'

type ScaleMode = 'contain' | 'fill' | 'original'

export function NoVncViewer({
  sessionId,
  viewerUrl,
  viewerDestination,
  connection,
  onStatusChange,
  onDisconnect,
  onReconnect,
  reconnecting = false
}: {
  sessionId: string
  viewerUrl: string
  viewerDestination?: string | null
  connection?: RemoteConnection
  onStatusChange?: (status: 'connecting' | 'connected' | 'disconnected' | 'error') => void
  onDisconnect?: () => void
  onReconnect?: () => void
  reconnecting?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('layout')
  const targetRef = useRef<HTMLDivElement | null>(null)
  const credentialPromiseRef = useRef<Promise<RemoteViewerCredential | null> | null>(null)
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>(
    'connecting'
  )
  const [authenticating, setAuthenticating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [scaleMode, setScaleMode] = useState<ScaleMode>('contain')
  const [framebufferSize, setFramebufferSize] = useState<{ width: number; height: number } | null>(
    null
  )
  // Live scale mode for the layout closure (avoids stale state) plus a handle so
  // the toolbar can re-apply the layout after a scale change.
  const scaleModeRef = useRef<ScaleMode>('contain')
  const applyLayoutRef = useRef<(() => void) | null>(null)
  scaleModeRef.current = scaleMode

  // Derived VNC tuning, held in a ref so the connect effect reads the latest
  // values without forcing a reconnect when the connection prop identity changes.
  const connectionRef = useRef<RemoteConnection | undefined>(connection)
  connectionRef.current = connection

  useEffect(() => {
    const target = targetRef.current
    if (!target) return undefined

    let disposed = false
    let rfb: RFB | null = null
    let handshakeTimer: number | null = null
    let terminalError = false
    onStatusChange?.('connecting')

    const showFailure = (event?: Event | { detail?: unknown }): void => {
      if (disposed) return
      terminalError = true
      if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
      setAuthenticating(false)
      setStatus('error')
      onStatusChange?.('error')
      const detail =
        event && typeof event === 'object' && 'detail' in event ? String(event.detail ?? '') : ''
      setError(t('remote.noVncSecurityFailure', { detail }))
    }

    const connect = async (): Promise<void> => {
      credentialPromiseRef.current ??= useRemoteStore.getState().claimViewerCredential(sessionId)
      const credential = await credentialPromiseRef.current
      if (disposed) return

      setAuthenticating(true)
      target.style.display = 'flex'
      target.style.flexDirection = 'column'
      target.style.position = 'relative'
      target.style.width = '100%'
      target.style.height = '100%'
      rfb = new RFB(target, viewerUrl, { shared: true })
      rfb.scaleViewport = true
      // macOS Screen Sharing commonly implements RFB framebuffer updates but not
      // the ExtendedDesktopSize resize request used by noVNC.
      rfb.resizeSession = false
      rfb.background = '#000000'
      const cfg = connectionRef.current?.vnc
      const rawQ = cfg?.quality ?? 6
      rfb.qualityLevel = Math.min(9, Math.max(0, rawQ))
      rfb.compressionLevel = cfg?.encoding === 'raw' ? 0 : 7
      rfb.viewOnly = Boolean(cfg?.viewOnly)

      const credentialsRequired = (): void => {
        if (!credential?.password) {
          terminalError = true
          if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
          setAuthenticating(false)
          setStatus('error')
          onStatusChange?.('error')
          setError(t('remote.noVncCredentialsRequired'))
          rfb?.disconnect()
          return
        }
        setAuthenticating(true)
        rfb?.sendCredentials({
          username: credential.username || undefined,
          password: credential.password
        })
      }
      const applyCanvasLayout = (): void => {
        const screen = target.firstElementChild as HTMLElement | null
        const canvas = screen?.querySelector('canvas') as HTMLCanvasElement | null
        if (!screen || !canvas) return
        screen.style.position = 'static'
        screen.style.width = '100%'
        screen.style.height = '100%'
        screen.style.minWidth = '1px'
        screen.style.minHeight = '1px'
        screen.style.display = 'flex'
        screen.style.alignItems = 'center'
        screen.style.justifyContent = 'center'
        const mode = scaleModeRef.current
        if (mode === 'fill') {
          canvas.style.width = '100%'
          canvas.style.height = '100%'
          canvas.style.maxWidth = 'none'
          canvas.style.maxHeight = 'none'
          canvas.style.minWidth = '0'
          canvas.style.minHeight = '0'
          canvas.style.objectFit = 'fill'
        } else if (mode === 'original') {
          canvas.style.width = 'auto'
          canvas.style.height = 'auto'
          canvas.style.maxWidth = 'none'
          canvas.style.maxHeight = 'none'
          canvas.style.minWidth = '0'
          canvas.style.minHeight = '0'
          canvas.style.objectFit = 'none'
        } else {
          canvas.style.width = 'auto'
          canvas.style.height = 'auto'
          canvas.style.maxWidth = '100%'
          canvas.style.maxHeight = '100%'
          canvas.style.minWidth = '0'
          canvas.style.minHeight = '0'
          canvas.style.objectFit = 'contain'
        }
      }
      applyLayoutRef.current = applyCanvasLayout
      const connected = (): void => {
        if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
        applyCanvasLayout()
        window.requestAnimationFrame(() => {
          if (disposed) return
          applyCanvasLayout()
        })
        const screen = target.firstElementChild as HTMLElement | null
        const canvas = screen?.querySelector('canvas') as HTMLCanvasElement | null
        if (canvas?.width && canvas?.height) {
          setFramebufferSize({ width: canvas.width, height: canvas.height })
        }
        setAuthenticating(false)
        setStatus('connected')
        onStatusChange?.('connected')
      }
      const disconnected = (): void => {
        if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
        if (terminalError) return
        setAuthenticating(false)
        setStatus('disconnected')
        onStatusChange?.('disconnected')
      }
      rfb.addEventListener('credentialsrequired', credentialsRequired)
      rfb.addEventListener('connect', connected)
      rfb.addEventListener('disconnect', disconnected)
      const serverInit = (): void => {
        const screen = target.firstElementChild as HTMLElement | null
        const canvas = screen?.querySelector('canvas')
        if (canvas?.width && canvas?.height) {
          setFramebufferSize({ width: canvas.width, height: canvas.height })
        }
      }
      rfb.addEventListener('desktopname', serverInit)
      rfb.addEventListener('securityfailure', showFailure)
      rfb.addEventListener('error', showFailure)
      const XK_CAPS_LOCK = 0xffe5
      const syncCapsLock = (event: KeyboardEvent): void => {
        if (!rfb) return
        const capslock = event.getModifierState('CapsLock')
        if (capslock === syncCapsLock.last) return
        syncCapsLock.last = capslock
        rfb.sendKey(XK_CAPS_LOCK, 'CapsLock', true)
        window.setTimeout(() => {
          rfb?.sendKey(XK_CAPS_LOCK, 'CapsLock', false)
        }, 30)
      }
      syncCapsLock.last = false
      const handleCapsLockEvent = (event: KeyboardEvent): void => {
        syncCapsLock(event)
      }
      target.addEventListener('keydown', handleCapsLockEvent, true)
      target.addEventListener('keyup', handleCapsLockEvent, true)
      target.focus({ preventScroll: true })
      target.querySelector('canvas')?.focus({ preventScroll: true })
      handshakeTimer = window.setTimeout(() => {
        if (disposed || terminalError) return
        terminalError = true
        setAuthenticating(false)
        setStatus('error')
        onStatusChange?.('error')
        setError(t('remote.noVncConnectionTimeout'))
        rfb?.disconnect()
      }, 12_000)
      rfb.focus()

      const cleanup = (): void => {
        applyLayoutRef.current = null
        target.removeEventListener('keydown', handleCapsLockEvent, true)
        target.removeEventListener('keyup', handleCapsLockEvent, true)
        rfb?.removeEventListener('credentialsrequired', credentialsRequired)
        rfb?.removeEventListener('connect', connected)
        rfb?.removeEventListener('disconnect', disconnected)
        rfb?.removeEventListener('desktopname', serverInit)
        rfb?.removeEventListener('securityfailure', showFailure)
        rfb?.removeEventListener('error', showFailure)
      }
      cleanupRef.current = cleanup
    }

    const cleanupRef = { current: (): void => undefined }
    void connect().catch(showFailure)
    return () => {
      disposed = true
      if (handshakeTimer !== null) window.clearTimeout(handshakeTimer)
      cleanupRef.current()
      rfb?.disconnect()
    }
  }, [onStatusChange, sessionId, t, viewerUrl])

  const cycleScaleMode = (): void => {
    setScaleMode((current) => {
      const next: ScaleMode =
        current === 'contain' ? 'fill' : current === 'fill' ? 'original' : 'contain'
      scaleModeRef.current = next
      applyLayoutRef.current?.()
      return next
    })
  }

  const scaleLabel =
    scaleMode === 'fill'
      ? t('remote.scaleFill')
      : scaleMode === 'original'
        ? t('remote.scaleOriginal')
        : t('remote.scaleFit')

  const canReconnect = Boolean(onReconnect) && (status === 'disconnected' || status === 'error')
  const statusLabel =
    status === 'connecting' && authenticating
      ? t('remote.vncAuthenticating')
      : t(`remote.status${status.charAt(0).toUpperCase()}${status.slice(1)}`)

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[color:var(--remote-surface)]">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[color:var(--border)] bg-[color:var(--remote-panel)] px-4 py-2 text-xs text-[color:var(--foreground)]">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`size-2 shrink-0 rounded-full ${
              status === 'connected'
                ? 'bg-emerald-400'
                : status === 'error'
                  ? 'bg-red-400'
                  : status === 'disconnected'
                    ? 'bg-muted-foreground/50'
                    : 'animate-pulse bg-amber-400'
            }`}
          />
          <span className="truncate text-sm font-medium">
            {connection?.name ?? viewerDestination ?? t('remote.embeddedNoVnc')}
          </span>
          {connection?.name && viewerDestination ? (
            <span className="hidden truncate font-mono text-[11px] text-[color:var(--muted-foreground)] md:inline">
              {viewerDestination}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {framebufferSize ? (
            <span className="hidden font-mono text-[11px] text-[color:var(--muted-foreground)] sm:inline">
              {framebufferSize.width} × {framebufferSize.height}
            </span>
          ) : null}
          <button
            type="button"
            onClick={cycleScaleMode}
            className="flex items-center gap-1 rounded border border-[color:var(--remote-border)] bg-[color:var(--secondary)] px-2 py-1 text-[11px] text-[color:var(--foreground)] transition-colors hover:bg-[color:var(--accent)]"
            title={t('remote.cycleScaleMode')}
          >
            {scaleMode === 'original' ? (
              <Maximize2 className="size-3" />
            ) : scaleMode === 'fill' ? (
              <Minimize2 className="size-3" />
            ) : (
              <Monitor className="size-3" />
            )}
            <span>{scaleLabel}</span>
          </button>
          <span className="text-[color:var(--muted-foreground)]">{statusLabel}</span>
          {canReconnect ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={reconnecting}
              onClick={onReconnect}
            >
              <RefreshCw className={`mr-1.5 size-3 ${reconnecting ? 'animate-spin' : ''}`} />
              {reconnecting ? t('remote.connecting') : t('remote.reconnect')}
            </Button>
          ) : null}
          {onDisconnect ? (
            <Button
              size="sm"
              variant="secondary"
              className="h-7 px-2.5 text-xs"
              onClick={onDisconnect}
            >
              <Power className="mr-1.5 size-3" />
              {t('remote.disconnectSignaling')}
            </Button>
          ) : null}
        </div>
      </div>
      {error ? (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-destructive/15 px-4 py-2.5 text-xs text-[color:var(--foreground)]">
          <span>{error}</span>
          {onReconnect ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              disabled={reconnecting}
              onClick={onReconnect}
            >
              <RefreshCw className={`mr-1.5 size-3 ${reconnecting ? 'animate-spin' : ''}`} />
              {reconnecting ? t('remote.connecting') : t('remote.reconnect')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div ref={targetRef} className="flex min-h-0 min-w-0 flex-1 overflow-hidden" />
    </div>
  )
}
