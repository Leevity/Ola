/**
 * Plugin Auto-Reply Hook
 *
 * Lightweight window event listener that lazy-loads the full plugin auto-reply
 * agent runner only when an incoming `plugin:auto-reply-task` event arrives.
 */

import { useEffect } from 'react'
import type { PluginAutoReplyTask } from './plugin-auto-reply-runner'
import { createLogger } from '../../../shared/logger'

const log = createLogger('PluginAutoReply')

/**
 * Initialize the global plugin auto-reply listener.
 * Idempotent — safe to call multiple times.
 */
export function initPluginAutoReplyListener(): void {
  if (window.__pluginAutoReplyListenerActive) return
  window.__pluginAutoReplyListenerActive = true

  window.addEventListener('plugin:auto-reply-task', (e: Event) => {
    const task = (e as CustomEvent<PluginAutoReplyTask>).detail
    if (!task?.sessionId) return
    void import('./plugin-auto-reply-runner')
      .then(({ handlePluginAutoReply }) => handlePluginAutoReply(task))
      .catch((err) => {
        console.error('[PluginAutoReply] Failed to load plugin auto-reply runner:', err)
      })
  })

  log.info('[PluginAutoReply] Listener initialized')
}

/**
 * Hook: mounts the plugin auto-reply listener once.
 * Call from App.tsx.
 */
export function usePluginAutoReply(enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    initPluginAutoReplyListener()
  }, [enabled])
}
