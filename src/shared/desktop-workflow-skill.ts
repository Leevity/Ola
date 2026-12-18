/**
 * Shared Desktop Workflow Skill blueprint contracts.
 * Zero Electron / React / Node dependencies — shared across Main, Renderer, and Tests.
 */

import type { DesktopAutomationToolName, DesktopExecutionMode } from './desktop-automation'

export const DESKTOP_WORKFLOW_SKILL_NAME_RE = /^[a-z0-9-]+$/
export const DESKTOP_WORKFLOW_PARAM_KEY_RE = /^[a-z0-9_]+$/
export const DESKTOP_WORKFLOW_FILENAME = 'workflow.json'

export interface DesktopWorkflowParameter {
  /** Placeholder key: lowercase letters, digits, and underscores only (e.g. target_app) */
  key: string
  /** Human-readable label (e.g. "Target App") */
  label: string
  /** Sanitized default example value (e.g. "Google Chrome") */
  example: string
  /** Description of parameter purpose */
  description: string
}

/** Reserved for Phase 5 Fast-Path Replay (optional semantic AX anchor). */
export interface DesktopWorkflowAnchorSelector {
  role?: string
  title?: string
  identifier?: string
}

export interface DesktopWorkflowStepBlueprint {
  index: number
  /** Semantic action intent (never hardcoded absolute pixel coordinates) */
  intent: string
  tool: DesktopAutomationToolName
  /** Optional recommended primitive: open | observe | click | press_key | scroll | type | guide */
  actionKind?: string
  /** Parameterized target hint (e.g. "{{target_app}}") */
  targetHint?: string
  /** Expected visual/state verification after this step */
  expectedOutcome?: string
  /** Whether this step typically requires foreground takeover (e.g. Web pixel click) */
  requiresForeground?: boolean
  /** Reserved for Phase 5 deterministic fast-path replay */
  anchorSelector?: DesktopWorkflowAnchorSelector
}

export interface DesktopWorkflowBlueprint {
  schemaVersion: 1
  kind: 'desktop-workflow'
  name: string
  title: string
  description: string
  createdAt: number
  sourceApps: string[]
  recommendedMode: DesktopExecutionMode
  parameters: DesktopWorkflowParameter[]
  steps: DesktopWorkflowStepBlueprint[]
  /** Distilled pitfalls / fallback strategies */
  pitfalls: string[]
}

export function isValidDesktopSkillName(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length >= 1 &&
    name.length <= 64 &&
    DESKTOP_WORKFLOW_SKILL_NAME_RE.test(name)
  )
}
