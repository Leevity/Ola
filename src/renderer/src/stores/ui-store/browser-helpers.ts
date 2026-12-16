import { useChatStore } from '@renderer/stores/chat-store'
import type { BrowserPanelSessionState, PanelScope, UIStore } from './types'
import { normalizeScopeId } from './preview-helpers'

export const GLOBAL_BROWSER_SESSION_KEY = '__global__'

export const DEFAULT_BROWSER_STATE: BrowserPanelSessionState = {
  url: '',
  loading: false,
  pageTitle: '',
  canGoBack: false,
  canGoForward: false,
  errorInfo: null
}

export function resolveProjectIdForSession(sessionId?: string | null): string | null {
  const normalizedSessionId = normalizeScopeId(sessionId)
  if (!normalizedSessionId) return useChatStore.getState().activeProjectId ?? null
  const chatState = useChatStore.getState()
  return chatState.sessions.find((session) => session.id === normalizedSessionId)?.projectId ?? null
}

export function resolvePanelScope(
  state: Pick<UIStore, 'activeScopedSessionId' | 'activeScopedProjectId'>,
  sessionId?: string | null,
  projectId?: string | null
): PanelScope {
  const resolvedSessionId = normalizeScopeId(
    sessionId !== undefined
      ? sessionId
      : (state.activeScopedSessionId ?? useChatStore.getState().activeSessionId ?? null)
  )
  const resolvedProjectId = normalizeScopeId(
    projectId !== undefined
      ? projectId
      : resolvedSessionId
        ? resolveProjectIdForSession(resolvedSessionId)
        : (state.activeScopedProjectId ?? useChatStore.getState().activeProjectId ?? null)
  )
  return {
    sessionId: resolvedSessionId,
    projectId: resolvedProjectId
  }
}

export function getBrowserSessionKey(sessionId?: string | null, projectId?: string | null): string {
  const normalizedSessionId = normalizeScopeId(sessionId)
  if (normalizedSessionId) return normalizedSessionId
  const normalizedProjectId = normalizeScopeId(projectId)
  return normalizedProjectId ? `project:${normalizedProjectId}` : GLOBAL_BROWSER_SESSION_KEY
}

export function getBrowserStateFromMap(
  states: Record<string, BrowserPanelSessionState | undefined> | null | undefined,
  sessionId?: string | null,
  projectId?: string | null
): BrowserPanelSessionState {
  return states?.[getBrowserSessionKey(sessionId, projectId)] ?? DEFAULT_BROWSER_STATE
}

export function getBrowserScopeKey(scope: PanelScope): string {
  return getBrowserSessionKey(scope.sessionId, scope.projectId)
}

export function isActiveBrowserScope(
  state: Pick<UIStore, 'activeScopedSessionId' | 'activeScopedProjectId'>,
  scope: PanelScope
): boolean {
  return getBrowserScopeKey(resolvePanelScope(state)) === getBrowserScopeKey(scope)
}

export function browserAliasState(
  browserState: BrowserPanelSessionState
): Pick<
  UIStore,
  | 'browserUrl'
  | 'browserLoading'
  | 'browserPageTitle'
  | 'browserCanGoBack'
  | 'browserCanGoForward'
  | 'browserErrorInfo'
> {
  return {
    browserUrl: browserState.url,
    browserLoading: browserState.loading,
    browserPageTitle: browserState.pageTitle,
    browserCanGoBack: browserState.canGoBack,
    browserCanGoForward: browserState.canGoForward,
    browserErrorInfo: browserState.errorInfo
  }
}

export function updateBrowserStateForSession(
  state: Pick<
    UIStore,
    'activeScopedSessionId' | 'activeScopedProjectId' | 'browserStatesBySession'
  >,
  sessionId: string | null | undefined,
  patch: Partial<BrowserPanelSessionState>,
  projectId?: string | null
): Partial<UIStore> {
  const scope = resolvePanelScope(state, sessionId, projectId)
  const key = getBrowserScopeKey(scope)
  const browserStatesBySession = state.browserStatesBySession ?? {}
  const nextBrowserState = {
    ...getBrowserStateFromMap(browserStatesBySession, scope.sessionId, scope.projectId),
    ...patch
  }
  return {
    browserStatesBySession: {
      ...browserStatesBySession,
      [key]: nextBrowserState
    },
    ...(isActiveBrowserScope(state, scope) ? browserAliasState(nextBrowserState) : {})
  }
}
