import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Laptop,
  Maximize2,
  Minimize2,
  Monitor,
  Power,
  RefreshCw,
  ShieldCheck
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import { useRemoteSignalingStore } from '@renderer/stores/remote-signaling-store'
import { useRemotePeerStore } from '@renderer/stores/remote-peer-store'
import { useRemoteControllerInput } from '@renderer/hooks/use-remote-controller-input'
import { useRemoteCaptureStore } from '@renderer/stores/remote-capture-store'
import type { RemoteAccessMode } from '../../../../shared/remote-control'
import { RemoteCaptureBanner } from './RemoteCaptureBanner'
import { RemoteE2ePeersCard } from './RemoteE2ePeersCard'

type StageScaleMode = 'contain' | 'fill'

export function ManagedAccountWorkspace(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const account = useRemoteAccountStore((state) => state.account)
  const device = useRemoteAccountStore((state) => state.device)
  const apiBaseUrl = useRemoteAccountStore((state) => state.apiBaseUrl)
  const setApiBaseUrl = useRemoteAccountStore((state) => state.setApiBaseUrl)
  const login = useRemoteAccountStore((state) => state.login)
  const register = useRemoteAccountStore((state) => state.register)
  const logout = useRemoteAccountStore((state) => state.logout)
  const registerDevice = useRemoteAccountStore((state) => state.registerDevice)
  const devices = useRemoteAccountStore((state) => state.devices)
  const loadDevices = useRemoteAccountStore((state) => state.loadDevices)
  const allowRemoteControl = useRemoteAccountStore((state) => state.allowRemoteControl)
  const remoteAccessMode = useRemoteAccountStore((state) => state.remoteAccessMode)
  const remoteAccessSupported = useRemoteAccountStore((state) => state.remoteAccessSupported)
  const setRemoteAccessMode = useRemoteAccountStore((state) => state.setRemoteAccessMode)
  const refreshRemoteAccess = useRemoteAccountStore((state) => state.refreshRemoteAccess)
  const issueDeviceSignalToken = useRemoteAccountStore((state) => state.issueDeviceSignalToken)
  const autoResolvePairing = useRemoteAccountStore((state) => state.autoResolvePairing)
  const connectSignaling = useRemoteSignalingStore((state) => state.connect)
  const startControllerSession = useRemotePeerStore((state) => state.startControllerSession)
  const remoteStream = useRemotePeerStore((state) => state.remoteStream)
  const peerStatus = useRemotePeerStore((state) => state.status)
  const peerRole = useRemotePeerStore((state) => state.role)
  const sendRemoteInput = useRemotePeerStore((state) => state.sendInput)
  const closePeerSession = useRemotePeerStore((state) => state.closeSession)
  const captureStatus = useRemoteCaptureStore((state) => state.status)
  const inboundPeerStatus = useRemoteCaptureStore((state) => state.inboundPeerStatus)
  const hydrateCaptureFromHost = useRemoteCaptureStore((state) => state.hydrateFromHost)
  const startCapture = useRemoteCaptureStore((state) => state.startProbe)
  const stopCapture = useRemoteCaptureStore((state) => state.stop)
  const disconnectInboundSession = useRemoteCaptureStore((state) => state.disconnectInboundSession)
  const loading = useRemoteAccountStore((state) => state.loading)
  const [registerMode, setRegisterMode] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [deviceName, setDeviceName] = useState(t('remote.defaultDeviceName'))
  const [error, setError] = useState('')
  const [connectingDeviceId, setConnectingDeviceId] = useState<string | null>(null)
  const [activeTargetDeviceName, setActiveTargetDeviceName] = useState('')
  const [refreshingDevices, setRefreshingDevices] = useState(false)
  const [permissionLoading, setPermissionLoading] = useState(false)
  const [pendingUnattended, setPendingUnattended] = useState(false)
  const [unattendedConfirm, setUnattendedConfirm] = useState('')
  const [stageMinimized, setStageMinimized] = useState(false)
  const [stageScaleMode, setStageScaleMode] = useState<StageScaleMode>('contain')
  const [stageFullscreen, setStageFullscreen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [endpointDraft, setEndpointDraft] = useState(apiBaseUrl)
  const stageRef = useRef<HTMLDivElement>(null)
  const remoteVideoRef = useRef<HTMLVideoElement>(null)
  const wasCapturingRef = useRef(false)
  const [controlInputError, setControlInputError] = useState('')

  const showRemoteStage = Boolean(remoteStream) && !stageMinimized
  // Input is only forwarded while this machine is the controller of a live
  // session and the remote stage is actively shown.
  const controllerInputEnabled =
    showRemoteStage &&
    peerRole === 'controller' &&
    peerStatus === 'connected' &&
    Boolean(remoteStream)

  useRemoteControllerInput({
    videoRef: remoteVideoRef,
    enabled: controllerInputEnabled,
    scaleMode: stageScaleMode,
    sendInput: sendRemoteInput,
    onError: setControlInputError
  })

  useEffect(() => {
    setEndpointDraft(apiBaseUrl)
  }, [apiBaseUrl])

  useEffect(() => {
    if (!remoteStream) {
      setStageMinimized(false)
      setControlInputError('')
    }
  }, [remoteStream])

  useEffect(() => {
    const onFullscreenChange = (): void => {
      setStageFullscreen(
        Boolean(stageRef.current && document.fullscreenElement === stageRef.current)
      )
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  useEffect(() => {
    void hydrateCaptureFromHost().catch(() => undefined)
  }, [hydrateCaptureFromHost])

  useEffect(() => {
    if (account && device) void loadDevices().catch(() => undefined)
  }, [account, device, loadDevices])

  // The durable permission may have been changed from another device or the
  // console; read it when the page opens instead of trusting the last snapshot.
  useEffect(() => {
    if (!device) return
    void refreshRemoteAccess().catch(() => undefined)
  }, [device, refreshRemoteAccess])

  // Signalling and the incoming-offer listener live in RemoteControlHost at the
  // app root: a control session must be accepted even when this page is closed.
  // Unattended access has to keep the capture stream alive on its own: there is
  // nobody at the machine to click "share screen". Attended access withdraws
  // permission if an active share stream stops (e.g., via the OS stop banner).
  useEffect(() => {
    if (captureStatus === 'capturing') {
      wasCapturingRef.current = true
      return
    }
    if (remoteAccessMode === 'none') {
      wasCapturingRef.current = false
      return
    }
    if (captureStatus === 'requesting') return
    if (remoteAccessMode === 'unattended') {
      void startCapture().catch(() => undefined)
      return
    }
    if (wasCapturingRef.current) {
      wasCapturingRef.current = false
      void setRemoteAccessMode('none').catch((reason) => {
        setError(reason instanceof Error ? reason.message : String(reason))
      })
    }
  }, [remoteAccessMode, captureStatus, setRemoteAccessMode, startCapture])

  // Attended access is hosted by RemoteControlHost at the app root (with its
  // persistent revoke banner and OS screen-share lifecycle watcher), so closing
  // the detached remote window or switching tabs keeps an active session alive.
  useEffect(() => {
    if (showRemoteStage && remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream
    }
  }, [remoteStream, showRemoteStage])

  const submit = async (): Promise<void> => {
    setError('')
    try {
      if (registerMode) await register(email, password)
      else await login(email, password)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const refreshDevices = async (): Promise<void> => {
    setRefreshingDevices(true)
    setError('')
    try {
      await loadDevices()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setRefreshingDevices(false)
    }
  }

  const updateRemotePermission = async (mode: RemoteAccessMode): Promise<void> => {
    setError('')
    if (mode === 'unattended' && remoteAccessMode !== 'unattended') {
      // Unattended silently approves tool approvals, so the intent has to be
      // typed out rather than toggled by accident.
      setPendingUnattended(true)
      setUnattendedConfirm('')
      return
    }
    setPendingUnattended(false)
    setPermissionLoading(true)
    try {
      if (mode === 'attended' && captureStatus !== 'capturing' && captureStatus !== 'requesting') {
        await startCapture()
      }
      await setRemoteAccessMode(mode)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPermissionLoading(false)
    }
  }

  const confirmUnattended = async (): Promise<void> => {
    if (!device || unattendedConfirm.trim() !== device.deviceName) return
    setPermissionLoading(true)
    setError('')
    try {
      await setRemoteAccessMode('unattended', unattendedConfirm.trim())
      setPendingUnattended(false)
      setUnattendedConfirm('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPermissionLoading(false)
    }
  }

  const stopScreenSharing = async (): Promise<void> => {
    if (allowRemoteControl) {
      setPermissionLoading(true)
      try {
        // Without a capture stream a controlled device cannot render anything,
        // so stopping the share also withdraws the permission instead of
        // leaving a door open that leads nowhere.
        await setRemoteAccessMode('none')
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        setPermissionLoading(false)
      }
    }
    stopCapture()
  }

  const connectSameAccountDevice = async (
    targetDeviceId: string,
    targetDeviceName: string
  ): Promise<void> => {
    setConnectingDeviceId(targetDeviceId)
    setError('')
    try {
      const signalToken = await issueDeviceSignalToken()
      await connectSignaling(signalToken)
      const authorization = await autoResolvePairing(targetDeviceId)
      setActiveTargetDeviceName(targetDeviceName)
      setStageMinimized(false)
      await startControllerSession(
        targetDeviceId,
        { sessionId: authorization.sessionId, ticket: authorization.sessionTicket },
        authorization.iceServers
      )
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setConnectingDeviceId(null)
    }
  }

  const toggleStageFullscreen = async (): Promise<void> => {
    if (!stageRef.current) return
    if (document.fullscreenElement === stageRef.current) {
      await document.exitFullscreen()
    } else {
      await stageRef.current.requestFullscreen()
    }
  }

  const saveServiceEndpoint = (): void => {
    const trimmed = endpointDraft.trim()
    if (!trimmed || trimmed === apiBaseUrl) return
    setApiBaseUrl(trimmed)
    toast.success(t('remote.serviceEndpointSaved'))
  }

  const resetServiceEndpoint = (): void => {
    setApiBaseUrl('')
    toast.success(t('remote.serviceEndpointSaved'))
  }

  const otherDevices = devices.filter((item) => item.id !== device?.id)
  const hasOutboundPeer = peerRole === 'controller' && peerStatus !== 'idle'
  const hasActiveInboundPeer =
    inboundPeerStatus !== 'idle' &&
    inboundPeerStatus !== 'listening' &&
    inboundPeerStatus !== 'closed'
  const displayedPeerStatus = hasOutboundPeer
    ? peerStatus
    : hasActiveInboundPeer
      ? inboundPeerStatus
      : peerStatus
  const canDisconnectSession =
    (peerStatus !== 'idle' && peerStatus !== 'closed') ||
    inboundPeerStatus === 'connecting' ||
    inboundPeerStatus === 'connected'

  const handleDisconnectSession = (): void => {
    if (document.fullscreenElement === stageRef.current) {
      void document.exitFullscreen().catch(() => undefined)
    }
    if (peerStatus !== 'idle' && peerStatus !== 'closed') {
      closePeerSession()
      return
    }
    void disconnectInboundSession().catch(() => undefined)
  }

  const targetDisplayName = activeTargetDeviceName || t('remote.managedDevices')

  if (showRemoteStage && remoteStream) {
    return (
      <div
        ref={stageRef}
        className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[color:var(--remote-canvas)]"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[color:var(--border)] bg-[color:var(--remote-panel)] px-4 py-2 text-[color:var(--foreground)]">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => {
                if (document.fullscreenElement === stageRef.current) {
                  void document.exitFullscreen().catch(() => undefined)
                }
                setStageMinimized(true)
              }}
            >
              <ArrowLeft className="mr-1.5 size-3.5" />
              {t('remote.backToDeviceList')}
            </Button>
            <span className="h-4 w-px bg-border" />
            <span
              className={`size-2 shrink-0 rounded-full ${
                peerStatus === 'connected' ? 'bg-emerald-500' : 'animate-pulse bg-amber-500'
              }`}
            />
            <span className="truncate text-sm font-medium">{targetDisplayName}</span>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              {t(
                `remote.status${displayedPeerStatus.charAt(0).toUpperCase()}${displayedPeerStatus.slice(1)}`
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              title={t('remote.cycleScaleMode')}
              onClick={() =>
                setStageScaleMode((current) => (current === 'contain' ? 'fill' : 'contain'))
              }
            >
              <Monitor className="mr-1.5 size-3.5" />
              {stageScaleMode === 'fill' ? t('remote.scaleFill') : t('remote.scaleFit')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              title={stageFullscreen ? t('remote.exitFullscreen') : t('remote.enterFullscreen')}
              aria-label={
                stageFullscreen ? t('remote.exitFullscreen') : t('remote.enterFullscreen')
              }
              onClick={() => void toggleStageFullscreen()}
            >
              {stageFullscreen ? (
                <Minimize2 className="size-3.5" />
              ) : (
                <Maximize2 className="size-3.5" />
              )}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              className="h-7 px-2.5 text-xs"
              onClick={handleDisconnectSession}
            >
              <Power className="mr-1.5 size-3.5" />
              {t('remote.disconnectSession')}
            </Button>
          </div>
        </div>
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black overscroll-none">
          <video
            ref={remoteVideoRef}
            className={`h-full w-full bg-black outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
              stageScaleMode === 'fill' ? 'object-fill' : 'object-contain'
            }`}
            autoPlay
            playsInline
            tabIndex={controllerInputEnabled ? 0 : -1}
            srcObject={remoteStream as never}
          />
        </div>
        {controlInputError ? (
          <div className="shrink-0 border-t border-destructive/30 bg-destructive/10 px-4 py-1.5 text-xs text-destructive">
            {controlInputError}
          </div>
        ) : controllerInputEnabled ? (
          <div className="shrink-0 border-t border-[color:var(--border)] bg-[color:var(--remote-panel)] px-4 py-1.5 text-xs text-muted-foreground">
            {t('remote.controlInputHint')}
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-10 py-10">
      <div className="mx-auto w-full max-w-2xl">
        <div className="flex items-center gap-2 text-sm font-semibold text-primary">
          <ShieldCheck className="size-4" /> {t('remote.olaAccountTitle')}
        </div>
        <h2 className="mt-4 text-lg font-semibold">{t('remote.olaAccountTitle')}</h2>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground">
          {t('remote.olaAccountDescription')}
        </p>

        {remoteStream && stageMinimized ? (
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2.5 text-sm font-medium">
              <span className="size-2 shrink-0 rounded-full bg-emerald-500" />
              <span className="truncate">
                {t('remote.liveSessionBanner', { name: targetDisplayName })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={() => setStageMinimized(false)}>
                <Maximize2 className="mr-1.5 size-3.5" />
                {t('remote.returnToRemoteSession')}
              </Button>
              <Button size="sm" variant="outline" onClick={handleDisconnectSession}>
                {t('remote.disconnectSession')}
              </Button>
            </div>
          </div>
        ) : null}

        {account ? (
          <div className="mt-6 space-y-4 rounded-xl border p-5">
            {error ? (
              <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
                {error}
              </p>
            ) : null}
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium">
                  {t('remote.accountLoggedIn', { email: account.email })}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {device
                    ? `${t('remote.currentDevice')}: ${device.deviceName}`
                    : t('remote.signalingRequiresDevice')}
                </p>
              </div>
              <Button size="sm" variant="outline" onClick={logout}>
                {t('remote.logout')}
              </Button>
            </div>

            {!device ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!loading && deviceName.trim()) void registerDevice(deviceName)
                }}
              >
                <label className="min-w-[240px] flex-1 text-sm font-medium">
                  {t('remote.deviceNamePlaceholder')}
                  <Input
                    className="mt-2"
                    value={deviceName}
                    onChange={(event) => setDeviceName(event.target.value)}
                  />
                </label>
                <Button type="submit" disabled={loading || !deviceName.trim()}>
                  {t('remote.registerDevice')}
                </Button>
              </form>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2.5 text-xs">
                  <span>
                    {t('remote.connectionStatus', {
                      status: t(
                        `remote.status${displayedPeerStatus.charAt(0).toUpperCase()}${displayedPeerStatus.slice(1)}`
                      )
                    })}
                  </span>
                  {canDisconnectSession ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs"
                      onClick={handleDisconnectSession}
                    >
                      {t('remote.disconnectSession')}
                    </Button>
                  ) : null}
                </div>

                <div className="rounded-xl border p-4">
                  <div className="text-xs">
                    <p className="text-sm font-medium">{t('remote.accessModeTitle')}</p>
                    <p className="mt-1 text-muted-foreground">
                      {remoteAccessSupported
                        ? t(
                            remoteAccessMode === 'unattended'
                              ? 'remote.accessModeUnattendedHint'
                              : remoteAccessMode === 'attended'
                                ? 'remote.accessModeAttendedHint'
                                : 'remote.accessModeNoneHint'
                          )
                        : t('remote.accessModeUnsupported')}
                    </p>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant={remoteAccessMode === 'none' ? 'secondary' : 'outline'}
                      disabled={permissionLoading || remoteAccessMode === 'none'}
                      onClick={() => void updateRemotePermission('none')}
                    >
                      {t('remote.accessModeNone')}
                    </Button>
                    <Button
                      size="sm"
                      variant={remoteAccessMode === 'attended' ? 'secondary' : 'outline'}
                      disabled={permissionLoading || remoteAccessMode === 'attended'}
                      onClick={() => void updateRemotePermission('attended')}
                    >
                      {t('remote.accessModeAttended')}
                    </Button>
                    <Button
                      size="sm"
                      variant={remoteAccessMode === 'unattended' ? 'secondary' : 'outline'}
                      disabled={permissionLoading || remoteAccessMode === 'unattended'}
                      onClick={() => void updateRemotePermission('unattended')}
                    >
                      {t('remote.accessModeUnattended')}
                    </Button>
                  </div>
                  {pendingUnattended && (
                    <div className="mt-3 space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                      <p className="text-xs text-destructive">{t('remote.unattendedConsent')}</p>
                      <Input
                        value={unattendedConfirm}
                        placeholder={device.deviceName}
                        onChange={(event) => setUnattendedConfirm(event.target.value)}
                      />
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={
                            permissionLoading || unattendedConfirm.trim() !== device.deviceName
                          }
                          onClick={() => void confirmUnattended()}
                        >
                          {t('remote.unattendedConfirm')}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setPendingUnattended(false)
                            setUnattendedConfirm('')
                          }}
                        >
                          {t('remote.unattendedCancel')}
                        </Button>
                      </div>
                    </div>
                  )}
                  {remoteAccessMode !== 'none' && captureStatus !== 'capturing' && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t('remote.controlPermissionRequiresCapture')}
                    </p>
                  )}
                  <RemoteCaptureBanner embedded onStopScreenSharing={stopScreenSharing} />
                </div>

                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold">{t('remote.sameAccountDevices')}</p>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      disabled={refreshingDevices}
                      onClick={() => void refreshDevices()}
                    >
                      <RefreshCw
                        className={`mr-1.5 size-3.5 ${refreshingDevices ? 'animate-spin' : ''}`}
                      />
                      {t('action.refresh', { ns: 'common' })}
                    </Button>
                  </div>
                  {otherDevices.length === 0 ? (
                    <div className="rounded-xl border border-dashed px-4 py-6 text-center">
                      <Laptop className="mx-auto size-6 text-muted-foreground/60" />
                      <p className="mt-2.5 text-sm font-medium">
                        {t('remote.noSameAccountDevices')}
                      </p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        {t('remote.noSameAccountDevicesHint')}
                      </p>
                    </div>
                  ) : (
                    otherDevices.map((item) => (
                      <div key={item.id} className="flex items-center gap-3 rounded-lg border p-3">
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            item.isOnline ? 'bg-emerald-500' : 'bg-muted-foreground/40'
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate text-sm">{item.deviceName}</span>
                        <span className="text-xs text-muted-foreground">
                          {item.isOnline ? t('remote.online') : t('remote.offline')}
                        </span>
                        <Button
                          size="sm"
                          disabled={!item.isOnline || connectingDeviceId === item.id}
                          onClick={() => void connectSameAccountDevice(item.id, item.deviceName)}
                        >
                          {connectingDeviceId === item.id
                            ? t('remote.connecting')
                            : t('remote.connectWithoutPassword')}
                        </Button>
                      </div>
                    ))
                  )}
                </div>

                <RemoteE2ePeersCard />
              </>
            )}
          </div>
        ) : (
          <form
            className="mt-6 space-y-4 rounded-xl border p-5"
            onSubmit={(event) => {
              event.preventDefault()
              if (!loading && email && password) void submit()
            }}
          >
            <label className="block text-sm font-medium">
              {t('remote.emailPlaceholder')}
              <Input
                className="mt-2"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="block text-sm font-medium">
              {t('remote.passwordPlaceholder')}
              <Input
                className="mt-2"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {error ? <p className="text-sm text-destructive">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={loading || !email || !password}>
                {registerMode ? t('remote.register') : t('remote.login')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRegisterMode((value) => !value)}
              >
                {registerMode ? t('remote.login') : t('remote.register')}
              </Button>
            </div>
          </form>
        )}

        <div className="mt-5 rounded-xl border">
          <button
            type="button"
            onClick={() => setAdvancedOpen((value) => !value)}
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <span className="flex items-center gap-2">
              {advancedOpen ? (
                <ChevronDown className="size-3.5" />
              ) : (
                <ChevronRight className="size-3.5" />
              )}
              <span>{t('remote.advancedServerConfig')}</span>
            </span>
            <span className="truncate font-mono text-[11px]">{apiBaseUrl}</span>
          </button>
          {advancedOpen ? (
            <div className="space-y-3 border-t px-4 py-3.5">
              <label className="block text-xs font-medium">
                {t('remote.serviceEndpoint')}
                <Input
                  className="mt-1.5"
                  value={endpointDraft}
                  onChange={(event) => setEndpointDraft(event.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground">{t('remote.serviceEndpointWarning')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={!endpointDraft.trim() || endpointDraft.trim() === apiBaseUrl}
                  onClick={saveServiceEndpoint}
                >
                  {t('remote.saveDevice')}
                </Button>
                <Button size="sm" variant="outline" onClick={resetServiceEndpoint}>
                  {t('remote.resetDefaultEndpoint')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
