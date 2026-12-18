/**
 * Shared desktop automation contracts used across Main, Preload, Renderer, and Tests.
 * Zero Electron/React/Main imports.
 */

import type { AxElement, NativeCaptureMode, NativeInputMode } from './freefall-protocol'

export type DesktopExecutionMode = NativeInputMode

export type DesktopPlatformSupport = 'stable' | 'preview' | 'unsupported'

export type DesktopEngineState =
  | 'stopped'
  | 'starting'
  | 'ready'
  | 'paused_for_user'
  | 'sleeping'
  | 'error'
  | 'unsupported'

export type DesktopAxCoverage = 'full' | 'chrome_shell_only' | 'empty'

export type DesktopNativeBackend = 'macos-swift' | 'windows-rust' | 'linux-rust' | 'unsupported'

export type SafetyDecisionAction = 'allow' | 'confirm' | 'deny'

export interface DesktopPermissionsStatus {
  screenRecording: boolean
  accessibility: boolean
  postEvents: boolean
  inputMonitoring: boolean
  waylandPortalAvailable?: boolean
  guidance?: string
}

export interface DesktopAutomationConfig {
  executionMode: DesktopExecutionMode
  driveConsentGranted: boolean
  captureMode: NativeCaptureMode
  privateTargetApp: string | null
  excludedApps: string[]
  passwordMaskingEnabled: boolean
  doubleEscEmergencyStop: boolean
  confirmHighRisk: boolean
  fastModelRiskEvalEnabled: boolean
  riskThreshold: number
}

export const DEFAULT_DESKTOP_AUTOMATION_CONFIG: DesktopAutomationConfig = {
  executionMode: 'background',
  driveConsentGranted: false,
  captureMode: 'screen',
  privateTargetApp: null,
  excludedApps: [
    'com.1password.1password',
    'com.agilebits.onepassword7',
    'com.bitwarden.desktop',
    'com.apple.keychainaccess',
    'org.keepassxc.keepassxc'
  ],
  passwordMaskingEnabled: true,
  doubleEscEmergencyStop: true,
  confirmHighRisk: true,
  fastModelRiskEvalEnabled: false,
  riskThreshold: 0.6
}

export interface DesktopAuditEntry {
  id: string
  timestamp: number
  mode: DesktopExecutionMode
  tool: string
  actionSummary: string
  decision: SafetyDecisionAction
  reason: string
  durationMs: number
  ok: boolean
  fastPath?: boolean
}

export interface DesktopEngineStatusSnapshot {
  state: DesktopEngineState
  backend: DesktopNativeBackend
  supportTier: DesktopPlatformSupport
  platform: string
  arch: string
  helperInstalled: boolean
  helperPid: number | null
  connected: boolean
  permissions: DesktopPermissionsStatus
  frontmostApp: string | null
  framesHeld: string[]
  remoteControlActive: boolean
  activeAcpLocks: number
  lastError: string | null
  config: DesktopAutomationConfig
}

export interface DesktopDryRunResult {
  ok: boolean
  frontmostApp: string | null
  elementCount: number
  hasFrame: boolean
  frameWidth?: number
  frameHeight?: number
  framesHeld: string[]
  durationMs: number
  error?: string
}

export interface DesktopObserveResult {
  ok: boolean
  mode: DesktopExecutionMode
  frontmostApp: string | null
  targetApp?: string | null
  targetFrontmost: boolean
  axCoverage: DesktopAxCoverage
  requiresForegroundTakeover: boolean
  framesHeld: string[]
  frame?: {
    seq: number
    ts: number
    width: number
    height: number
    scale: number
    jpegBase64: string
  }
  elements: AxElement[]
  truncated?: boolean
  debug?: string
  error?: string
}

export type DesktopActStep =
  | { kind: 'press_element'; elementId: number }
  | { kind: 'type_element'; elementId: number; text: string }
  | { kind: 'focus_element'; elementId: number }
  | { kind: 'click'; x: number; y: number; button?: 'left' | 'right' | 'middle' }
  | { kind: 'double_click'; x: number; y: number }
  | { kind: 'drag'; fromX: number; fromY: number; toX: number; toY: number }
  | { kind: 'scroll'; x: number; y: number; deltaX?: number; deltaY: number }
  | { kind: 'press_key'; keys: string[] }
  | { kind: 'type_text'; text: string }
  | { kind: 'wait'; ms: number }

export interface DesktopActStepOutcome {
  index: number
  line: string
  ok: boolean
  decision: SafetyDecisionAction
  reason: string
  via?: string
  fastPath?: boolean
  durationMs: number
  error?: string
}

export interface DesktopActResult {
  ok: boolean
  mode: DesktopExecutionMode
  outcomes: DesktopActStepOutcome[]
  abortedByEmergencyStop?: boolean
  pausedForUser?: boolean
  requiresForegroundTakeover?: boolean
  error?: string
}

export type DesktopHudRunStatus = 'idle' | 'running' | 'paused' | 'stopping'

export interface DesktopHudStepItem {
  id: string
  index: number
  label: string
  tool: DesktopAutomationToolName
  status: 'running' | 'done' | 'failed' | 'paused'
  timestamp: number
}

export interface DesktopHudSnapshot {
  visible: boolean
  status: DesktopHudRunStatus
  mode: DesktopExecutionMode
  activeRunId: string | null
  activeWorkspaceId: string | null
  targetApp: string | null
  currentAction: string
  stepCount: number
  startedAt: number | null
  pauseReason: string | null
  recentSteps: DesktopHudStepItem[]
}

export const DEFAULT_DESKTOP_HUD_SNAPSHOT: DesktopHudSnapshot = {
  visible: false,
  status: 'idle',
  mode: 'background',
  activeRunId: null,
  activeWorkspaceId: null,
  targetApp: null,
  currentAction: '',
  stepCount: 0,
  startedAt: null,
  pauseReason: null,
  recentSteps: []
}

export const DESKTOP_AUTOMATION_TOOL_NAMES = [
  'desktop_observe',
  'desktop_act',
  'desktop_open',
  'desktop_guide',
  'desktop_stop'
] as const

export type DesktopAutomationToolName = (typeof DESKTOP_AUTOMATION_TOOL_NAMES)[number]

export const DESKTOP_AUTOMATION_READONLY_TOOLS: ReadonlySet<string> = new Set([
  'desktop_observe',
  'desktop_guide',
  'desktop_stop'
])

export const DESKTOP_AUTOMATION_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  'desktop_act',
  'desktop_open'
])

export function isDesktopAutomationTool(name: string): name is DesktopAutomationToolName {
  return (DESKTOP_AUTOMATION_TOOL_NAMES as readonly string[]).includes(name)
}
