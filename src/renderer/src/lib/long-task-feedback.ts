export type LongTaskStage =
  | 'queued'
  | 'generating'
  | 'downloading'
  | 'completed'
  | 'failed'
  | 'cancelled'

export const LONG_TASK_STALL_HINT_MS = 45_000

export interface LongTaskStageView {
  stage: LongTaskStage
  label: string
  credibleProgress: number | null
  isActive: boolean
}

/**
 * Maps raw task state and upstream progress to a predictable Chinese stage and
 * credible percentage (Plan §0.4.4: active tasks never prematurely show 100%).
 */
export function resolveLongTaskStage(
  state: string | undefined,
  rawProgress?: number | null
): LongTaskStageView {
  const normalized = (state ?? 'queued').toLowerCase()
  const numericProgress =
    typeof rawProgress === 'number' && Number.isFinite(rawProgress)
      ? Math.max(0, Math.min(100, Math.round(rawProgress)))
      : null

  if (normalized === 'completed') {
    return { stage: 'completed', label: '已完成', credibleProgress: 100, isActive: false }
  }
  if (normalized === 'failed') {
    return { stage: 'failed', label: '失败', credibleProgress: null, isActive: false }
  }
  if (normalized === 'cancelled' || normalized === 'canceled') {
    return { stage: 'cancelled', label: '已取消', credibleProgress: null, isActive: false }
  }
  if (normalized === 'queued') {
    return { stage: 'queued', label: '排队中', credibleProgress: 0, isActive: true }
  }

  // Active running state: cap displayed progress at 95% so it never claims 100% before output is ready.
  const credible =
    numericProgress !== null && numericProgress > 0 ? Math.min(95, numericProgress) : null
  if (credible !== null && credible >= 90) {
    return { stage: 'downloading', label: '下载结果', credibleProgress: credible, isActive: true }
  }
  return { stage: 'generating', label: '生成中', credibleProgress: credible, isActive: true }
}

export function formatElapsedChinese(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes <= 0) return `${seconds} 秒`
  return `${minutes} 分 ${seconds} 秒`
}

export function shouldShowLongWaitHint(
  elapsedMs: number,
  thresholdMs: number = LONG_TASK_STALL_HINT_MS
): boolean {
  return Number.isFinite(elapsedMs) && elapsedMs >= thresholdMs
}

export const LONG_WAIT_HINT_TEXT =
  '仍在处理中，可能需要几分钟，切换会话或页面后会在后台继续执行'
