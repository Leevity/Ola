export type SurfaceState =
  | {
      kind: 'loading'
      label: string
    }
  | {
      kind: 'empty'
      title: string
      detail: string
      action?: () => void
      actionLabel?: string
    }
  | {
      kind: 'error'
      title: string
      detail: string
      retry?: () => void
      retryLabel?: string
    }

export const SURFACE_LOADING_DELAY_MS = 150

export type ResolvedSurfaceView =
  | {
      kind: 'hidden'
      ariaBusy: true
      label: string
    }
  | {
      kind: 'skeleton'
      ariaBusy: true
      label: string
    }
  | {
      kind: 'empty'
      ariaBusy: false
      title: string
      detail: string
      hasAction: boolean
    }
  | {
      kind: 'error'
      ariaBusy: false
      title: string
      detail: string
      hasRetry: boolean
    }

export function resolveSurfaceView(
  state: SurfaceState,
  loadingVisible: boolean
): ResolvedSurfaceView {
  if (state.kind === 'loading') {
    return {
      kind: loadingVisible ? 'skeleton' : 'hidden',
      ariaBusy: true,
      label: state.label
    }
  }

  if (state.kind === 'empty') {
    return {
      kind: 'empty',
      ariaBusy: false,
      title: state.title,
      detail: state.detail,
      hasAction: typeof state.action === 'function'
    }
  }

  return {
    kind: 'error',
    ariaBusy: false,
    title: state.title,
    detail: state.detail,
    hasRetry: typeof state.retry === 'function'
  }
}

export interface DelayedVisibilityController {
  start: () => void
  dispose: () => void
}

export function createDelayedVisibilityController(
  delayMs: number,
  onChange: (visible: boolean) => void
): DelayedVisibilityController {
  let timer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  return {
    start() {
      if (disposed) return
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      if (delayMs <= 0) {
        onChange(true)
        return
      }
      onChange(false)
      timer = setTimeout(() => {
        timer = null
        if (!disposed) {
          onChange(true)
        }
      }, delayMs)
    },
    dispose() {
      disposed = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }
  }
}

export function handleSurfaceActionKeyDown(key: string, callback?: () => void): boolean {
  if (!callback) return false
  if (key === 'Enter' || key === ' ') {
    callback()
    return true
  }
  return false
}
