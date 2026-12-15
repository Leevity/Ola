import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  Square,
  Globe,
  AlertCircle,
  KeyRound,
  ShieldCheck
} from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { useUIStore } from '@renderer/stores/ui-store'
import { useSettingsStore } from '@renderer/stores/settings-store'
import { useCredentialsStore } from '@renderer/stores/credentials-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { getBrowserAccessDecision } from '@renderer/lib/app-plugin/browser-access'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import {
  describeWebviewOperationError,
  isWebviewConnected
} from '@renderer/lib/browser/webview-helpers'
import { useTranslation } from 'react-i18next'
import {
  LoginProgressOverlay,
  type LoginProgressStep
} from '@renderer/components/credentials/LoginProgressOverlay'
import { LoginStepPanel } from '@renderer/components/credentials/LoginStepPanel'
import {
  browserPartitionForWorkspace,
  stripElectronFromUserAgent,
  usesDefaultBrowserSession
} from '../../../../shared/browser-plugin'

export function BrowserPanel({
  sessionId = null,
  projectId = null
}: {
  sessionId?: string | null
  projectId?: string | null
}): React.JSX.Element {
  const { t } = useTranslation('layout')

  const storedUrl = useUIStore((s) => s.getBrowserState(sessionId, projectId).url)
  const setBrowserUrl = useUIStore((s) => s.setBrowserUrl)
  const loading = useUIStore((s) => s.getBrowserState(sessionId, projectId).loading)
  const setBrowserLoading = useUIStore((s) => s.setBrowserLoading)
  const setBrowserPageTitle = useUIStore((s) => s.setBrowserPageTitle)
  const canGoBack = useUIStore((s) => s.getBrowserState(sessionId, projectId).canGoBack)
  const setBrowserCanGoBack = useUIStore((s) => s.setBrowserCanGoBack)
  const canGoForward = useUIStore((s) => s.getBrowserState(sessionId, projectId).canGoForward)
  const setBrowserCanGoForward = useUIStore((s) => s.setBrowserCanGoForward)
  const errorInfo = useUIStore((s) => s.getBrowserState(sessionId, projectId).errorInfo)
  const setBrowserErrorInfo = useUIStore((s) => s.setBrowserErrorInfo)
  const setBrowserWebviewRef = useUIStore((s) => s.setBrowserWebviewRef)
  const setBrowserWebContentsId = useUIStore((s) => s.setBrowserWebContentsId)
  const browserUserDataReuseEnabled = useSettingsStore((s) => s.browserUserDataReuseEnabled)
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)

  const [inputUrl, setInputUrl] = useState(storedUrl)
  const [committedUrl, setCommittedUrl] = useState(storedUrl)
  const [runtimeBrowserUserDataReuseEnabled, setRuntimeBrowserUserDataReuseEnabled] = useState(
    browserUserDataReuseEnabled
  )
  const useDefaultBrowserSession = usesDefaultBrowserSession(
    workspaceId,
    runtimeBrowserUserDataReuseEnabled
  )
  const [runtimeBrowserUserAgent, setRuntimeBrowserUserAgent] = useState<string | undefined>(
    browserUserDataReuseEnabled ? stripElectronFromUserAgent(navigator.userAgent) : undefined
  )
  const webviewRef = useRef<Electron.WebviewTag | null>(null)
  const viewHostRef = useRef<HTMLDivElement | null>(null)
  const viewCreatedRef = useRef(false)
  const [useWebContentsView, setUseWebContentsView] = useState(false)
  // A tab registration is scoped to its workspace. Reusing its ID across a
  // workspace change makes Main reject the new provenance and can leave the
  // old guest/profile alive, so rotate both the guest and tab identity here.
  const browserTabIdRef = useRef({
    workspaceId,
    tabId: `browser-tab-${crypto.randomUUID()}`
  })
  if (browserTabIdRef.current.workspaceId !== workspaceId) {
    browserTabIdRef.current = { workspaceId, tabId: `browser-tab-${crypto.randomUUID()}` }
  }
  const internalBrowserUrlUpdateRef = useRef(false)
  const initialBrowserUserDataReuseEnabledRef = useRef(browserUserDataReuseEnabled)
  const [loginOverlayStep] = useState<LoginProgressStep | null>(null)
  const refs = useCredentialsStore((s) => s.refs)
  const webviewUserAgent = useDefaultBrowserSession ? runtimeBrowserUserAgent : undefined
  const webviewSessionProps: Record<string, string> = {
    ...(useDefaultBrowserSession ? {} : { partition: browserPartitionForWorkspace(workspaceId) }),
    allowpopups: 'true',
    ...(useDefaultBrowserSession ? { plugins: 'true' } : {}),
    ...(webviewUserAgent ? { useragent: webviewUserAgent } : {})
  }

  useEffect(() => {
    let cancelled = false

    async function loadRuntimeBrowserMode(): Promise<void> {
      try {
        const result = (await ipcClient.invoke(IPC.BROWSER_EMULATION_STATUS)) as
          | { success: true; status: { reuseEnabled: boolean; userAgent: string } }
          | { success: false; error?: string }
        if (!cancelled && result.success) {
          setRuntimeBrowserUserDataReuseEnabled(result.status.reuseEnabled)
          setRuntimeBrowserUserAgent(result.status.userAgent)
        }
      } catch {
        if (!cancelled) {
          setRuntimeBrowserUserDataReuseEnabled(initialBrowserUserDataReuseEnabledRef.current)
          setRuntimeBrowserUserAgent(stripElectronFromUserAgent(navigator.userAgent))
        }
      }
    }

    void loadRuntimeBrowserMode()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void ipcClient
      .invoke(IPC.BROWSER_VIEW_STATUS)
      .then((result) => {
        if (!cancelled && result && typeof result === 'object') {
          setUseWebContentsView((result as { enabled?: unknown }).enabled === true)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const handleWebviewOperationError = useCallback(
    (action: string, error: unknown): void => {
      console.warn('[BrowserPanel] Webview operation failed:', {
        action,
        message: describeWebviewOperationError(action, error)
      })
      setBrowserLoading(false, sessionId, projectId)
      setBrowserCanGoBack(false, sessionId, projectId)
      setBrowserCanGoForward(false, sessionId, projectId)
    },
    [projectId, sessionId, setBrowserCanGoBack, setBrowserCanGoForward, setBrowserLoading]
  )

  useEffect(() => {
    const tabId = browserTabIdRef.current.tabId
    setBrowserWebviewRef(webviewRef, sessionId, projectId)
    return () => {
      void ipcClient.invoke(IPC.BROWSER_UNREGISTER_TAB, { tabId })
      setBrowserWebviewRef(null, sessionId, projectId)
      setBrowserWebContentsId(null, sessionId, projectId)
      setBrowserLoading(false, sessionId, projectId)
    }
  }, [
    projectId,
    sessionId,
    setBrowserLoading,
    setBrowserWebContentsId,
    setBrowserWebviewRef,
    workspaceId
  ])

  useEffect(() => {
    setInputUrl(storedUrl)
    if (internalBrowserUrlUpdateRef.current) {
      internalBrowserUrlUpdateRef.current = false
      return
    }
    setCommittedUrl(storedUrl)
  }, [storedUrl])

  const normalizeUrl = (url: string): string => {
    let normalized = url.trim()
    if (!normalized) return ''
    if (!/^https?:\/\//i.test(normalized) && !normalized.startsWith('http://localhost')) {
      normalized = `https://${normalized}`
    }
    return normalized
  }

  const blockNavigation = useCallback(
    (url: string, reason?: string): void => {
      setBrowserErrorInfo(
        {
          code: -10,
          desc: reason ?? t('browser.blockedByRules'),
          url
        },
        sessionId,
        projectId
      )
      setBrowserLoading(false, sessionId, projectId)
    },
    [projectId, sessionId, setBrowserErrorInfo, setBrowserLoading, t]
  )

  const canNavigateTo = useCallback(
    (url: string): boolean => {
      const decision = getBrowserAccessDecision(url)
      if (decision.allowed) return true
      blockNavigation(url, decision.reason)
      return false
    },
    [blockNavigation]
  )

  const takeBrowserControl = useCallback((): void => {
    void ipcClient.invoke(IPC.BROWSER_TAKE_CONTROL, { tabId: browserTabIdRef.current.tabId })
  }, [])

  const navigateThroughMain = useCallback(
    async (
      action: 'back' | 'forward' | 'reload' | 'stop' | 'goto',
      url?: string
    ): Promise<boolean> => {
      try {
        const result = (await ipcClient.invoke(
          useWebContentsView ? IPC.BROWSER_VIEW_NAVIGATE : IPC.BROWSER_NAVIGATE,
          {
            tabId: browserTabIdRef.current.tabId,
            action,
            ...(url === undefined ? {} : { url })
          }
        )) as
          | {
              success: true
              state: { url: string; title: string; canGoBack: boolean; canGoForward: boolean }
            }
          | { success: false; error?: string }
        if (!result.success) throw new Error(result.error ?? 'Browser navigation was rejected')
        setBrowserUrl(result.state.url, sessionId, projectId)
        setBrowserPageTitle(result.state.title, sessionId, projectId)
        setBrowserCanGoBack(result.state.canGoBack, sessionId, projectId)
        setBrowserCanGoForward(result.state.canGoForward, sessionId, projectId)
        return true
      } catch (error) {
        handleWebviewOperationError(action, error)
        return false
      }
    },
    [
      handleWebviewOperationError,
      projectId,
      sessionId,
      setBrowserCanGoBack,
      setBrowserCanGoForward,
      setBrowserPageTitle,
      setBrowserUrl,
      useWebContentsView
    ]
  )

  const navigate = useCallback(
    (url: string): void => {
      const normalized = normalizeUrl(url)
      if (!normalized) return
      setInputUrl(normalized)
      if (!canNavigateTo(normalized)) return
      setBrowserErrorInfo(null, sessionId, projectId)
      setBrowserLoading(true, sessionId, projectId)
      // The first URL mounts the browser host; there is no tab to navigate yet.
      if (!committedUrl) {
        setCommittedUrl(normalized)
        return
      }
      void navigateThroughMain('goto', normalized).then((navigated) => {
        if (navigated) setCommittedUrl(normalized)
      })
    },
    [
      canNavigateTo,
      committedUrl,
      navigateThroughMain,
      projectId,
      sessionId,
      setBrowserErrorInfo,
      setBrowserLoading
    ]
  )

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') navigate(inputUrl)
  }

  const updateNavState = useCallback(() => {
    const wv = webviewRef.current
    if (!isWebviewConnected(wv)) return

    try {
      setBrowserCanGoBack(wv.canGoBack(), sessionId, projectId)
      setBrowserCanGoForward(wv.canGoForward(), sessionId, projectId)
    } catch (error) {
      handleWebviewOperationError('read navigation state', error)
    }
  }, [
    handleWebviewOperationError,
    projectId,
    sessionId,
    setBrowserCanGoBack,
    setBrowserCanGoForward
  ])

  const updateWebContentsId = useCallback((): void => {
    const wv = webviewRef.current
    if (!isWebviewConnected(wv)) return
    try {
      const guestWebContentsId = wv.getWebContentsId()
      setBrowserWebContentsId(guestWebContentsId, sessionId, projectId)
      void ipcClient
        .invoke(IPC.BROWSER_REGISTER_TAB, {
          tabId: browserTabIdRef.current.tabId,
          workspaceId,
          profileId: useDefaultBrowserSession
            ? 'external-user-data'
            : browserPartitionForWorkspace(workspaceId),
          guestWebContentsId,
          sessionId,
          projectId
        })
        .then((result) => {
          if (
            !result ||
            typeof result !== 'object' ||
            (result as { success?: unknown }).success !== true
          ) {
            setBrowserErrorInfo(
              {
                code: -11,
                desc: 'Browser tab registration was rejected. Reload the browser panel.',
                url: wv.getURL()
              },
              sessionId,
              projectId
            )
          }
        })
        .catch(() => {
          setBrowserErrorInfo(
            {
              code: -11,
              desc: 'Browser tab registration failed. Reload the browser panel.',
              url: wv.getURL()
            },
            sessionId,
            projectId
          )
        })
    } catch {
      // Electron only exposes getWebContentsId after dom-ready.
    }
  }, [
    projectId,
    useDefaultBrowserSession,
    sessionId,
    setBrowserErrorInfo,
    setBrowserWebContentsId,
    workspaceId
  ])

  // Compute the toolbar credential badge outside of JSX so the JSX stays
  // a pure render expression and React's error-boundary lint stays happy.
  const credentialBadge = useMemo<React.ReactNode>(() => {
    let host: string
    try {
      host = new URL(storedUrl).host.toLowerCase()
    } catch {
      return null
    }
    const matched = refs.find((r) => host === r.domain || host.endsWith(`.${r.domain}`))
    if (!matched) return null
    const verified = matched.lastVerificationStatus === 'pass'
    return (
      <div
        className={`flex shrink-0 max-w-[140px] items-center gap-1 truncate rounded-md px-2 h-6 text-[10px] ${
          verified
            ? 'border border-emerald-300/60 bg-emerald-50/40 text-emerald-900 dark:border-emerald-700/40 dark:bg-emerald-900/20 dark:text-emerald-100'
            : 'border border-amber-300/60 bg-amber-50/40 text-amber-900 dark:border-amber-700/40 dark:bg-amber-900/20 dark:text-amber-100'
        }`}
        title={
          verified
            ? `Logged in as ${matched.usernameHint ?? ''} for ${matched.domain}`
            : `Credential stored but not verified (${matched.lastVerificationStatus ?? 'unknown'})`
        }
      >
        {verified ? <ShieldCheck className="size-3" /> : <KeyRound className="size-3" />}
        <span>
          {verified ? 'verified' : 'stored'} · {matched.domain}
        </span>
      </div>
    )
  }, [refs, storedUrl])

  useEffect(() => {
    if (useWebContentsView) return
    const wv = webviewRef.current
    if (!isWebviewConnected(wv)) return

    const onStartLoading = (): void => {
      setBrowserLoading(true, sessionId, projectId)
      setBrowserErrorInfo(null, sessionId, projectId)
    }

    const onStopLoading = (): void => {
      updateWebContentsId()
      setBrowserLoading(false, sessionId, projectId)
      updateNavState()
    }

    const onDomReady = (): void => {
      updateWebContentsId()
    }

    const onNavigate = (e: Electron.DidNavigateEvent): void => {
      internalBrowserUrlUpdateRef.current = true
      setInputUrl(e.url)
      setBrowserUrl(e.url, sessionId, projectId)
      updateNavState()
    }

    const onNavigateInPage = (e: Electron.DidNavigateInPageEvent): void => {
      internalBrowserUrlUpdateRef.current = true
      setInputUrl(e.url)
      setBrowserUrl(e.url, sessionId, projectId)
      updateNavState()
    }

    const onTitleUpdated = (e: Electron.PageTitleUpdatedEvent): void => {
      setBrowserPageTitle(e.title, sessionId, projectId)
    }

    const onFailLoad = (e: Electron.DidFailLoadEvent): void => {
      if (!e.isMainFrame || e.errorCode === -3) return
      setBrowserErrorInfo(
        { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL },
        sessionId,
        projectId
      )
      setBrowserLoading(false, sessionId, projectId)
    }

    const onWillNavigate = (e: Event & { url?: string; preventDefault: () => void }): void => {
      if (!e.url || canNavigateTo(e.url)) return
      e.preventDefault()
    }

    const onNewWindow = (e: Event & { url: string; preventDefault: () => void }): void => {
      e.preventDefault()
      if (!canNavigateTo(e.url)) return
      ipcClient.invoke(IPC.SHELL_OPEN_EXTERNAL, e.url)
    }

    wv.addEventListener('did-start-loading', onStartLoading)
    wv.addEventListener('did-stop-loading', onStopLoading)
    wv.addEventListener('dom-ready', onDomReady)
    wv.addEventListener('did-navigate', onNavigate as EventListener)
    wv.addEventListener('did-navigate-in-page', onNavigateInPage as EventListener)
    wv.addEventListener('page-title-updated', onTitleUpdated as EventListener)
    wv.addEventListener('did-fail-load', onFailLoad as EventListener)
    wv.addEventListener('will-navigate', onWillNavigate as EventListener)
    wv.addEventListener('new-window', onNewWindow as EventListener)

    return () => {
      wv.removeEventListener('did-start-loading', onStartLoading)
      wv.removeEventListener('did-stop-loading', onStopLoading)
      wv.removeEventListener('dom-ready', onDomReady)
      wv.removeEventListener('did-navigate', onNavigate as EventListener)
      wv.removeEventListener('did-navigate-in-page', onNavigateInPage as EventListener)
      wv.removeEventListener('page-title-updated', onTitleUpdated as EventListener)
      wv.removeEventListener('did-fail-load', onFailLoad as EventListener)
      wv.removeEventListener('will-navigate', onWillNavigate as EventListener)
      wv.removeEventListener('new-window', onNewWindow as EventListener)
    }
  }, [
    canNavigateTo,
    committedUrl,
    projectId,
    sessionId,
    setBrowserLoading,
    setBrowserErrorInfo,
    setBrowserUrl,
    setBrowserPageTitle,
    updateWebContentsId,
    updateNavState,
    useWebContentsView
  ])

  useEffect(() => {
    if (!useWebContentsView || !viewHostRef.current || !committedUrl) return
    const host = viewHostRef.current
    const tabId = browserTabIdRef.current.tabId
    const nativeBounds = (rect: DOMRect) => ({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.floor(rect.width)),
      height: Math.max(1, Math.floor(rect.height))
    })
    let lastGeometry = ''
    let frame = 0
    const updateBounds = (): void => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (!viewCreatedRef.current) return
        const rect = host.getBoundingClientRect()
        // Native views sit above renderer portals and do not inherit CSS visibility.
        const modal = document.querySelector(
          '[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"], [role="dialog"], .settings-page'
        )
        const menuOverlaps = Array.from(
          document.querySelectorAll('[role="menu"], [role="listbox"]')
        ).some((menu) => {
          const popup = menu.getBoundingClientRect()
          return (
            popup.right > rect.left &&
            popup.left < rect.right &&
            popup.bottom > rect.top &&
            popup.top < rect.bottom
          )
        })
        const visible = rect.width > 0 && rect.height > 0 && !modal && !menuOverlaps
        const bounds = nativeBounds(rect)
        const geometry = JSON.stringify({ visible, bounds })
        if (geometry === lastGeometry) return
        lastGeometry = geometry
        void ipcClient.invoke(IPC.BROWSER_VIEW_SET_BOUNDS, { tabId, bounds, visible })
      })
    }
    let disposed = false
    const create = async (): Promise<void> => {
      const rect = host.getBoundingClientRect()
      const result = (await ipcClient.invoke(IPC.BROWSER_VIEW_CREATE, {
        tabId,
        workspaceId,
        profileId: useDefaultBrowserSession
          ? 'external-user-data'
          : browserPartitionForWorkspace(workspaceId),
        bounds: nativeBounds(rect),
        ...(useDefaultBrowserSession
          ? { userAgent: runtimeBrowserUserAgent }
          : { partition: browserPartitionForWorkspace(workspaceId) }),
        url: committedUrl
      })) as {
        success?: boolean
        state?: {
          webContentsId: number
          url: string
          title: string
          canGoBack: boolean
          canGoForward: boolean
        }
        error?: string
      }
      if (disposed) {
        void ipcClient.invoke(IPC.BROWSER_VIEW_DESTROY, { tabId }).catch(() => undefined)
        return
      }
      if (!result.success) throw new Error(result.error ?? 'WebContentsView creation failed')
      viewCreatedRef.current = true
      if (result.state) {
        setBrowserWebContentsId(result.state.webContentsId, sessionId, projectId)
        void ipcClient
          .invoke(IPC.BROWSER_REGISTER_TAB, {
            tabId,
            workspaceId,
            profileId: useDefaultBrowserSession
              ? 'external-user-data'
              : browserPartitionForWorkspace(workspaceId),
            guestWebContentsId: result.state.webContentsId,
            sessionId,
            projectId
          })
          .catch(() => undefined)
        setBrowserUrl(result.state.url, sessionId, projectId)
        setBrowserPageTitle(result.state.title, sessionId, projectId)
        setBrowserCanGoBack(result.state.canGoBack, sessionId, projectId)
        setBrowserCanGoForward(result.state.canGoForward, sessionId, projectId)
      }
      setBrowserLoading(false, sessionId, projectId)
      updateBounds()
    }
    void create().catch((error) => {
      if (!disposed) {
        setUseWebContentsView(false)
        setBrowserErrorInfo(
          {
            code: -12,
            desc: error instanceof Error ? error.message : String(error),
            url: committedUrl
          },
          sessionId,
          projectId
        )
      }
    })
    const observer = new ResizeObserver(updateBounds)
    observer.observe(host)
    const overlays = new MutationObserver(updateBounds)
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributeFilter: ['hidden', 'aria-hidden', 'data-state']
    })
    window.addEventListener('resize', updateBounds)
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', updateBounds)
      overlays.disconnect()
      observer.disconnect()
      if (viewCreatedRef.current) {
        void ipcClient.invoke(IPC.BROWSER_VIEW_DESTROY, { tabId }).catch(() => undefined)
        viewCreatedRef.current = false
      }
    }
  }, [
    committedUrl,
    projectId,
    runtimeBrowserUserAgent,
    useDefaultBrowserSession,
    sessionId,
    setBrowserCanGoBack,
    setBrowserCanGoForward,
    setBrowserErrorInfo,
    setBrowserLoading,
    setBrowserPageTitle,
    setBrowserWebContentsId,
    setBrowserUrl,
    useWebContentsView,
    workspaceId
  ])

  useEffect(() => {
    if (!useWebContentsView) return
    const tabId = browserTabIdRef.current.tabId
    return ipcClient.on(IPC.BROWSER_VIEW_EVENT, (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return
      const event = payload as {
        tabId?: unknown
        type?: unknown
        state?: {
          url?: unknown
          title?: unknown
          canGoBack?: unknown
          canGoForward?: unknown
        }
        error?: { code?: unknown; description?: unknown; url?: unknown }
      }
      if (event.tabId !== tabId || !event.state) return
      const state = event.state
      if (typeof state.url === 'string') {
        internalBrowserUrlUpdateRef.current = true
        setInputUrl(state.url)
        setBrowserUrl(state.url, sessionId, projectId)
      }
      if (typeof state.title === 'string') setBrowserPageTitle(state.title, sessionId, projectId)
      if (typeof state.canGoBack === 'boolean')
        setBrowserCanGoBack(state.canGoBack, sessionId, projectId)
      if (typeof state.canGoForward === 'boolean')
        setBrowserCanGoForward(state.canGoForward, sessionId, projectId)
      if (event.type === 'did-start-loading') {
        setBrowserLoading(true, sessionId, projectId)
        setBrowserErrorInfo(null, sessionId, projectId)
      } else if (event.type === 'did-stop-loading') {
        setBrowserLoading(false, sessionId, projectId)
      } else if (event.type === 'did-fail-load' && event.error) {
        setBrowserErrorInfo(
          {
            code: typeof event.error.code === 'number' ? event.error.code : -2,
            desc:
              typeof event.error.description === 'string'
                ? event.error.description
                : 'Browser navigation failed',
            url:
              typeof event.error.url === 'string'
                ? event.error.url
                : typeof state.url === 'string'
                  ? state.url
                  : ''
          },
          sessionId,
          projectId
        )
        setBrowserLoading(false, sessionId, projectId)
      }
    })
  }, [
    projectId,
    sessionId,
    setBrowserCanGoBack,
    setBrowserCanGoForward,
    setBrowserErrorInfo,
    setBrowserLoading,
    setBrowserPageTitle,
    setBrowserUrl,
    useWebContentsView
  ])

  return (
    <div className="flex h-full min-w-0 min-h-0 flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex h-9 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border/50 px-2">
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={() => void navigateThroughMain('back')}
          disabled={!canGoBack}
          title={t('browser.back')}
        >
          <ArrowLeft className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          onClick={() => void navigateThroughMain('forward')}
          disabled={!canGoForward}
          title={t('browser.forward')}
        >
          <ArrowRight className="size-3.5" />
        </Button>
        {loading ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-6"
            onClick={() => void navigateThroughMain('stop')}
            title={t('browser.stop')}
          >
            <Square className="size-3" />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="icon"
            className="size-6"
            onClick={() => void navigateThroughMain('reload')}
            title={t('browser.refresh')}
          >
            <RefreshCw className="size-3.5" />
          </Button>
        )}

        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-md border border-border/60 bg-muted/30 px-2 h-6">
          <Globe className="size-3 shrink-0 text-muted-foreground" />
          <input
            className="flex-1 bg-transparent text-[11px] outline-none placeholder:text-muted-foreground"
            value={inputUrl}
            onChange={(e) => setInputUrl(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t('browser.urlPlaceholder')}
            spellCheck={false}
          />
        </div>

        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-[11px]"
          onClick={() => navigate(inputUrl)}
        >
          {t('browser.go')}
        </Button>
        {credentialBadge}
      </div>

      {/* Loading bar */}
      {loading && (
        <div className="h-0.5 w-full overflow-hidden bg-muted">
          <div className="h-full w-full animate-progress bg-primary/60" />
        </div>
      )}

      {/* 6-step login status panel (PR2-A) */}
      <LoginStepPanel />

      {/* Content */}
      <div
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
        onPointerDown={takeBrowserControl}
        onFocusCapture={takeBrowserControl}
      >
        <LoginProgressOverlay
          open={loginOverlayStep !== null}
          step={loginOverlayStep ?? 'resolving'}
          domain={(() => {
            try {
              return new URL(storedUrl).host
            } catch {
              return null
            }
          })()}
        />
        {committedUrl && !useWebContentsView && (
          <webview
            key={`${useDefaultBrowserSession ? 'user-browser-profile' : 'ola-profile'}:${workspaceId}`}
            ref={webviewRef as React.Ref<Electron.WebviewTag>}
            src={committedUrl}
            className="size-full"
            {...webviewSessionProps}
          />
        )}
        {committedUrl && useWebContentsView && (
          <div ref={viewHostRef} data-testid="native-browser-host" className="size-full" />
        )}
        {errorInfo ? (
          <>
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-sm text-muted-foreground">
              <AlertCircle className="size-10 opacity-30" />
              <p className="font-medium">{t('rightPanel.browserLoadFailed')}</p>
              <p className="text-xs opacity-70">
                {errorInfo.desc} ({errorInfo.code})
              </p>
              <p className="max-w-[80%] truncate text-xs opacity-50">{errorInfo.url}</p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setBrowserErrorInfo(null, sessionId, projectId)
                  void navigateThroughMain('reload')
                }}
              >
                {t('rightPanel.browserRetry')}
              </Button>
            </div>
          </>
        ) : !committedUrl ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
            <Globe className="size-8 opacity-20" />
            <span>{t('rightPanel.browserEmptyState')}</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}
