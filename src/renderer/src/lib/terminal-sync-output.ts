export type SynchronizedOutputControl = 'begin' | 'end'

export interface SynchronizedOutputScan {
  controls: SynchronizedOutputControl[]
  trailingPrefix: string
}

const CONTROL_PREFIX = '\x1b[?2026'
const CONTROL_PATTERN = new RegExp(
  `${CONTROL_PREFIX.replace('[', '\\[').replace('?', '\\?')}([hl])`,
  'g'
)

export function scanSynchronizedOutputControls(
  previousTrailingPrefix: string,
  chunk: string
): SynchronizedOutputScan {
  const combined = previousTrailingPrefix + chunk
  const controls: SynchronizedOutputControl[] = []
  for (const match of combined.matchAll(CONTROL_PATTERN)) {
    controls.push(match[1] === 'h' ? 'begin' : 'end')
  }

  let trailingPrefix = ''
  const maxLength = Math.min(CONTROL_PREFIX.length, combined.length)
  for (let length = maxLength; length > 0; length--) {
    const suffix = combined.slice(-length)
    if (CONTROL_PREFIX.startsWith(suffix)) {
      trailingPrefix = suffix
      break
    }
  }

  return { controls, trailingPrefix }
}
