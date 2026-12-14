/**
 * Dependency-inversion bridge between `chat-store` and `session-runtime-router`
 * so `stores/` never imports `lib/agent/session-runtime-router` directly.
 */

export interface SessionVisibilityBridge {
  isSessionForeground: (sessionId: string) => boolean
  invalidateVisibleSessionCache: () => void
}

let bridge: SessionVisibilityBridge | null = null

export function registerSessionVisibilityBridge(next: SessionVisibilityBridge): void {
  bridge = next
}

export function isSessionForegroundBridge(sessionId: string): boolean {
  return bridge ? bridge.isSessionForeground(sessionId) : true
}

export function invalidateVisibleSessionCacheBridge(): void {
  bridge?.invalidateVisibleSessionCache()
}
