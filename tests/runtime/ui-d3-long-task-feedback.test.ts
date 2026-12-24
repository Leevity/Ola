import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  LONG_TASK_STALL_HINT_MS,
  LONG_WAIT_HINT_TEXT,
  formatElapsedChinese,
  resolveLongTaskStage,
  shouldShowLongWaitHint
} from '../../src/renderer/src/lib/long-task-feedback'

const read = (relPath: string): string => readFileSync(resolve(__dirname, '../..', relPath), 'utf8')

describe('WP-UI-D3 long-running task stage, credible progress & elapsed timer', () => {
  it('maps queued/running/downloading/completed/failed/cancelled to Chinese stages without premature 100%', () => {
    expect(resolveLongTaskStage('queued', 0)).toEqual({
      stage: 'queued',
      label: '排队中',
      credibleProgress: 0,
      isActive: true
    })
    expect(resolveLongTaskStage('running', 50)).toEqual({
      stage: 'generating',
      label: '生成中',
      credibleProgress: 50,
      isActive: true
    })
    // Never claims 100% while still running
    expect(resolveLongTaskStage('running', 100)).toEqual({
      stage: 'downloading',
      label: '下载结果',
      credibleProgress: 95,
      isActive: true
    })
    expect(resolveLongTaskStage('completed', 100)).toEqual({
      stage: 'completed',
      label: '已完成',
      credibleProgress: 100,
      isActive: false
    })
    expect(resolveLongTaskStage('cancelled', 50)).toEqual({
      stage: 'cancelled',
      label: '已取消',
      credibleProgress: null,
      isActive: false
    })
    expect(resolveLongTaskStage('failed', 50)).toEqual({
      stage: 'failed',
      label: '失败',
      credibleProgress: null,
      isActive: false
    })
  })

  it('formats elapsed time in Chinese and triggers long-wait hint after threshold', () => {
    expect(formatElapsedChinese(9_500)).toBe('9 秒')
    expect(formatElapsedChinese(125_000)).toBe('2 分 5 秒')
    expect(shouldShowLongWaitHint(LONG_TASK_STALL_HINT_MS - 1)).toBe(false)
    expect(shouldShowLongWaitHint(LONG_TASK_STALL_HINT_MS)).toBe(true)
    expect(LONG_WAIT_HINT_TEXT).toContain('仍在处理中')
  })

  it('wires completion toasts and preserves G1 media:task-download in VideoTaskCard', () => {
    const runtime = read('src/renderer/src/hooks/use-video-runtime.ts')
    expect(runtime).toContain("toast.success('视频生成已完成'")
    expect(runtime).toContain('notifyTerminalTransitions')

    const card = read('src/renderer/src/components/draw/draw-page/VideoTaskCard.tsx')
    expect(card).toContain('resolveLongTaskStage')
    expect(card).toContain('formatElapsedChinese')
    expect(card).toContain("ipcClient.invoke('media:task-download', { id: task.id })")
  })
})
