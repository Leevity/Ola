import type { DesktopExecutionMode } from '../../../../shared/desktop-automation'
import {
  DESKTOP_WORKFLOW_PARAM_KEY_RE,
  type DesktopWorkflowBlueprint,
  type DesktopWorkflowParameter,
  type DesktopWorkflowStepBlueprint,
  isValidDesktopSkillName
} from '../../../../shared/desktop-workflow-skill'
import {
  type DesktopExecutionTrace,
  type DesktopReplayStep,
  sanitizeUrlForDisplay
} from '@renderer/components/chat/desktop-replay-trace'

export interface DesktopWorkflowDraft {
  blueprint: DesktopWorkflowBlueprint
  skillMd: string
  workflowJson: string
}

function slugify(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || 'desktop-workflow'
}

function sanitizeYamlSingleLine(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

function stripPixelCoords(text: string): string {
  return text
    .replace(/\(\s*\d+\s*,\s*\d+\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function extractActKind(step: DesktopReplayStep): string | undefined {
  const steps = step.sanitizedInput.steps
  if (!Array.isArray(steps) || steps.length === 0) return undefined
  const first = steps[0]
  if (
    first &&
    typeof first === 'object' &&
    typeof (first as Record<string, unknown>).kind === 'string'
  ) {
    return (first as Record<string, unknown>).kind as string
  }
  return undefined
}

function stepToSemanticIntent(
  step: DesktopReplayStep,
  targetAppParam: boolean,
  targetUrlParam: boolean
): {
  intent: string
  actionKind?: string
  targetHint?: string
  expectedOutcome?: string
  requiresForeground?: boolean
} {
  if (step.tool === 'desktop_open') {
    const rawTarget =
      typeof step.sanitizedInput.target === 'string' ? step.sanitizedInput.target : ''
    const isUrl = /^https?:\/\//i.test(rawTarget)
    const hint = isUrl
      ? targetUrlParam
        ? '{{target_url}}'
        : sanitizeUrlForDisplay(rawTarget)
      : targetAppParam
        ? '{{target_app}}'
        : rawTarget || '{{target_app}}'
    return {
      intent: isUrl ? `打开目标网页 ${hint}` : `激活并切换到目标应用 ${hint}`,
      actionKind: 'open',
      targetHint: hint,
      expectedOutcome: '目标应用或页面已置顶可见'
    }
  }
  if (step.tool === 'desktop_observe') {
    const hint = targetAppParam ? '{{target_app}}' : (step.targetApp ?? undefined)
    return {
      intent: hint ? `观察 ${hint} 当前界面并定位目标区域` : '观察当前屏幕界面并确认状态',
      actionKind: 'observe',
      ...(hint ? { targetHint: hint } : {}),
      expectedOutcome: '获取最新截屏与界面元素信息'
    }
  }
  if (step.tool === 'desktop_guide') {
    return {
      intent: '在屏幕上标注关键视觉引导位置',
      actionKind: 'guide',
      expectedOutcome: '用户可直观看到屏幕标注'
    }
  }
  if (step.tool === 'desktop_stop') {
    return {
      intent: '停止桌面操控并释放按键状态',
      actionKind: 'stop'
    }
  }

  const kind = extractActKind(step)
  switch (kind) {
    case 'click':
    case 'double_click':
      return {
        intent: '根据当前截屏定位目标项并执行像素点击（不硬编码历史坐标）',
        actionKind: 'click',
        expectedOutcome: '目标项被激活或进入详情视图',
        requiresForeground: true
      }
    case 'press_element':
      return {
        intent: '通过无障碍元素树点击目标控件',
        actionKind: 'press_element',
        expectedOutcome: '目标控件响应点击'
      }
    case 'type_text':
    case 'type_element':
      return {
        intent: '在目标输入框中填入所需内容（内容由用户任务动态提供，绝不固化明文）',
        actionKind: 'type',
        expectedOutcome: '输入框已接收预期内容'
      }
    case 'press_key': {
      const first = Array.isArray(step.sanitizedInput.steps)
        ? (step.sanitizedInput.steps[0] as Record<string, unknown> | undefined)
        : undefined
      const keys = Array.isArray(first?.keys)
        ? first.keys.filter((k): k is string => typeof k === 'string').join('+')
        : ''
      return {
        intent: keys ? `发送快捷键 ${keys}` : '发送键盘快捷键',
        actionKind: 'press_key',
        expectedOutcome: '快捷键对应的界面行为生效'
      }
    }
    case 'scroll':
      return {
        intent: '滚动当前页面以浏览更多内容',
        actionKind: 'scroll',
        expectedOutcome: '目标内容滚动至可见区域'
      }
    default:
      return {
        intent: stripPixelCoords(step.label) || '执行桌面交互动作',
        ...(kind ? { actionKind: kind } : {})
      }
  }
}

export function renderDesktopWorkflowSkillMd(blueprint: DesktopWorkflowBlueprint): string {
  const safeName = isValidDesktopSkillName(blueprint.name)
    ? blueprint.name
    : slugify(blueprint.name)
  const safeDescription =
    sanitizeYamlSingleLine(blueprint.description) ||
    `通过桌面操控复用 ${blueprint.sourceApps.join(' / ') || '桌面应用'} 标准流程。`

  const lines: string[] = [
    '---',
    `name: ${safeName}`,
    `description: ${safeDescription}`,
    '---',
    '',
    '# 适用场景',
    safeDescription,
    ''
  ]

  if (blueprint.parameters.length > 0) {
    lines.push('# 可替换参数')
    for (const param of blueprint.parameters) {
      lines.push(
        `- \`${param.key}\`（默认：\`${param.example}\`）：${param.description || param.label}`
      )
    }
    lines.push('')
  }

  lines.push('# 标准执行骨架')
  for (const step of blueprint.steps) {
    const fgTag = step.requiresForeground ? '（需前台接管）' : ''
    const outcome = step.expectedOutcome ? `；预期结果：${step.expectedOutcome}` : ''
    lines.push(`${step.index}. **${step.intent}**${fgTag}：使用 \`${step.tool}\`${outcome}。`)
  }
  lines.push('')

  if (blueprint.pitfalls.length > 0) {
    lines.push('# 关键避坑与回退策略')
    for (const pitfall of blueprint.pitfalls) {
      lines.push(`- ${pitfall}`)
    }
    lines.push('')
  }

  lines.push('# 结构化参考蓝图')
  lines.push(
    `同目录 \`workflow.json\` 记录了本次沉淀的结构化步骤模板与参数定义，需要核对步骤结构时可通过 \`Skill(SkillName="${safeName}", FileName="workflow.json")\` 按需加载。`
  )

  return lines.join('\n')
}

export function buildDesktopWorkflowDraft(
  trace: DesktopExecutionTrace,
  context: { userPrompt?: string; assistantSummary?: string } = {}
): DesktopWorkflowDraft {
  const rawSteps = trace.steps.filter((s) => s.tool !== 'desktop_stop')

  // 1. Detect pitfalls before cleaning failed attempts
  const pitfalls: string[] = []
  const hadFailedPressElement = rawSteps.some(
    (s) => s.status === 'error' && s.tool === 'desktop_act' && extractActKind(s) === 'press_element'
  )
  const hadSucceededClick = rawSteps.some(
    (s) => s.status === 'completed' && s.tool === 'desktop_act' && extractActKind(s) === 'click'
  )
  if (hadFailedPressElement && hadSucceededClick) {
    pitfalls.push(
      'Web 应用（Chrome/Electron）中 `press_element` 常无法触发列表行点击，优先计算元素中心像素坐标执行 `click`。'
    )
  }
  pitfalls.push(
    '切勿硬编码历史录制时的绝对像素坐标，始终以当前 `desktop_observe(include_frame=true)` 截屏为准。'
  )
  pitfalls.push('涉及发送、删除、付款或登录密码输入等高风险操作必须暂停并交由用户确认。')

  // 2. Clean superseded failed retries and consecutive redundant desktop_observe
  const cleanedSteps: DesktopReplayStep[] = []
  for (let i = 0; i < rawSteps.length; i++) {
    const cur = rawSteps[i]
    if (cur.status === 'error') {
      const hasLaterSuccessSameTool = rawSteps
        .slice(i + 1)
        .some((next) => next.tool === cur.tool && next.status === 'completed')
      if (hasLaterSuccessSameTool) continue
    }
    if (
      cur.tool === 'desktop_observe' &&
      cleanedSteps.length > 0 &&
      cleanedSteps[cleanedSteps.length - 1].tool === 'desktop_observe'
    ) {
      continue
    }
    cleanedSteps.push(cur)
  }

  // 3. Auto-extract parameters
  const parameters: DesktopWorkflowParameter[] = []
  const primaryApp = trace.targetApps[0] ?? null
  if (primaryApp) {
    parameters.push({
      key: 'target_app',
      label: '目标应用',
      example: primaryApp,
      description: '要激活和操控的桌面应用或浏览器名称'
    })
  }

  const openedUrlStep = cleanedSteps.find(
    (s) =>
      s.tool === 'desktop_open' &&
      typeof s.sanitizedInput.target === 'string' &&
      /^https?:\/\//i.test(s.sanitizedInput.target)
  )
  if (openedUrlStep && typeof openedUrlStep.sanitizedInput.target === 'string') {
    parameters.push({
      key: 'target_url',
      label: '目标网址',
      example: sanitizeUrlForDisplay(openedUrlStep.sanitizedInput.target),
      description: '要打开的目标网页地址（已自动去除敏感参数）'
    })
  }

  const hasTargetAppParam = parameters.some((p) => p.key === 'target_app')
  const hasTargetUrlParam = parameters.some((p) => p.key === 'target_url')

  const stepBlueprints: DesktopWorkflowStepBlueprint[] = cleanedSteps.map((step, idx) => {
    const semantic = stepToSemanticIntent(step, hasTargetAppParam, hasTargetUrlParam)
    return {
      index: idx + 1,
      tool: step.tool,
      ...semantic
    }
  })

  const appSlug = primaryApp ? slugify(primaryApp) : 'app'
  const defaultName = `desktop-${appSlug}-workflow`.slice(0, 64)
  const promptSnippet = context.userPrompt?.trim().slice(0, 80)
  const description = promptSnippet
    ? `复用桌面操控流程：${promptSnippet}（支持替换目标应用与参数）`
    : `通过桌面接管在 ${primaryApp ?? '目标应用'} 中执行标准化多步操作，支持参数化复用。`

  const recommendedMode: DesktopExecutionMode =
    stepBlueprints.some((s) => s.requiresForeground) || trace.mode === 'drive'
      ? 'drive'
      : (trace.mode ?? 'background')

  const blueprint: DesktopWorkflowBlueprint = {
    schemaVersion: 1,
    kind: 'desktop-workflow',
    name: defaultName,
    title: primaryApp ? `${primaryApp} 桌面流程` : '桌面操控流程',
    description: sanitizeYamlSingleLine(description),
    createdAt: Date.now(),
    sourceApps: trace.targetApps,
    recommendedMode,
    parameters,
    steps: stepBlueprints,
    pitfalls
  }

  return {
    blueprint,
    skillMd: renderDesktopWorkflowSkillMd(blueprint),
    workflowJson: JSON.stringify(blueprint, null, 2)
  }
}

export function rebuildDraftFromBlueprint(
  blueprint: DesktopWorkflowBlueprint
): DesktopWorkflowDraft {
  const sanitizedParams = blueprint.parameters
    .filter((p) => p.key && DESKTOP_WORKFLOW_PARAM_KEY_RE.test(p.key))
    .map((p) => ({
      key: p.key,
      label: p.label.trim() || p.key,
      example: p.example.trim(),
      description: p.description.trim()
    }))
  const normalized: DesktopWorkflowBlueprint = {
    ...blueprint,
    schemaVersion: 1,
    kind: 'desktop-workflow',
    parameters: sanitizedParams,
    steps: blueprint.steps.map((s, idx) => ({
      ...s,
      index: idx + 1,
      intent: stripPixelCoords(s.intent)
    }))
  }
  return {
    blueprint: normalized,
    skillMd: renderDesktopWorkflowSkillMd(normalized),
    workflowJson: JSON.stringify(normalized, null, 2)
  }
}

export interface RefineWorkflowResult {
  draft: DesktopWorkflowDraft
  refined: boolean
  note?: string
}

/**
 * Optional AI generalization: asks a model to generalize specific app/service names into
 * reusable parameters and semantic steps, returning strict JSON which is then rendered
 * deterministically via `rebuildDraftFromBlueprint`. Silently falls back to `draft` on failure.
 */
export async function refineDesktopWorkflowWithModel(
  draft: DesktopWorkflowDraft,
  _trace: DesktopExecutionTrace,
  userPrompt: string | undefined,
  invokeModel?: (prompt: string) => Promise<string>
): Promise<RefineWorkflowResult> {
  if (!invokeModel) {
    return { draft, refined: false, note: 'No model configured; kept deterministic draft.' }
  }
  try {
    const systemPrompt = [
      'You generalize a desktop automation workflow blueprint into a reusable, parameterized JSON.',
      'Return ONLY valid JSON with keys: name (lowercase a-z0-9-), description (<=200 chars), parameters (array of {key, label, example, description}), steps (array of {index, intent, tool, actionKind?, targetHint?, expectedOutcome?, requiresForeground?}), pitfalls (string[]).',
      'NEVER include passwords, plaintext typed input, or hardcoded pixel coordinates.',
      `User goal: ${userPrompt ?? 'N/A'}`,
      `Current blueprint JSON:\n${draft.workflowJson}`
    ].join('\n\n')

    const raw = await invokeModel(systemPrompt)
    const jsonMatch = raw.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return { draft, refined: false, note: 'Model output was not JSON.' }
    const parsed = JSON.parse(jsonMatch[0]) as Partial<DesktopWorkflowBlueprint>
    const nextBlueprint: DesktopWorkflowBlueprint = {
      ...draft.blueprint,
      ...(typeof parsed.name === 'string' && isValidDesktopSkillName(parsed.name)
        ? { name: parsed.name }
        : {}),
      ...(typeof parsed.description === 'string' && parsed.description.trim()
        ? { description: sanitizeYamlSingleLine(parsed.description) }
        : {}),
      ...(Array.isArray(parsed.parameters) ? { parameters: parsed.parameters } : {}),
      ...(Array.isArray(parsed.steps) && parsed.steps.length > 0 ? { steps: parsed.steps } : {}),
      ...(Array.isArray(parsed.pitfalls) && parsed.pitfalls.length > 0
        ? { pitfalls: parsed.pitfalls.filter((p): p is string => typeof p === 'string') }
        : {})
    }
    return {
      draft: rebuildDraftFromBlueprint(nextBlueprint),
      refined: true
    }
  } catch {
    return { draft, refined: false, note: 'AI refinement failed; kept deterministic draft.' }
  }
}

/**
 * Renderer helper that resolves Ola's active/fast provider and calls
 * `refineDesktopWorkflowWithModel` with a single non-thinking streaming turn.
 */
export async function invokeDesktopWorkflowRefiner(
  draft: DesktopWorkflowDraft,
  trace: DesktopExecutionTrace,
  userPrompt?: string
): Promise<RefineWorkflowResult> {
  const [{ nanoid }, { useProviderStore }] = await Promise.all([
    import('nanoid'),
    import('@renderer/stores/provider-store')
  ])
  const providerStore = useProviderStore.getState()
  const providerConfig =
    providerStore.getFastProviderConfig() ?? providerStore.getActiveProviderConfig()
  if (!providerConfig) {
    return { draft, refined: false, note: 'No active AI provider configured.' }
  }

  const [
    { streamTsProviderTurn },
    { isTsRuntimeAvailable, streamTsRuntimeTextTurn },
    { resolveTsRuntimeModelBinding },
    { resolveAuxiliaryRunSessionId }
  ] = await Promise.all([
    import('@renderer/lib/ipc/agent-bridge'),
    import('@renderer/lib/ipc/ts-runtime-bridge'),
    import('@renderer/lib/ipc/ts-runtime-model-binding'),
    import('@renderer/lib/ipc/auxiliary-run-session')
  ])

  return refineDesktopWorkflowWithModel(draft, trace, userPrompt, async (promptText) => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 25_000)
    const systemPrompt =
      'You are a desktop automation workflow generalizer. Respond with valid JSON only, no markdown fences.'
    let fullText = ''
    try {
      const binding = resolveTsRuntimeModelBinding(providerConfig)
      if (binding && (await isTsRuntimeAvailable())) {
        const sessionId = await resolveAuxiliaryRunSessionId(
          binding.workspaceId,
          providerConfig.sessionId
        )
        if (!sessionId) throw new Error('TS_RUNTIME_TEXT_SESSION_REQUIRED')
        for await (const event of streamTsRuntimeTextTurn({
          workspaceId: binding.workspaceId,
          sessionId,
          modelSource: binding.modelSource,
          modelOptions: { systemPrompt, thinking: { type: 'disabled' } },
          prompt: promptText,
          signal: controller.signal
        })) {
          if (controller.signal.aborted) break
          if (event.type === 'text_delta' && event.text) {
            fullText += event.text
          } else if (event.type === 'error') {
            throw new Error(event.error?.message ?? 'Stream error')
          }
        }
      } else {
        for await (const event of streamTsProviderTurn({
          messages: [
            {
              id: nanoid(),
              role: 'user',
              content: promptText,
              createdAt: Date.now()
            }
          ],
          tools: [],
          provider: { ...providerConfig, systemPrompt },
          signal: controller.signal
        })) {
          if (controller.signal.aborted) break
          if (event.type === 'text_delta' && event.text) {
            fullText += event.text
          } else if (event.type === 'error') {
            throw new Error(event.error?.message ?? 'Stream error')
          }
        }
      }
      return fullText
    } finally {
      clearTimeout(timeout)
    }
  })
}
