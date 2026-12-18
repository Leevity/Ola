import type {
  DesktopAutomationToolName,
  DesktopExecutionMode
} from '../../../../shared/desktop-automation'
import { isDesktopAutomationTool } from '../../../../shared/desktop-automation'
import type { ToolCallState } from '@renderer/lib/agent/types'
import type { ContentBlock, ImageBlock, ToolResultContent } from '@renderer/lib/api/types'
import { decodeStructuredToolResult } from '@renderer/lib/tools/tool-result-format'

export interface DesktopReplayStep {
  id: string
  toolUseId: string
  index: number
  tool: DesktopAutomationToolName
  label: string
  subSteps: string[]
  targetApp: string | null
  status: 'running' | 'completed' | 'error' | 'paused'
  durationMs?: number
  error?: string
  images: ImageBlock[]
  sanitizedInput: Record<string, unknown>
  parsedOutput: Record<string, unknown> | null
}

export interface DesktopExecutionTrace {
  steps: DesktopReplayStep[]
  targetApps: string[]
  mode: DesktopExecutionMode | null
  totalSteps: number
  completedSteps: number
  failedSteps: number
  totalDurationMs?: number
  status: 'running' | 'completed' | 'partial_error' | 'error' | 'aborted'
  hasEmergencyStop: boolean
  hasUserPause: boolean
}

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'key',
  'api_key',
  'apikey',
  'code',
  'password',
  'passwd',
  'pwd',
  'secret',
  'auth',
  'session',
  'session_id',
  'sid',
  'jwt'
])

export function sanitizeUrlForDisplay(raw: string): string {
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return trimmed
  try {
    const parsed = new URL(trimmed)
    const keysToDelete: string[] = []
    parsed.searchParams.forEach((_val, key) => {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        keysToDelete.push(key)
      }
    })
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key)
    }
    return parsed.toString()
  } catch {
    return trimmed
  }
}

export function sanitizeDesktopToolInput(
  name: string,
  input: Record<string, unknown>
): Record<string, unknown> {
  if (name === 'desktop_open') {
    const target =
      typeof input.target === 'string' ? sanitizeUrlForDisplay(input.target) : input.target
    return { ...input, ...(target !== undefined ? { target } : {}) }
  }
  if (name === 'desktop_act' && Array.isArray(input.steps)) {
    const sanitizedSteps = input.steps.map((rawStep) => {
      if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) return rawStep
      const step = rawStep as Record<string, unknown>
      if (
        (step.kind === 'type_text' || step.kind === 'type_element') &&
        typeof step.text === 'string'
      ) {
        return {
          ...step,
          text: `[已脱敏，共 ${step.text.length} 字符]`
        }
      }
      return step
    })
    return { ...input, steps: sanitizedSteps }
  }
  return { ...input }
}

function formatSingleActStep(rawStep: Record<string, unknown>): string {
  const kind = typeof rawStep.kind === 'string' ? rawStep.kind : ''
  switch (kind) {
    case 'type_text':
    case 'type_element': {
      const len = typeof rawStep.text === 'string' ? rawStep.text.length : 0
      return `输入内容（${len} 字符）`
    }
    case 'press_key': {
      const keys = Array.isArray(rawStep.keys)
        ? rawStep.keys.filter((k): k is string => typeof k === 'string')
        : []
      return keys.length > 0 ? `按下 ${keys.join('+')}` : '按下快捷键'
    }
    case 'click': {
      const x = typeof rawStep.x === 'number' ? Math.round(rawStep.x) : null
      const y = typeof rawStep.y === 'number' ? Math.round(rawStep.y) : null
      return x !== null && y !== null ? `点击页面坐标 (${x}, ${y})` : '点击页面'
    }
    case 'double_click': {
      const x = typeof rawStep.x === 'number' ? Math.round(rawStep.x) : null
      const y = typeof rawStep.y === 'number' ? Math.round(rawStep.y) : null
      return x !== null && y !== null ? `双击页面坐标 (${x}, ${y})` : '双击页面'
    }
    case 'press_element':
      return typeof rawStep.elementId === 'number'
        ? `点击元素 #${rawStep.elementId}`
        : '点击页面元素'
    case 'focus_element':
      return typeof rawStep.elementId === 'number'
        ? `聚焦元素 #${rawStep.elementId}`
        : '聚焦页面元素'
    case 'scroll': {
      const dy = typeof rawStep.deltaY === 'number' ? rawStep.deltaY : 0
      return dy >= 0 ? '向下滚动页面' : '向上滚动页面'
    }
    case 'drag':
      return '拖拽页面元素'
    case 'wait':
      return typeof rawStep.ms === 'number' ? `等待 ${rawStep.ms}ms` : '等待页面响应'
    default:
      return '执行桌面操作'
  }
}

export function formatDesktopReplayStepLabel(
  name: DesktopAutomationToolName,
  input: Record<string, unknown>,
  parsedOutput: Record<string, unknown> | null
): string {
  if (name === 'desktop_open') {
    const rawTarget = typeof input.target === 'string' ? sanitizeUrlForDisplay(input.target) : ''
    return rawTarget ? `切换到 ${rawTarget}` : '打开目标应用'
  }
  if (name === 'desktop_observe') {
    const app =
      (typeof input.app === 'string' && input.app.trim()) ||
      (typeof parsedOutput?.targetApp === 'string' && parsedOutput.targetApp.trim()) ||
      (typeof parsedOutput?.frontmostApp === 'string' && parsedOutput.frontmostApp.trim()) ||
      ''
    return app ? `观察 ${app} 界面` : '观察当前屏幕'
  }
  if (name === 'desktop_guide') {
    const count = Array.isArray(input.shapes) ? input.shapes.length : 0
    return count > 0 ? `屏幕视觉标注（${count} 项）` : '屏幕视觉标注'
  }
  if (name === 'desktop_stop') {
    return '停止桌面操控并释放按键'
  }
  const steps = Array.isArray(input.steps)
    ? input.steps.filter(
        (s): s is Record<string, unknown> =>
          Boolean(s) && typeof s === 'object' && !Array.isArray(s)
      )
    : []
  if (steps.length === 0) return '执行桌面操作'
  const firstLabel = formatSingleActStep(steps[0])
  return steps.length > 1 ? `${firstLabel}（共 ${steps.length} 步）` : firstLabel
}

function parseOutputContent(output: ToolResultContent | undefined): {
  parsedOutput: Record<string, unknown> | null
  images: ImageBlock[]
} {
  if (!output) return { parsedOutput: null, images: [] }
  if (typeof output === 'string') {
    const decoded = decodeStructuredToolResult(output)
    return {
      parsedOutput: decoded && !Array.isArray(decoded) ? decoded : null,
      images: []
    }
  }
  if (Array.isArray(output)) {
    const images = output.filter((b): b is ImageBlock => b.type === 'image')
    const firstText = output.find((b) => b.type === 'text')
    const decoded =
      firstText && firstText.type === 'text' ? decodeStructuredToolResult(firstText.text) : null
    return {
      parsedOutput: decoded && !Array.isArray(decoded) ? decoded : null,
      images
    }
  }
  return { parsedOutput: null, images: [] }
}

function extractDurationMs(parsedOutput: Record<string, unknown> | null): number | undefined {
  if (!parsedOutput) return undefined
  if (typeof parsedOutput.durationMs === 'number' && Number.isFinite(parsedOutput.durationMs)) {
    return parsedOutput.durationMs
  }
  if (Array.isArray(parsedOutput.outcomes)) {
    let sum = 0
    let hasAny = false
    for (const o of parsedOutput.outcomes) {
      if (
        o &&
        typeof o === 'object' &&
        typeof (o as Record<string, unknown>).durationMs === 'number'
      ) {
        sum += (o as Record<string, unknown>).durationMs as number
        hasAny = true
      }
    }
    if (hasAny) return sum
  }
  return undefined
}

export function extractDesktopExecutionTrace(
  blocks: ContentBlock[],
  toolResults?: Map<string, { content: ToolResultContent; isError?: boolean }>,
  liveToolCallMap?: Map<string, ToolCallState>
): DesktopExecutionTrace {
  const steps: DesktopReplayStep[] = []
  const targetAppSet = new Set<string>()
  let mode: DesktopExecutionMode | null = null
  let hasEmergencyStop = false
  let hasUserPause = false
  let totalDuration = 0
  let hasAnyDuration = false

  for (const block of blocks) {
    if (block.type !== 'tool_use' || !isDesktopAutomationTool(block.name)) continue
    const tool = block.name
    const rawInput =
      block.input && typeof block.input === 'object' && !Array.isArray(block.input)
        ? (block.input as Record<string, unknown>)
        : {}
    const resultEntry = toolResults?.get(block.id)
    const liveCall = liveToolCallMap?.get(block.id)
    const effectiveOutput = resultEntry?.content ?? liveCall?.output
    const { parsedOutput, images } = parseOutputContent(effectiveOutput)

    if (
      parsedOutput?.mode === 'background' ||
      parsedOutput?.mode === 'drive' ||
      parsedOutput?.mode === 'guide' ||
      parsedOutput?.mode === 'dry-run'
    ) {
      mode = parsedOutput.mode
    }

    const targetApp =
      (tool === 'desktop_open' && typeof rawInput.target === 'string'
        ? sanitizeUrlForDisplay(rawInput.target)
        : null) ||
      (typeof rawInput.app === 'string' && rawInput.app.trim() ? rawInput.app.trim() : null) ||
      (typeof parsedOutput?.targetApp === 'string' && parsedOutput.targetApp.trim()
        ? parsedOutput.targetApp.trim()
        : null) ||
      (typeof parsedOutput?.frontmostApp === 'string' && parsedOutput.frontmostApp.trim()
        ? parsedOutput.frontmostApp.trim()
        : null)

    if (targetApp && !/^https?:\/\//i.test(targetApp)) {
      targetAppSet.add(targetApp)
    }

    if (tool === 'desktop_stop' || parsedOutput?.abortedByEmergencyStop === true) {
      hasEmergencyStop = true
    }
    if (parsedOutput?.pausedForUser === true) {
      hasUserPause = true
    }

    const errorMessage =
      (typeof parsedOutput?.error === 'string' && parsedOutput.error.trim()
        ? parsedOutput.error.trim()
        : undefined) || (liveCall?.error ? String(liveCall.error) : undefined)

    let status: DesktopReplayStep['status'] = 'completed'
    if (
      liveCall?.status === 'running' ||
      liveCall?.status === 'streaming' ||
      liveCall?.status === 'pending_approval'
    ) {
      status = 'running'
    } else if (parsedOutput?.pausedForUser === true) {
      status = 'paused'
    } else if (resultEntry?.isError || parsedOutput?.ok === false || Boolean(errorMessage)) {
      status = 'error'
    } else if (!resultEntry && !liveCall) {
      status = 'running'
    }

    const durationMs = extractDurationMs(parsedOutput)
    if (durationMs !== undefined) {
      totalDuration += durationMs
      hasAnyDuration = true
    }

    const rawActSteps =
      tool === 'desktop_act' && Array.isArray(rawInput.steps)
        ? rawInput.steps.filter(
            (s): s is Record<string, unknown> =>
              Boolean(s) && typeof s === 'object' && !Array.isArray(s)
          )
        : []
    const subSteps = rawActSteps.length > 1 ? rawActSteps.map(formatSingleActStep) : []

    steps.push({
      id: `replay-${block.id}`,
      toolUseId: block.id,
      index: steps.length + 1,
      tool,
      label: formatDesktopReplayStepLabel(tool, rawInput, parsedOutput),
      subSteps,
      targetApp,
      status,
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(errorMessage ? { error: errorMessage } : {}),
      images,
      sanitizedInput: sanitizeDesktopToolInput(tool, rawInput),
      parsedOutput
    })
  }

  const totalSteps = steps.length
  const completedSteps = steps.filter((s) => s.status === 'completed').length
  const failedSteps = steps.filter((s) => s.status === 'error').length
  const runningSteps = steps.filter((s) => s.status === 'running').length

  let status: DesktopExecutionTrace['status'] = 'completed'
  if (runningSteps > 0) status = 'running'
  else if (hasEmergencyStop) status = 'aborted'
  else if (failedSteps > 0 && completedSteps === 0) status = 'error'
  else if (failedSteps > 0) status = 'partial_error'

  return {
    steps,
    targetApps: Array.from(targetAppSet),
    mode,
    totalSteps,
    completedSteps,
    failedSteps,
    ...(hasAnyDuration ? { totalDurationMs: totalDuration } : {}),
    status,
    hasEmergencyStop,
    hasUserPause
  }
}
