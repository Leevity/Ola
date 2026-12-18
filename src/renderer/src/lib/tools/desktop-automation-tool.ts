import { toolRegistry } from '../agent/tool-registry'
import type { ToolHandler } from './tool-types'

function mainRuntimeOnlyExecute(toolName: string): Promise<string> {
  return Promise.resolve(
    JSON.stringify({
      ok: false,
      error: `${toolName} executes in the Main TS runtime.`
    })
  )
}

const desktopObserveHandler: ToolHandler = {
  definition: {
    name: 'desktop_observe',
    description:
      'Observe the desktop: returns the latest screen frame metadata, live accessibility elements (#N), active mode, frontmost app, and frames_held status. Read-only and never injects input.',
    inputSchema: {
      type: 'object',
      properties: {
        include_frame: { type: 'boolean' },
        app: { type: 'string', maxLength: 128 }
      },
      additionalProperties: false
    }
  },
  execute: () => mainRuntimeOnlyExecute('desktop_observe'),
  requiresApproval: () => false,
  capability: {
    readOnly: true,
    sideEffectFree: true,
    parallelizable: false,
    riskLevel: 'low',
    requiresApproval: false,
    source: 'core',
    owner: 'core',
    projectScoped: false
  }
}

const desktopGuideHandler: ToolHandler = {
  definition: {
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
    }
  },
  execute: () => mainRuntimeOnlyExecute('desktop_guide'),
  requiresApproval: () => false,
  capability: {
    readOnly: true,
    sideEffectFree: true,
    parallelizable: false,
    riskLevel: 'low',
    requiresApproval: false,
    source: 'core',
    owner: 'core',
    projectScoped: false
  }
}

const desktopStopHandler: ToolHandler = {
  definition: {
    name: 'desktop_stop',
    description:
      'Immediately stop any queued desktop automation actions and release all held mouse buttons and modifier keys.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', maxLength: 200 }
      },
      additionalProperties: false
    }
  },
  execute: () => mainRuntimeOnlyExecute('desktop_stop'),
  requiresApproval: () => false,
  capability: {
    readOnly: true,
    sideEffectFree: true,
    parallelizable: false,
    riskLevel: 'low',
    requiresApproval: false,
    source: 'core',
    owner: 'core',
    projectScoped: false
  }
}

const desktopActHandler: ToolHandler = {
  definition: {
    name: 'desktop_act',
    description:
      'Execute one or more structured desktop actions (element #N press/type/focus or pixel click/double_click/drag/scroll/press_key/type_text/wait) through TsSafetyGate and the ACP serial lock.',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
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
              text: { type: 'string', maxLength: 4000 },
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
    }
  },
  execute: () => mainRuntimeOnlyExecute('desktop_act'),
  requiresApproval: () => true,
  capability: {
    readOnly: false,
    sideEffectFree: false,
    parallelizable: false,
    riskLevel: 'high',
    requiresApproval: true,
    source: 'core',
    owner: 'core',
    projectScoped: false
  }
}

const desktopOpenHandler: ToolHandler = {
  definition: {
    name: 'desktop_open',
    description:
      'Open an application by name (localized names supported), folder path, or URL. Blocked in Guide mode and constrained to Private Mode target app when enabled.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', minLength: 1, maxLength: 512 }
      },
      required: ['target'],
      additionalProperties: false
    }
  },
  execute: () => mainRuntimeOnlyExecute('desktop_open'),
  requiresApproval: () => true,
  capability: {
    readOnly: false,
    sideEffectFree: false,
    parallelizable: false,
    riskLevel: 'medium',
    requiresApproval: true,
    source: 'core',
    owner: 'core',
    projectScoped: false
  }
}

export function registerDesktopAutomationTools(): void {
  toolRegistry.register(desktopObserveHandler)
  toolRegistry.register(desktopGuideHandler)
  toolRegistry.register(desktopStopHandler)
  toolRegistry.register(desktopActHandler)
  toolRegistry.register(desktopOpenHandler)
}
