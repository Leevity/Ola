import type {
  DesktopActStep,
  DesktopAutomationToolName,
  DesktopAxCoverage
} from '../../shared/desktop-automation'
import type { AxElement } from '../../shared/freefall-protocol'
import type { GateCommand } from './safety-gate'

export function formatHudActionLabel(
  tool: DesktopAutomationToolName,
  params?: { targetApp?: string | null; target?: string; steps?: DesktopActStep[] }
): string {
  if (tool === 'desktop_open') {
    const target = params?.target || params?.targetApp || '目标应用'
    return `正在切换到 ${target}…`
  }
  if (tool === 'desktop_observe') {
    const app = params?.targetApp || '当前屏幕'
    return `正在查看 ${app}…`
  }
  if (tool === 'desktop_guide') {
    return '正在标注屏幕位置…'
  }
  if (tool === 'desktop_stop') {
    return '正在停止桌面操作…'
  }
  const first = params?.steps?.[0]
  if (!first) return '正在执行桌面操作…'
  switch (first.kind) {
    case 'type_text':
    case 'type_element':
      return `正在输入内容（${first.text.length} 字符）`
    case 'press_key':
      return `正在按下 ${first.keys.join('+')}`
    case 'scroll':
      return first.deltaY >= 0 ? '正在向下滚动页面' : '正在向上滚动页面'
    case 'click':
    case 'double_click':
    case 'press_element':
      return '正在点击页面元素'
    case 'focus_element':
      return '正在聚焦页面元素'
    case 'drag':
      return '正在拖拽页面元素'
    case 'wait':
      return '正在等待页面响应…'
  }
}

const BROWSER_APP_KEYWORDS = [
  'chrome',
  'chromium',
  'edge',
  'brave',
  'arc',
  'safari',
  'firefox',
  'vivaldi',
  'opera'
]

const WEB_CONTENT_ROLES = new Set([
  'AXWebArea',
  'AXLink',
  'AXHeading',
  'AXStaticText',
  'AXTextArea',
  'AXRow',
  'AXCell',
  'AXTable',
  'AXList'
])

export function isBrowserAppName(appName: string | null | undefined): boolean {
  if (!appName) return false
  const lower = appName.toLowerCase()
  return BROWSER_APP_KEYWORDS.some((kw) => lower.includes(kw))
}

export function classifyAxCoverage(
  elements: AxElement[],
  targetApp: string | null
): DesktopAxCoverage {
  if (elements.length === 0) return 'empty'
  if (isBrowserAppName(targetApp)) {
    const hasWebContent = elements.some((el) => WEB_CONTENT_ROLES.has(el.role))
    if (!hasWebContent && elements.length <= 25) {
      return 'chrome_shell_only'
    }
  }
  return 'full'
}

export class AsyncSerialMutex {
  private queue: Array<() => void> = []
  private locked = false

  get pendingCount(): number {
    return this.queue.length + (this.locked ? 1 : 0)
  }

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }

  private acquire(): Promise<void> {
    if (!this.locked) {
      this.locked = true
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      this.queue.push(resolve)
    })
  }

  private release(): void {
    const next = this.queue.shift()
    if (next) {
      next()
    } else {
      this.locked = false
    }
  }
}

export function stepToWireLine(step: DesktopActStep): string {
  switch (step.kind) {
    case 'press_element':
      return `press #${step.elementId}`
    case 'type_element':
      return `type #${step.elementId} ${JSON.stringify(step.text)}`
    case 'focus_element':
      return `focus #${step.elementId}`
    case 'click':
      return step.button === 'right'
        ? `rightclick ${step.x} ${step.y}`
        : `click ${step.x} ${step.y}`
    case 'double_click':
      return `double ${step.x} ${step.y}`
    case 'drag':
      return `drag ${step.fromX} ${step.fromY} ${step.toX} ${step.toY}`
    case 'scroll':
      return `scroll ${step.x} ${step.y} ${step.deltaX ?? 0} ${step.deltaY}`
    case 'press_key':
      return `press ${step.keys.join('+')}`
    case 'type_text':
      return `type ${JSON.stringify(step.text)}`
    case 'wait':
      return `wait ${step.ms}`
  }
}

export function stepToGateCommand(
  step: DesktopActStep,
  findElementById: (id: number) => AxElement | undefined
): GateCommand {
  const raw = stepToWireLine(step)
  switch (step.kind) {
    case 'press_element':
      return {
        verb: 'el_press',
        raw,
        element: findElementById(step.elementId)
      }
    case 'type_element':
      return {
        verb: 'el_type',
        raw,
        text: step.text,
        element: findElementById(step.elementId)
      }
    case 'focus_element':
      return {
        verb: 'el_focus',
        raw,
        element: findElementById(step.elementId)
      }
    case 'click':
      return { verb: 'click', raw }
    case 'double_click':
      return { verb: 'double', raw }
    case 'drag':
      return { verb: 'drag', raw }
    case 'scroll':
      return { verb: 'scroll', raw }
    case 'press_key':
      return { verb: 'press', raw, keys: step.keys }
    case 'type_text':
      return { verb: 'type', raw, text: step.text }
    case 'wait':
      return { verb: 'wait', raw }
  }
}

export function redactStepSummary(step: DesktopActStep): string {
  switch (step.kind) {
    case 'type_element':
      return `type #${step.elementId} (${step.text.length} chars)`
    case 'type_text':
      return `type_text (${step.text.length} chars)`
    case 'press_element':
      return `press #${step.elementId}`
    case 'focus_element':
      return `focus #${step.elementId}`
    case 'press_key':
      return `press ${step.keys.join('+')}`
    case 'click':
      return `click (${step.x}, ${step.y})`
    case 'double_click':
      return `double_click (${step.x}, ${step.y})`
    case 'drag':
      return `drag (${step.fromX},${step.fromY}) -> (${step.toX},${step.toY})`
    case 'scroll':
      return `scroll (${step.x}, ${step.y}) dy=${step.deltaY}`
    case 'wait':
      return `wait ${step.ms}ms`
  }
}
