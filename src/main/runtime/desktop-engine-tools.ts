/**
 * Five unified Main-owned desktop automation runtime tools backed by DesktopEngineService:
 *   - desktop_observe (read): latest frame + live AX elements + mode/frontmost/frames_held
 *   - desktop_act     (write): structured element/pixel actions through TsSafetyGate + ACP serial lock
 *   - desktop_open    (write): open an application, path, or URL
 *   - desktop_guide   (read): draw non-interactive visual guides (box/arrow/circle/label/clear)
 *   - desktop_stop    (read): immediately abort queued actions and release all held inputs
 */

import { stageRuntimeImageAsset } from '../../runtime/storage/runtime-image-assets'
import type { ToolContext, ToolDefinition } from '../../runtime/tools/tool-executor'
import type { DesktopActStep } from '../../shared/desktop-automation'
import type { InkDrawData, InkDrawShape } from '../../shared/freefall-protocol'
import { RuntimeError } from '../../shared/runtime/contracts'
import {
  type DesktopEngineService,
  formatHudActionLabel,
  getDesktopEngineService
} from '../desktop-engine/engine'

const MAX_STEPS_PER_CALL = 20
const MAX_TEXT_LENGTH = 4000
const MAX_ELEMENTS_RETURNED = 180

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function asFiniteNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RuntimeError('INVALID_TOOL_INPUT')
  }
  return value
}

function asNonEmptyString(value: unknown, maxLen = 512): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLen) {
    throw new RuntimeError('INVALID_TOOL_INPUT')
  }
  return value.trim()
}

export function parseDesktopActStep(raw: unknown): DesktopActStep {
  if (!isRecord(raw) || typeof raw.kind !== 'string') {
    throw new RuntimeError('INVALID_TOOL_INPUT')
  }
  switch (raw.kind) {
    case 'press_element':
      return { kind: 'press_element', elementId: asFiniteNumber(raw.elementId) }
    case 'type_element': {
      if (typeof raw.text !== 'string' || raw.text.length > MAX_TEXT_LENGTH) {
        throw new RuntimeError('INVALID_TOOL_INPUT')
      }
      return {
        kind: 'type_element',
        elementId: asFiniteNumber(raw.elementId),
        text: raw.text
      }
    }
    case 'focus_element':
      return { kind: 'focus_element', elementId: asFiniteNumber(raw.elementId) }
    case 'click': {
      const button = raw.button
      if (button !== undefined && button !== 'left' && button !== 'right' && button !== 'middle') {
        throw new RuntimeError('INVALID_TOOL_INPUT')
      }
      return {
        kind: 'click',
        x: asFiniteNumber(raw.x),
        y: asFiniteNumber(raw.y),
        ...(button ? { button } : {})
      }
    }
    case 'double_click':
      return {
        kind: 'double_click',
        x: asFiniteNumber(raw.x),
        y: asFiniteNumber(raw.y)
      }
    case 'drag':
      return {
        kind: 'drag',
        fromX: asFiniteNumber(raw.fromX),
        fromY: asFiniteNumber(raw.fromY),
        toX: asFiniteNumber(raw.toX),
        toY: asFiniteNumber(raw.toY)
      }
    case 'scroll':
      return {
        kind: 'scroll',
        x: asFiniteNumber(raw.x),
        y: asFiniteNumber(raw.y),
        ...(raw.deltaX !== undefined ? { deltaX: asFiniteNumber(raw.deltaX) } : {}),
        deltaY: asFiniteNumber(raw.deltaY)
      }
    case 'press_key': {
      if (
        !Array.isArray(raw.keys) ||
        raw.keys.length === 0 ||
        raw.keys.length > 6 ||
        raw.keys.some((k) => typeof k !== 'string' || !k.trim() || k.length > 32)
      ) {
        throw new RuntimeError('INVALID_TOOL_INPUT')
      }
      return { kind: 'press_key', keys: (raw.keys as string[]).map((k) => k.trim()) }
    }
    case 'type_text': {
      if (typeof raw.text !== 'string' || raw.text.length > MAX_TEXT_LENGTH) {
        throw new RuntimeError('INVALID_TOOL_INPUT')
      }
      return { kind: 'type_text', text: raw.text }
    }
    case 'wait': {
      const ms = asFiniteNumber(raw.ms)
      if (ms < 0 || ms > 10_000) throw new RuntimeError('INVALID_TOOL_INPUT')
      return { kind: 'wait', ms }
    }
    default:
      throw new RuntimeError('INVALID_TOOL_INPUT')
  }
}

export function parseDesktopActInput(raw: unknown): {
  steps: DesktopActStep[]
  context?: string
} {
  if (!isRecord(raw) || !Array.isArray(raw.steps) || raw.steps.length === 0) {
    throw new RuntimeError('INVALID_TOOL_INPUT')
  }
  if (raw.steps.length > MAX_STEPS_PER_CALL) {
    throw new RuntimeError('INVALID_TOOL_INPUT')
  }
  const steps = raw.steps.map(parseDesktopActStep)
  const context =
    typeof raw.context === 'string' && raw.context.trim()
      ? raw.context.trim().slice(0, 500)
      : undefined
  return { steps, ...(context ? { context } : {}) }
}

function parseInkDrawInput(raw: unknown): InkDrawData {
  if (!isRecord(raw)) throw new RuntimeError('INVALID_TOOL_INPUT')
  const rawShapes = raw.shapes
  if (!Array.isArray(rawShapes) || rawShapes.length > 24) {
    throw new RuntimeError('INVALID_TOOL_INPUT')
  }
  const ttlMs =
    typeof raw.ttl_ms === 'number' && Number.isFinite(raw.ttl_ms)
      ? Math.max(500, Math.min(raw.ttl_ms, 30_000))
      : undefined
  const shapes: InkDrawShape[] = []
  let clear = false
  for (const item of rawShapes) {
    if (!isRecord(item) || typeof item.kind !== 'string') {
      throw new RuntimeError('INVALID_TOOL_INPUT')
    }
    if (!['point', 'box', 'arrow', 'circle', 'label', 'clear'].includes(item.kind)) {
      throw new RuntimeError('INVALID_TOOL_INPUT')
    }
    if (item.kind === 'clear') {
      clear = true
    }
    shapes.push({
      shape: item.kind as InkDrawShape['shape'],
      ...(typeof item.x === 'number' && Number.isFinite(item.x) ? { x: item.x } : {}),
      ...(typeof item.y === 'number' && Number.isFinite(item.y) ? { y: item.y } : {}),
      ...(typeof item.width === 'number' && Number.isFinite(item.width) ? { w: item.width } : {}),
      ...(typeof item.height === 'number' && Number.isFinite(item.height)
        ? { h: item.height }
        : {}),
      ...(typeof item.toX === 'number' && Number.isFinite(item.toX) ? { x2: item.toX } : {}),
      ...(typeof item.toY === 'number' && Number.isFinite(item.toY) ? { y2: item.toY } : {}),
      ...(typeof item.radius === 'number' && Number.isFinite(item.radius)
        ? { radius: item.radius }
        : {}),
      ...(typeof item.label === 'string' ? { text: item.label.slice(0, 120) } : {}),
      ...(typeof item.color === 'string' ? { color: item.color.slice(0, 32) } : {}),
      ...(ttlMs !== undefined ? { duration_ms: ttlMs } : {})
    })
  }
  return { shapes, ...(clear ? { clear: true } : {}) }
}

export function createDesktopObserveTool(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition {
  return {
    name: 'desktop_observe',
    description:
      'Observe the desktop: returns the latest screen frame metadata, live accessibility elements (#N), active mode, frontmost app, and frames_held status. Read-only and never injects input. When targeting a background app while Ola is in front (e.g. Notes / 备忘录, Safari, Chrome), pass its localized or English name in `app` so macOS Accessibility queries that app directly without bringing it to the foreground.',
    inputSchema: {
      type: 'object',
      properties: {
        include_frame: { type: 'boolean' },
        app: {
          type: 'string',
          maxLength: 128,
          description:
            'Optional target app name (localized or English, e.g. "备忘录", "Notes", "Google Chrome") to query its accessibility tree directly in the background.'
        }
      },
      additionalProperties: false
    },
    effect: 'read',
    resources: async () => [],
    validate: (raw) => {
      if (raw === undefined || raw === null) return {}
      if (!isRecord(raw)) throw new RuntimeError('INVALID_TOOL_INPUT')
      return {
        includeFrame: raw.include_frame !== false,
        ...(typeof raw.app === 'string' && raw.app.trim()
          ? { app: raw.app.trim().slice(0, 128) }
          : {})
      }
    },
    execute: async (validated, context: ToolContext) => {
      if (context.signal.aborted) throw new RuntimeError('RUN_CANCELLED')
      const input = validated as { includeFrame?: boolean; app?: string }
      const stepId = engine.beginHudStep({
        runId: context.run.runId,
        workspaceId: context.run.workspaceId,
        tool: 'desktop_observe',
        targetApp: input.app ?? null,
        label: formatHudActionLabel('desktop_observe', { targetApp: input.app ?? null })
      })
      let stepOk = false
      try {
        const result = await engine.observe(input)
        stepOk = result.ok
        const output = JSON.stringify({
          ok: result.ok,
          mode: result.mode,
          frontmostApp: result.frontmostApp,
          targetApp: result.targetApp ?? null,
          targetFrontmost: result.targetFrontmost,
          axCoverage: result.axCoverage,
          requiresForegroundTakeover: result.requiresForegroundTakeover,
          framesHeld: result.framesHeld,
          elementCount: result.elements.length,
          elements: result.elements.slice(0, MAX_ELEMENTS_RETURNED),
          truncated: result.truncated || result.elements.length > MAX_ELEMENTS_RETURNED,
          ...(result.frame
            ? {
                frame: {
                  seq: result.frame.seq,
                  ts: result.frame.ts,
                  width: result.frame.width,
                  height: result.frame.height,
                  scale: result.frame.scale,
                  hasImage: result.frame.jpegBase64.length > 0
                }
              }
            : {}),
          ...(result.debug ? { debug: result.debug } : {}),
          ...(result.error ? { error: result.error } : {})
        })
        if (
          input.includeFrame !== false &&
          result.ok &&
          result.framesHeld.length === 0 &&
          result.frame?.jpegBase64
        ) {
          try {
            const asset = await stageRuntimeImageAsset({
              workspaceId: context.run.workspaceId,
              mimeType: 'image/jpeg',
              base64: result.frame.jpegBase64
            })
            return {
              output,
              images: [{ mimeType: 'image/jpeg', assetId: asset.assetId }]
            }
          } catch {
            // Fall back to text-only AX output if staging the frame asset fails.
          }
        }
        return output
      } finally {
        engine.finishHudStep(stepId, stepOk ? 'done' : 'failed')
      }
    }
  }
}

export function createDesktopGuideTool(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition {
  return {
    name: 'desktop_guide',
    description:
      'Draw visual guidance overlays (point, box, arrow, circle, label, or clear) on the screen without injecting any mouse or keyboard input.',
    inputSchema: {
      type: 'object',
      properties: {
        shapes: {
          type: 'array',
          maxItems: 24,
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['point', 'box', 'arrow', 'circle', 'label', 'clear']
              },
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' },
              toX: { type: 'number' },
              toY: { type: 'number' },
              radius: { type: 'number' },
              label: { type: 'string', maxLength: 120 },
              color: { type: 'string', maxLength: 32 }
            },
            required: ['kind'],
            additionalProperties: false
          }
        },
        ttl_ms: { type: 'number', minimum: 500, maximum: 30000 }
      },
      required: ['shapes'],
      additionalProperties: false
    },
    effect: 'read',
    resources: async () => [],
    validate: parseInkDrawInput,
    execute: async (validated, context: ToolContext) => {
      if (context.signal.aborted) throw new RuntimeError('RUN_CANCELLED')
      const stepId = engine.beginHudStep({
        runId: context.run.runId,
        workspaceId: context.run.workspaceId,
        tool: 'desktop_guide',
        label: formatHudActionLabel('desktop_guide')
      })
      let stepOk = false
      try {
        const res = await engine.drawGuide(validated as InkDrawData)
        stepOk = res.ok
        return JSON.stringify(res)
      } finally {
        engine.finishHudStep(stepId, stepOk ? 'done' : 'failed')
      }
    }
  }
}

export function createDesktopStopTool(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition {
  return {
    name: 'desktop_stop',
    description:
      'Immediately stop any queued desktop automation actions and release all held mouse buttons and modifier keys.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', maxLength: 200 }
      },
      additionalProperties: false
    },
    effect: 'read',
    resources: async () => [],
    validate: (raw) => {
      if (!isRecord(raw)) return { reason: 'agent requested stop' }
      return {
        reason:
          typeof raw.reason === 'string' && raw.reason.trim()
            ? raw.reason.trim().slice(0, 200)
            : 'agent requested stop'
      }
    },
    execute: async (validated) => {
      const { reason } = validated as { reason: string }
      return JSON.stringify(engine.stopExecution(reason))
    }
  }
}

export function createDesktopActTool(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition {
  return {
    name: 'desktop_act',
    description:
      'Execute one or more structured desktop actions (element #N press/type/focus or pixel click/double_click/drag/scroll/press_key/type_text/wait) through TsSafetyGate and the ACP serial lock. In Drive mode, if the target app is not frontmost call `desktop_open` first to bring it to the foreground; for web apps (e.g. Chrome/Gmail) where `press_element` often does not trigger DOM row clicks, prefer pixel `click` at the element center (x + w/2, y + h/2) or visual coordinates from `desktop_observe`. In Background mode, raw pixel click/double_click/drag are blocked — use element #N actions or call `desktop_open` first to bind the target background app before sending `press_key` or `type_text`.',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_STEPS_PER_CALL,
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: [
                  'press_element',
                  'type_element',
                  'focus_element',
                  'click',
                  'double_click',
                  'drag',
                  'scroll',
                  'press_key',
                  'type_text',
                  'wait'
                ]
              },
              elementId: { type: 'number' },
              text: { type: 'string', maxLength: MAX_TEXT_LENGTH },
              x: { type: 'number' },
              y: { type: 'number' },
              button: { type: 'string', enum: ['left', 'right', 'middle'] },
              fromX: { type: 'number' },
              fromY: { type: 'number' },
              toX: { type: 'number' },
              toY: { type: 'number' },
              deltaX: { type: 'number' },
              deltaY: { type: 'number' },
              keys: { type: 'array', items: { type: 'string', maxLength: 32 }, maxItems: 6 },
              ms: { type: 'number', minimum: 0, maximum: 10000 }
            },
            required: ['kind'],
            additionalProperties: false
          }
        },
        context: { type: 'string', maxLength: 500 }
      },
      required: ['steps'],
      additionalProperties: false
    },
    effect: 'write',
    validate: parseDesktopActInput,
    resources: async () => ['desktop:act'],
    execute: async (validated, context: ToolContext) => {
      if (context.signal.aborted) throw new RuntimeError('RUN_CANCELLED')
      const { steps, context: actionContext } = validated as ReturnType<typeof parseDesktopActInput>
      const stepId = engine.beginHudStep({
        runId: context.run.runId,
        workspaceId: context.run.workspaceId,
        tool: 'desktop_act',
        label: formatHudActionLabel('desktop_act', { steps })
      })
      let stepOk = false
      try {
        const currentMode = engine.getConfig().executionMode
        const usesRawPixelInput = steps.some(
          (s) => s.kind === 'click' || s.kind === 'double_click' || s.kind === 'drag'
        )
        const needsForegroundTakeover =
          currentMode === 'drive' || usesRawPixelInput || engine.isLastObserveRequiringTakeover()

        if (needsForegroundTakeover && !engine.hasTakeoverGrant(context.run.runId)) {
          if (context.run.unattended || !context.requestInteraction) {
            return JSON.stringify({
              ok: false,
              mode: currentMode,
              outcomes: [],
              requiresForegroundTakeover: true,
              error: 'Foreground takeover requires user confirmation in chat.'
            })
          }
          const targetApp = engine.getLastObserveTargetApp() ?? 'target application'
          const takeoverReason = `Foreground takeover requested for "${targetApp}" (${steps.length} step(s)).`
          const takeoverId = `desktop-takeover:${context.run.runId}:${Date.now()}`
          const takeoverResp = await context.requestInteraction({
            interactionId: takeoverId,
            kind: 'tool-approval',
            payload: {
              id: takeoverId,
              name: 'desktop_act',
              input: {
                desktopInteractionKind: 'takeover_confirm',
                targetApp,
                stepsCount: steps.length,
                approvalReason: takeoverReason
              },
              reason: takeoverReason,
              penetratesAutoApprove: false
            },
            version: '1'
          })
          const takeoverApproved =
            Boolean(takeoverResp) &&
            typeof takeoverResp === 'object' &&
            (takeoverResp as Record<string, unknown>).approved === true
          if (!takeoverApproved) {
            return JSON.stringify({
              ok: false,
              mode: currentMode,
              outcomes: [],
              requiresForegroundTakeover: true,
              error: 'User declined foreground takeover.'
            })
          }
          engine.grantTakeover(context.run.runId)
        }

        const preApproved = engine.consumePreApprovedAction(context.run.runId)
        const result = await engine.act(steps, {
          context: actionContext,
          unattended: context.run.unattended,
          preApproved,
          confirmPrompt: async (cmd, verdict) => {
            if (context.run.unattended || !context.requestInteraction) return false
            const interactionId = `desktop-safety:${context.run.runId}:${Date.now()}`
            const response = await context.requestInteraction({
              interactionId,
              kind: 'tool-approval',
              payload: {
                id: interactionId,
                name: 'desktop_act',
                input: {
                  command: cmd.raw,
                  approvalReason: verdict.reason
                },
                reason: verdict.reason,
                penetratesAutoApprove: verdict.penetratesAutoApprove
              },
              version: '1'
            })
            return (
              Boolean(response) &&
              typeof response === 'object' &&
              (response as Record<string, unknown>).approved === true
            )
          }
        })

        if (
          (result.pausedForUser || engine.isPausedForUser) &&
          !context.run.unattended &&
          context.requestInteraction
        ) {
          const pauseId = `desktop-paused:${context.run.runId}:${Date.now()}`
          const pauseReason =
            'Paused for user manual operation. Click approve to resume or deny to end this desktop task.'
          const pauseResp = await context.requestInteraction({
            interactionId: pauseId,
            kind: 'tool-approval',
            payload: {
              id: pauseId,
              name: 'desktop_act',
              input: {
                desktopInteractionKind: 'paused_for_user',
                approvalReason: pauseReason
              },
              reason: pauseReason,
              penetratesAutoApprove: true
            },
            version: '1'
          })
          const resumeApproved =
            Boolean(pauseResp) &&
            typeof pauseResp === 'object' &&
            (pauseResp as Record<string, unknown>).approved === true
          if (resumeApproved) {
            engine.resumeFromUserPause()
            const refreshed = await engine.observe({ includeFrame: true })
            return JSON.stringify({
              ...result,
              pausedForUser: false,
              resumedAfterUserPause: true,
              refreshedFrontmostApp: refreshed.frontmostApp,
              refreshedElementCount: refreshed.elements.length
            })
          }
          engine.stopExecution('user ended desktop task after pause')
          engine.revokeTakeover(context.run.runId)
          return JSON.stringify({
            ...result,
            ok: false,
            pausedForUser: true,
            endedByUser: true,
            error: 'Desktop task ended by user.'
          })
        }

        stepOk = result.ok
        return JSON.stringify(result)
      } finally {
        engine.finishHudStep(stepId, stepOk ? 'done' : 'failed')
      }
    }
  }
}

export function createDesktopOpenTool(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition {
  return {
    name: 'desktop_open',
    description:
      'Open or activate an application by name (localized names supported, e.g. "Google Chrome", "备忘录", "Notes", "终端", "Terminal"), folder path, or URL. In Drive mode, call `desktop_open` FIRST to bring the target app to the foreground before sending pixel `click` or keyboard actions. In Background mode, calling `desktop_open` on a running app binds it as the target for subsequent `desktop_act` keyboard/shortcut actions without moving the mouse or stealing focus. Blocked in Guide mode and constrained to Private Mode target app when enabled.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', minLength: 1, maxLength: 512 }
      },
      required: ['target'],
      additionalProperties: false
    },
    effect: 'write',
    validate: (raw) => {
      if (!isRecord(raw)) throw new RuntimeError('INVALID_TOOL_INPUT')
      return { target: asNonEmptyString(raw.target, 512) }
    },
    resources: async (validated) => [`desktop:open:${(validated as { target: string }).target}`],
    execute: async (validated, context: ToolContext) => {
      if (context.signal.aborted) throw new RuntimeError('RUN_CANCELLED')
      if (context.run.unattended) {
        return JSON.stringify({
          ok: false,
          error: 'desktop_open is blocked in unattended (IM/Cron) runs (Fail-Closed).'
        })
      }
      const { target } = validated as { target: string }
      const stepId = engine.beginHudStep({
        runId: context.run.runId,
        workspaceId: context.run.workspaceId,
        tool: 'desktop_open',
        targetApp: target,
        label: formatHudActionLabel('desktop_open', { target })
      })
      let stepOk = false
      try {
        const result = await engine.openTarget(target)
        stepOk = result.ok
        return JSON.stringify(result)
      } finally {
        engine.finishHudStep(stepId, stepOk ? 'done' : 'failed')
      }
    }
  }
}

export function createDesktopEngineReadOnlyTools(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition[] {
  return [
    createDesktopObserveTool(engine),
    createDesktopGuideTool(engine),
    createDesktopStopTool(engine)
  ]
}

export function createDesktopEngineWriteTools(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition[] {
  return [createDesktopActTool(engine), createDesktopOpenTool(engine)]
}

export function createDesktopEngineTools(
  engine: DesktopEngineService = getDesktopEngineService()
): ToolDefinition[] {
  return [...createDesktopEngineReadOnlyTools(engine), ...createDesktopEngineWriteTools(engine)]
}
