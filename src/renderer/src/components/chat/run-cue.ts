import type { RuntimeProjectionStatus } from '@renderer/stores/runtime-projection-store'

export type Cue = 'none' | 'running' | 'needsInput' | 'failed' | 'partial'

export function deriveCue(status: RuntimeProjectionStatus, pending: boolean): Cue {
  if (pending || status === 'waiting_user') {
    return 'needsInput'
  }
  if (status === 'failed') {
    return 'failed'
  }
  if (status === 'partial') {
    return 'partial'
  }
  if (
    status === 'preparing' ||
    status === 'thinking' ||
    status === 'executing' ||
    status === 'summarizing'
  ) {
    return 'running'
  }
  return 'none'
}

export function getCueStageKey(cue: Cue, status: RuntimeProjectionStatus): string {
  if (cue === 'none') return 'none'
  if (cue === 'needsInput') return 'needsInput'
  if (cue === 'failed') return 'failed'
  if (cue === 'partial') return 'partial'
  return `running:${status}`
}
