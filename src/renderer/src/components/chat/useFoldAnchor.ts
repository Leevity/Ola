import { useEffect, useLayoutEffect, useRef } from 'react'

/**
 * Scroll-anchor compensation while an execution chain folds. When a block above the content
 * the user is reading collapses, the browser keeps `scrollTop` numerically unchanged, so the
 * viewport appears to jump up. This servo keeps the anchor's bottom edge where it was.
 *
 * The baseline must come from before the fold: an instant swap already has its final height
 * on the commit frame, so measuring then would report a displacement of zero. Every commit
 * while expanded refreshes it, plus a short rAF tail so an animated entry does not leave the
 * baseline stale.
 *
 * Three abort conditions, each one a case where this hook must not write `scrollTop`:
 *   1. something else moved `scrollTop` (browser clamping, bottom-follow, the user's wheel);
 *   2. the fold point sits below the viewport, so nothing visible moved;
 *   3. the servo window elapsed — after that it would only spin.
 */
export const FOLD_HOLD_MS = 400

/** Covers the longest collapse animation; past it the servo only idles. */
const SERVO_MS = 400
/** Baseline tail: long enough to outlast an entry animation. */
const BASELINE_TAIL_MS = 400

const SCROLLER_SELECTOR = '[data-message-content]'

export function useFoldAnchor(
  anchorRef: React.RefObject<HTMLElement | null>,
  folding: boolean,
  foldTopRef?: React.RefObject<HTMLElement | null>,
  enabled = true
): void {
  const baseline = useRef<number | null>(null)
  const prevFolding = useRef(false)
  const pending = useRef(0)
  const raf = useRef(0)

  useLayoutEffect(() => {
    const el = anchorRef.current
    if (el === null) return
    if (folding) {
      if (prevFolding.current) return
      const base = baseline.current
      pending.current = base === null ? 0 : el.getBoundingClientRect().bottom - base
      runServo()
    } else if (enabled) {
      baseline.current = el.getBoundingClientRect().bottom
      runTail()
    }
    prevFolding.current = folding
    // Deliberately no dependency array: every commit must refresh the baseline or detect the
    // fold edge, while the servo itself only starts on the false→true transition.
  })

  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  const runTail = (): void => {
    cancelAnimationFrame(raf.current)
    const until = performance.now() + BASELINE_TAIL_MS
    const step = (): void => {
      if (prevFolding.current) return
      const el = anchorRef.current
      if (el === null) return
      baseline.current = el.getBoundingClientRect().bottom
      if (performance.now() >= until) return
      raf.current = requestAnimationFrame(step)
    }
    raf.current = requestAnimationFrame(step)
  }

  const runServo = (): void => {
    cancelAnimationFrame(raf.current)
    let lastWrite: number | null = null
    let pinned: number | null = null
    const start = performance.now()
    const step = (): void => {
      const el = anchorRef.current
      const top = (foldTopRef?.current ?? el)?.getBoundingClientRect().top
      const scroller = el?.closest(SCROLLER_SELECTOR)
      if (el === null || top === undefined || !(scroller instanceof HTMLElement)) return
      if (performance.now() - start >= SERVO_MS) return
      // Someone else moved scrollTop: our own writes read back exactly (± clamping).
      if (lastWrite !== null && Math.abs(scroller.scrollTop - lastWrite) > 1) return
      // The fold point is still below the viewport, so nothing visible moved.
      if (top > scroller.clientHeight) return
      if (pending.current !== 0) {
        scroller.scrollTop += pending.current
        lastWrite = scroller.scrollTop
        pending.current = 0
        pinned = el.getBoundingClientRect().bottom
        raf.current = requestAnimationFrame(step)
        return
      }
      const bottom = el.getBoundingClientRect().bottom
      if (pinned === null) {
        pinned = bottom
      } else {
        // The pinned target is fixed once chosen: each frame measures the cumulative
        // displacement, and per-frame deltas would miss the first near-zero frame.
        const delta = bottom - pinned
        if (Math.abs(delta) >= 0.5) {
          scroller.scrollTop += delta
          lastWrite = scroller.scrollTop
        }
      }
      raf.current = requestAnimationFrame(step)
    }
    raf.current = requestAnimationFrame(step)
  }
}
