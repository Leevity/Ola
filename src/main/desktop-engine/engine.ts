/**
 * DesktopEngineService — Ola's unified built-in desktop automation & remote input engine.
 *
 * Responsibilities:
 * - On-demand start of loopback WS bridge + embedded `ola-desktop-helper` (zero external setup).
 * - Idle auto-sleep (default 10 minutes without active Agent or WebRTC remote session).
 * - App quit (`before-quit`) and workspace switch cleanup (`release_all` + terminate helper).
 * - Four-tier TsSafetyGate enforcement with `ax_focus_failed` fallback to Level 4.
 * - ACP multi-subagent global serial execution lock (FIFO async mutex).
 * - WebRTC remote control exclusivity lock (suspends Agent `desktop_act` while active).
 * - Redacted 20-entry audit ring buffer (never stores typed secrets).
 */

import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  DEFAULT_DESKTOP_AUTOMATION_CONFIG,
  type DesktopActResult,
  type DesktopActStep,
  type DesktopActStepOutcome,
  type DesktopAuditEntry,
  type DesktopAutomationConfig,
  type DesktopAutomationToolName,
  type DesktopDryRunResult,
  type DesktopEngineState,
  type DesktopEngineStatusSnapshot,
  type DesktopHudRunStatus,
  type DesktopHudSnapshot,
  type DesktopHudStepItem,
  type DesktopObserveResult,
  type DesktopPermissionsStatus
} from '../../shared/desktop-automation'
import type {
  ComputerInputNackData,
  InkDrawData,
  RemoteInputEvent
} from '../../shared/freefall-protocol'
import { createLogger } from '../../shared/logger'
import { createFastModelRiskDecider } from './fast-model-risk-decider'
import {
  DesktopHelperLauncher,
  type ResolveHelperBinaryOptions,
  resolvePlatformCapability
} from './helper-launcher'
import {
  AX_FOCUS_FAILED,
  type GateCommand,
  type GateVerdict,
  type RiskDeciderFn,
  TsSafetyGate
} from './safety-gate'
import { DesktopWsBridge } from './ws-bridge'
import {
  AsyncSerialMutex,
  classifyAxCoverage,
  formatHudActionLabel,
  isBrowserAppName,
  redactStepSummary,
  stepToGateCommand,
  stepToWireLine
} from './engine-helpers'

export { formatHudActionLabel }

const log = createLogger('desktop-engine')

const MAX_AUDIT_ENTRIES = 20
const MAX_HUD_RING_STEPS = 8
const MAX_HUD_EXPOSED_STEPS = 5
const DEFAULT_IDLE_SLEEP_MS = 10 * 60 * 1000
const USER_INTERVENTION_WINDOW_MS = 30_000
const USER_INTERVENTION_PAUSE_THRESHOLD = 2

export type ConfirmPromptFn = (cmd: GateCommand, verdict: GateVerdict) => Promise<boolean>

export interface DesktopEngineOptions {
  binaryOptions?: ResolveHelperBinaryOptions
  idleSleepMs?: number
  riskDecider?: RiskDeciderFn
  initialConfig?: Partial<DesktopAutomationConfig>
}

export class DesktopEngineService extends EventEmitter {
  private readonly bridge: DesktopWsBridge
  private readonly launcher: DesktopHelperLauncher
  private gate: TsSafetyGate
  private config: DesktopAutomationConfig
  private readonly acpMutex = new AsyncSerialMutex()
  private readonly auditLog: DesktopAuditEntry[] = []
  private readonly idleSleepMs: number
  private readonly riskDecider?: RiskDeciderFn

  private state: DesktopEngineState = 'stopped'
  private lastError: string | null = null
  private permissions: DesktopPermissionsStatus = {
    screenRecording: false,
    accessibility: false,
    postEvents: false,
    inputMonitoring: false
  }
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private pendingSleep: Promise<void> | null = null
  private escapeSleepTimer: ReturnType<typeof setTimeout> | null = null
  private remoteControlActive = false
  private emergencyStopped = false
  private pausedForUser = false
  private userInterventionTimestamps: number[] = []
  private readonly takeoverApprovedRuns = new Set<string>()
  private readonly consecutiveIncompleteObserve = new Map<string, number>()
  private lastObserveRequiredTakeover = false
  private lastObserveTargetApp: string | null = null
  private readonly preApprovedActionCounts = new Map<string, number>()
  private hudVisible = false
  private hudStatus: DesktopHudRunStatus = 'idle'
  private hudActiveRunId: string | null = null
  private hudActiveWorkspaceId: string | null = null
  private hudTargetApp: string | null = null
  private hudCurrentAction = ''
  private hudStepCount = 0
  private hudStartedAt: number | null = null
  private hudPauseReason: string | null = null
  private hudRecentSteps: DesktopHudStepItem[] = []
  private hudHideTimer: ReturnType<typeof setTimeout> | null = null
  private hudShouldRestoreMainWindow = false
  private readonly binaryOptions: ResolveHelperBinaryOptions

  constructor(options: DesktopEngineOptions = {}) {
    super()
    this.binaryOptions = options.binaryOptions ?? {}
    this.idleSleepMs = options.idleSleepMs ?? DEFAULT_IDLE_SLEEP_MS
    this.riskDecider = options.riskDecider
    this.config = {
      ...DEFAULT_DESKTOP_AUTOMATION_CONFIG,
      ...(options.initialConfig ?? {})
    }

    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    if (cap.supportTier === 'unsupported') {
      this.state = 'unsupported'
      this.lastError = cap.reason ?? null
    }

    this.bridge = new DesktopWsBridge()
    this.launcher = new DesktopHelperLauncher(this.binaryOptions)
    this.gate = this.createGate()

    this.bridge.on('connected', () => {
      this.launcher.resetRestartCounter()
      this.state = 'ready'
      this.lastError = null
      this.emergencyStopped = false
      this.touchActivity()
      this.emit('status-changed', this.getStatus())
    })

    this.bridge.on('disconnected', () => {
      if (this.state === 'ready') {
        this.state = 'stopped'
        this.emit('status-changed', this.getStatus())
      }
    })

    this.bridge.on('input.nack', (nack: ComputerInputNackData) => {
      if (nack?.scope === 'user-input') {
        const now = Date.now()
        this.userInterventionTimestamps = this.userInterventionTimestamps.filter(
          (ts) => now - ts <= USER_INTERVENTION_WINDOW_MS
        )
        this.userInterventionTimestamps.push(now)
        if (this.userInterventionTimestamps.length >= USER_INTERVENTION_PAUSE_THRESHOLD) {
          this.pauseForUser('User manually intervened multiple times within 30s')
        } else {
          this.recordAudit({
            tool: 'desktop_stop',
            actionSummary: 'user intervention detected (1/2)',
            decision: 'allow',
            reason: nack?.reason ?? 'user touched input during takeover',
            durationMs: 0,
            ok: true
          })
        }
        this.emit('emergency-stop', nack)
        return
      }
      this.emergencyStopped = true
      this.gate.resetSessionState()
      this.bridge.sendReleaseAll()
      this.recordAudit({
        tool: 'desktop_stop',
        actionSummary: `emergency stop (${nack?.scope ?? 'escape'})`,
        decision: 'deny',
        reason: nack?.reason ?? 'physical emergency stop',
        durationMs: 0,
        ok: true
      })
      this.emit('emergency-stop', nack)
      if (this.hudVisible) {
        this.hudStatus = 'stopping'
        this.hudCurrentAction = '已停止'
        this.hudPauseReason = null
        this.emitHudState()
        this.scheduleHudHide(1200)
      }
      if (nack?.scope === 'escape') {
        if (this.escapeSleepTimer) clearTimeout(this.escapeSleepTimer)
        this.escapeSleepTimer = setTimeout(() => {
          this.escapeSleepTimer = null
          void this.sleep()
        }, 150)
      }
    })

    this.launcher.on('crash-limit', () => {
      this.state = 'error'
      this.lastError = 'ola-desktop-helper crashed repeatedly and stopped restarting.'
      this.emit('status-changed', this.getStatus())
    })
  }

  private createGate(): TsSafetyGate {
    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    const platform =
      cap.platform === 'darwin' ? 'macos' : cap.platform === 'win32' ? 'windows' : 'linux'
    return new TsSafetyGate({
      platform,
      threshold: this.config.riskThreshold,
      confirmations: this.config.confirmHighRisk,
      fastPath: true,
      decider: this.config.fastModelRiskEvalEnabled ? this.riskDecider : undefined
    })
  }

  getBridgeForTesting(): DesktopWsBridge {
    return this.bridge
  }

  withAcpExecutionLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.acpMutex.runExclusive(fn)
  }

  getGate(): TsSafetyGate {
    return this.gate
  }

  getConfig(): DesktopAutomationConfig {
    return { ...this.config, excludedApps: [...this.config.excludedApps] }
  }

  updateConfig(patch: Partial<DesktopAutomationConfig>): DesktopAutomationConfig {
    const next: DesktopAutomationConfig = {
      ...this.config,
      ...patch,
      excludedApps: patch.excludedApps ? [...patch.excludedApps] : [...this.config.excludedApps]
    }
    // Enforce explicit Drive consent gate
    if (next.executionMode === 'drive' && !next.driveConsentGranted) {
      next.executionMode = 'background'
    }
    // Fail-closed password masking stays on unless explicitly overridden
    const modeChanged =
      next.executionMode !== this.config.executionMode ||
      next.captureMode !== this.config.captureMode ||
      next.privateTargetApp !== this.config.privateTargetApp

    this.config = next
    this.gate = this.createGate()

    if (modeChanged && this.launcher.isRunning) {
      // Restart helper cleanly with new mode / capture scope on next demand
      void this.sleep()
    }
    this.emit('status-changed', this.getStatus())
    return this.getConfig()
  }

  getAuditLog(): DesktopAuditEntry[] {
    return [...this.auditLog]
  }

  getStatus(): DesktopEngineStatusSnapshot {
    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    return {
      state: this.state,
      backend: cap.backend,
      supportTier: cap.supportTier,
      platform: cap.platform,
      arch: cap.arch,
      helperInstalled: this.launcher.getBinaryPath() !== null,
      helperPid: this.launcher.pid,
      connected: this.bridge.isConnected,
      permissions: { ...this.permissions },
      frontmostApp: this.bridge.currentClientState.frontmost_app ?? null,
      framesHeld: [...this.bridge.framesHeld],
      remoteControlActive: this.remoteControlActive,
      activeAcpLocks: this.acpMutex.pendingCount,
      lastError: this.lastError,
      config: this.getConfig()
    }
  }

  async checkPermissions(): Promise<DesktopPermissionsStatus> {
    this.permissions = await this.launcher.runDoctor()
    this.emit('status-changed', this.getStatus())
    return { ...this.permissions }
  }

  async ensureStarted(timeoutMs = 8000): Promise<void> {
    if (this.pendingSleep) {
      await this.pendingSleep
    }
    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    if (cap.supportTier === 'unsupported') {
      this.state = 'unsupported'
      throw new Error(cap.reason ?? 'Desktop automation is not supported on this platform.')
    }

    this.touchActivity()
    if (this.bridge.isConnected) {
      return
    }

    this.state = 'starting'
    this.lastError = null
    this.emit('status-changed', this.getStatus())

    const token = this.bridge.rotateToken()
    await this.bridge.start()

    if (!this.launcher.isRunning) {
      this.launcher.start({
        brainUrl: this.bridge.brainUrl,
        ownerToken: token,
        mode: this.config.executionMode,
        driveConsent: this.config.driveConsentGranted,
        captureMode: this.config.captureMode,
        targetApp: this.config.privateTargetApp,
        inkOnly: true,
        overlay: false
      })
    }

    await new Promise<void>((resolve, reject) => {
      if (this.bridge.isConnected) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        this.bridge.off('connected', onConn)
        this.state = 'error'
        this.lastError = 'Timed out waiting for ola-desktop-helper handshake.'
        this.emit('status-changed', this.getStatus())
        reject(new Error(this.lastError))
      }, timeoutMs)

      const onConn = (): void => {
        clearTimeout(timer)
        resolve()
      }
      this.bridge.once('connected', onConn)
    })
  }

  async runDryRunSelfCheck(): Promise<DesktopDryRunResult> {
    const started = performance.now()
    try {
      await this.ensureStarted()
      if (!this.bridge.getLatestFrame() && !this.bridge.isFramesHeld) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            this.bridge.off('frame', onFrame)
            resolve()
          }, 1500)
          const onFrame = (): void => {
            clearTimeout(timer)
            resolve()
          }
          this.bridge.once('frame', onFrame)
        })
      }
      await this.queryAxAndWait(this.config.privateTargetApp ?? undefined, 2000)
      const frame = this.bridge.getLatestFrame()
      const ax = this.bridge.getLatestAxElements()
      const durationMs = Math.round(performance.now() - started)
      const result: DesktopDryRunResult = {
        ok: !this.bridge.isFramesHeld,
        frontmostApp: this.bridge.currentClientState.frontmost_app ?? ax.app ?? null,
        elementCount: ax.elements.length,
        hasFrame: frame !== null,
        frameWidth: frame?.meta?.width,
        frameHeight: frame?.meta?.height,
        framesHeld: [...this.bridge.framesHeld],
        durationMs,
        ...(this.bridge.isFramesHeld
          ? { error: `frames_held active: ${this.bridge.framesHeld.join(', ')}` }
          : {})
      }
      this.recordAudit({
        tool: 'desktop_observe',
        actionSummary: 'dry-run self-check',
        decision: 'allow',
        reason: result.ok ? 'self-check passed' : (result.error ?? 'frames held'),
        durationMs,
        ok: result.ok
      })
      return result
    } catch (err) {
      const durationMs = Math.round(performance.now() - started)
      const message = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        frontmostApp: null,
        elementCount: 0,
        hasFrame: false,
        framesHeld: [...this.bridge.framesHeld],
        durationMs,
        error: message
      }
    }
  }

  async observe(
    options: { includeFrame?: boolean; app?: string } = {}
  ): Promise<DesktopObserveResult> {
    const started = performance.now()
    this.touchActivity()
    if (!this.bridge.isConnected) {
      await this.ensureStarted()
    }

    if (
      this.config.captureMode === 'app' &&
      options.app &&
      this.config.privateTargetApp &&
      options.app.toLowerCase() !== this.config.privateTargetApp.toLowerCase()
    ) {
      return {
        ok: false,
        mode: this.config.executionMode,
        frontmostApp: this.bridge.currentClientState.frontmost_app ?? null,
        targetApp: options.app,
        targetFrontmost: false,
        axCoverage: 'empty',
        requiresForegroundTakeover: false,
        framesHeld: [...this.bridge.framesHeld],
        elements: [],
        error: `Private Mode restricts observation to "${this.config.privateTargetApp}".`
      }
    }

    if (this.bridge.isFramesHeld) {
      return {
        ok: false,
        mode: this.config.executionMode,
        frontmostApp: this.bridge.currentClientState.frontmost_app ?? null,
        targetApp: options.app ?? this.config.privateTargetApp ?? null,
        targetFrontmost: false,
        axCoverage: 'empty',
        requiresForegroundTakeover: false,
        framesHeld: [...this.bridge.framesHeld],
        elements: [],
        error: `Fail-Closed: frames_held (${this.bridge.framesHeld.join(', ')})`
      }
    }

    // Wait for at least one frame first so the helper has a screen Mapping before answering ax.query.
    if (!this.bridge.getLatestFrame() && !this.bridge.isFramesHeld) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.bridge.off('frame', onFrame)
          resolve()
        }, 1500)
        const onFrame = (): void => {
          clearTimeout(timer)
          resolve()
        }
        this.bridge.once('frame', onFrame)
      })
    }
    await this.queryAxAndWait(options.app ?? this.config.privateTargetApp ?? undefined, 2000)
    const frame = options.includeFrame !== false ? this.bridge.getLatestFrame() : null
    const ax = this.bridge.getLatestAxElements()
    const frontmost = this.bridge.currentClientState.frontmost_app ?? ax.app ?? null

    // Enforce excluded apps list
    if (frontmost && this.isAppExcluded(frontmost)) {
      return {
        ok: false,
        mode: this.config.executionMode,
        frontmostApp: frontmost,
        targetApp: options.app ?? frontmost,
        targetFrontmost: true,
        axCoverage: 'empty',
        requiresForegroundTakeover: false,
        framesHeld: ['excluded_app'],
        elements: [],
        error: `Application "${frontmost}" is in the excluded privacy list.`
      }
    }

    const targetApp = options.app ?? this.config.privateTargetApp ?? frontmost ?? null
    const targetFrontmost =
      !options.app && !this.config.privateTargetApp
        ? Boolean(frontmost)
        : Boolean(
            targetApp &&
              frontmost &&
              (frontmost.toLowerCase() === targetApp.toLowerCase() ||
                frontmost.toLowerCase().includes(targetApp.toLowerCase()) ||
                targetApp.toLowerCase().includes(frontmost.toLowerCase()))
          )
    const axCoverage = classifyAxCoverage(ax.elements, targetApp)
    const breakerKey = (targetApp ?? 'desktop').toLowerCase()
    let consecutiveCount = 0
    if (axCoverage !== 'full' && !targetFrontmost) {
      consecutiveCount = (this.consecutiveIncompleteObserve.get(breakerKey) ?? 0) + 1
      this.consecutiveIncompleteObserve.set(breakerKey, consecutiveCount)
    } else {
      this.consecutiveIncompleteObserve.set(breakerKey, 0)
    }
    const circuitBroken = consecutiveCount >= 2
    const requiresForegroundTakeover =
      circuitBroken || (axCoverage !== 'full' && !targetFrontmost && isBrowserAppName(targetApp))
    this.lastObserveRequiredTakeover = requiresForegroundTakeover
    this.lastObserveTargetApp = targetApp

    this.recordAudit({
      tool: 'desktop_observe',
      actionSummary: `observe ${targetApp ?? frontmost ?? 'desktop'} (${ax.elements.length} elements, ${axCoverage})`,
      decision: 'allow',
      reason: circuitBroken
        ? 'background observe circuit breaker triggered'
        : 'read-only observation',
      durationMs: Math.round(performance.now() - started),
      ok: true
    })

    return {
      ok: true,
      mode: this.config.executionMode,
      frontmostApp: frontmost,
      targetApp,
      targetFrontmost,
      axCoverage,
      requiresForegroundTakeover,
      framesHeld: [],
      ...(frame
        ? {
            frame: {
              seq: frame.seq,
              ts: frame.ts,
              width: frame.meta?.width ?? 0,
              height: frame.meta?.height ?? 0,
              scale: frame.meta?.scale ?? 1,
              jpegBase64: frame.jpeg.toString('base64')
            }
          }
        : {}),
      elements: ax.elements,
      truncated: ax.truncated,
      ...(ax.elements.length === 0 && ax.debug ? { debug: ax.debug } : {}),
      ...(circuitBroken
        ? {
            error: `Background observation circuit breaker: "${targetApp ?? 'target app'}" returned ${axCoverage} AX coverage twice while not frontmost. Request foreground takeover confirmation from the user before retrying.`
          }
        : {})
    }
  }

  /**
   * Execute structured desktop actions under ACP serial lock, WebRTC mutual exclusion,
   * execution mode restrictions, and four-tier TsSafetyGate.
   */
  grantTakeover(runId: string): void {
    this.takeoverApprovedRuns.add(runId)
  }

  hasTakeoverGrant(runId: string): boolean {
    return this.takeoverApprovedRuns.has(runId)
  }

  revokeTakeover(runId: string): void {
    this.takeoverApprovedRuns.delete(runId)
  }

  isLastObserveRequiringTakeover(): boolean {
    return this.lastObserveRequiredTakeover
  }

  getLastObserveTargetApp(): string | null {
    return this.lastObserveTargetApp
  }

  get isPausedForUser(): boolean {
    return this.pausedForUser
  }

  pauseForUser(reason = 'manual pause'): void {
    this.pausedForUser = true
    this.emergencyStopped = true
    this.gate.resetSessionState()
    this.bridge.sendReleaseAll()
    if (this.state !== 'unsupported') {
      this.state = 'paused_for_user'
    }
    this.hudStatus = 'paused'
    this.hudPauseReason = reason
    for (const step of this.hudRecentSteps) {
      if (step.status === 'running') step.status = 'paused'
    }
    this.recordAudit({
      tool: 'desktop_stop',
      actionSummary: `paused_for_user (${reason})`,
      decision: 'deny',
      reason,
      durationMs: 0,
      ok: true
    })
    this.emit('paused-for-user', { reason })
    this.emit('status-changed', this.getStatus())
    this.emitHudState()
  }

  resumeFromUserPause(): void {
    this.pausedForUser = false
    this.emergencyStopped = false
    this.userInterventionTimestamps = []
    if (this.bridge.isConnected) {
      this.bridge.sendSessionResume()
      this.state = 'ready'
    }
    if (this.hudVisible) {
      this.hudStatus = 'running'
      this.hudPauseReason = null
    }
    this.emit('status-changed', this.getStatus())
    this.emitHudState()
  }

  beginHudStep(params: {
    runId?: string
    workspaceId?: string
    tool: DesktopAutomationToolName
    targetApp?: string | null
    label: string
  }): string {
    this.clearHudHideTimer()
    const isNewRun = Boolean(params.runId && params.runId !== this.hudActiveRunId)
    if (!this.hudVisible || isNewRun) {
      this.hudStartedAt = Date.now()
      this.hudStepCount = 0
      this.hudRecentSteps = []
      this.hudPauseReason = null
      this.hudShouldRestoreMainWindow = false
    }
    if (
      this.config.executionMode === 'drive' ||
      params.tool === 'desktop_open' ||
      params.tool === 'desktop_act'
    ) {
      this.hudShouldRestoreMainWindow = true
    }
    this.hudVisible = true
    this.hudStatus = this.pausedForUser ? 'paused' : 'running'
    if (params.runId) this.hudActiveRunId = params.runId
    if (params.workspaceId) this.hudActiveWorkspaceId = params.workspaceId
    if (params.targetApp !== undefined) this.hudTargetApp = params.targetApp
    this.hudStepCount += 1
    this.hudCurrentAction = params.label
    const stepId = `hud-step-${crypto.randomBytes(4).toString('hex')}`
    this.hudRecentSteps.push({
      id: stepId,
      index: this.hudStepCount,
      label: params.label,
      tool: params.tool,
      status: this.pausedForUser ? 'paused' : 'running',
      timestamp: Date.now()
    })
    while (this.hudRecentSteps.length > MAX_HUD_RING_STEPS) {
      this.hudRecentSteps.shift()
    }
    this.emitHudState()
    return stepId
  }

  finishHudStep(stepId: string, status: 'done' | 'failed'): void {
    const step = this.hudRecentSteps.find((s) => s.id === stepId)
    if (step) {
      step.status = status
    }
    this.emitHudState()
  }

  endHudSession(runId?: string, delayMs = 0): void {
    if (runId && this.hudActiveRunId && runId !== this.hudActiveRunId) {
      return
    }
    const shouldRestoreMainWindow = this.hudVisible && this.hudShouldRestoreMainWindow
    const finishedRunId = this.hudActiveRunId
    if (shouldRestoreMainWindow) {
      this.hudShouldRestoreMainWindow = false
      this.emit('hud-session-ended', {
        runId: finishedRunId,
        restoreMainWindow: true
      })
    }
    if (delayMs > 0) {
      this.scheduleHudHide(delayMs)
      return
    }
    this.resetHudState()
  }

  getHudSnapshot(): DesktopHudSnapshot {
    return {
      visible: this.hudVisible,
      status: this.hudStatus,
      mode: this.config.executionMode,
      activeRunId: this.hudActiveRunId,
      activeWorkspaceId: this.hudActiveWorkspaceId,
      targetApp:
        this.hudTargetApp ??
        this.lastObserveTargetApp ??
        this.bridge.currentClientState.frontmost_app ??
        null,
      currentAction: this.hudCurrentAction,
      stepCount: this.hudStepCount,
      startedAt: this.hudStartedAt,
      pauseReason: this.hudPauseReason,
      recentSteps: this.hudRecentSteps.slice(-MAX_HUD_EXPOSED_STEPS).map((s) => ({ ...s }))
    }
  }

  private emitHudState(): void {
    this.emit('hud-state-changed', this.getHudSnapshot())
  }

  private scheduleHudHide(delayMs: number): void {
    this.clearHudHideTimer()
    this.hudHideTimer = setTimeout(() => {
      this.hudHideTimer = null
      this.resetHudState()
    }, delayMs)
  }

  private clearHudHideTimer(): void {
    if (this.hudHideTimer) {
      clearTimeout(this.hudHideTimer)
      this.hudHideTimer = null
    }
  }

  private resetHudState(): void {
    this.clearHudHideTimer()
    const wasVisible = this.hudVisible || this.hudStatus !== 'idle'
    this.hudVisible = false
    this.hudStatus = 'idle'
    this.hudActiveRunId = null
    this.hudActiveWorkspaceId = null
    this.hudTargetApp = null
    this.hudCurrentAction = ''
    this.hudStepCount = 0
    this.hudStartedAt = null
    this.hudPauseReason = null
    this.hudRecentSteps = []
    this.hudShouldRestoreMainWindow = false
    if (wasVisible) {
      this.emitHudState()
    }
  }

  private async queryAxAndWait(app: string | undefined, timeoutMs = 2000): Promise<void> {
    let expectedQueryId: string | null = null
    const waitPromise = new Promise<void>((resolve) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        this.bridge.off('ax.result', onResult)
        this.bridge.off('ax.elements', onElements)
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve()
      }, timeoutMs)
      const onResult = (evt: { queryId?: string }): void => {
        if (expectedQueryId && evt.queryId && evt.queryId !== expectedQueryId) return
        cleanup()
        resolve()
      }
      const onElements = (): void => {
        // Fallback for mock/legacy helpers that respond with ax.elements without ax.result.
        if (app) return
        cleanup()
        resolve()
      }
      this.bridge.on('ax.result', onResult)
      this.bridge.on('ax.elements', onElements)
    })
    expectedQueryId = this.bridge.sendAxQuery(app)
    if (!expectedQueryId) return
    await waitPromise
  }

  grantPreApprovedAction(runId: string): void {
    this.preApprovedActionCounts.set(runId, (this.preApprovedActionCounts.get(runId) ?? 0) + 1)
  }

  consumePreApprovedAction(runId: string): boolean {
    const count = this.preApprovedActionCounts.get(runId) ?? 0
    if (count <= 0) return false
    if (count === 1) this.preApprovedActionCounts.delete(runId)
    else this.preApprovedActionCounts.set(runId, count - 1)
    return true
  }

  recordPolicyDenyAudit(
    tool: DesktopAuditEntry['tool'],
    actionSummary: string,
    reason: string,
    decision: DesktopAuditEntry['decision'] = 'deny'
  ): void {
    this.recordAudit({
      tool,
      actionSummary,
      decision,
      reason,
      durationMs: 0,
      ok: false
    })
  }

  async act(
    steps: DesktopActStep[],
    options: {
      context?: string
      autoApprove?: boolean
      unattended?: boolean
      preApproved?: boolean
      confirmPrompt?: ConfirmPromptFn
    } = {}
  ): Promise<DesktopActResult> {
    return await this.acpMutex.runExclusive(async () => {
      this.touchActivity()
      const mode = this.config.executionMode

      if (this.pausedForUser) {
        return {
          ok: false,
          mode,
          outcomes: [],
          pausedForUser: true,
          error: 'Desktop automation is paused for user manual operation.'
        }
      }

      if (this.remoteControlActive) {
        return {
          ok: false,
          mode,
          outcomes: [],
          error: 'WebRTC remote desktop session is active; Agent desktop actions are suspended.'
        }
      }

      if (mode === 'guide') {
        return {
          ok: false,
          mode,
          outcomes: [],
          error: 'Guide mode hard-denies all desktop input injection.'
        }
      }

      if (options.unattended && mode === 'drive') {
        return {
          ok: false,
          mode,
          outcomes: [],
          error: 'Drive mode is forbidden in unattended (IM/Cron) runs (Fail-Closed).'
        }
      }

      if (!this.bridge.isConnected) {
        await this.ensureStarted()
      } else if (this.emergencyStopped) {
        this.bridge.sendSessionResume()
      }

      if (this.bridge.isFramesHeld) {
        return {
          ok: false,
          mode,
          outcomes: [],
          error: `Fail-Closed: frames_held (${this.bridge.framesHeld.join(', ')}) blocks input.`
        }
      }

      this.emergencyStopped = false
      const outcomes: DesktopActStepOutcome[] = []

      for (let i = 0; i < steps.length; i++) {
        if (this.pausedForUser) {
          return {
            ok: false,
            mode,
            outcomes,
            pausedForUser: true,
            error: 'Paused for user manual operation.'
          }
        }
        if (this.emergencyStopped) {
          return {
            ok: false,
            mode,
            outcomes,
            abortedByEmergencyStop: true,
            error: 'Aborted by physical emergency stop.'
          }
        }

        const step = steps[i]
        const started = performance.now()

        if (step.kind === 'wait') {
          const waitMs = Math.max(0, Math.min(step.ms, 10_000))
          await new Promise((r) => setTimeout(r, waitMs))
          outcomes.push({
            index: i,
            line: `wait ${waitMs}`,
            ok: true,
            decision: 'allow',
            reason: 'wait',
            durationMs: Math.round(performance.now() - started)
          })
          continue
        }

        // Background mode blocks raw pixel clicks/drags unless Drive is active
        if (
          mode === 'background' &&
          (step.kind === 'click' || step.kind === 'double_click' || step.kind === 'drag')
        ) {
          const reason =
            'Background mode restricts raw pixel pointer input; use element #N or Drive mode.'
          outcomes.push({
            index: i,
            line: stepToWireLine(step),
            ok: false,
            decision: 'deny',
            reason,
            durationMs: Math.round(performance.now() - started),
            error: reason
          })
          return { ok: false, mode, outcomes, error: reason }
        }

        const cmd = stepToGateCommand(step, (id) => this.bridge.findElementById(id))
        let verdict = await this.gate.evaluate(cmd, {
          context: options.context,
          autoApprove: options.autoApprove
        })

        // Unattended runs are strictly Fail-Closed on confirm or deny
        if (options.unattended && verdict.action !== 'allow') {
          const reason = `Unattended Fail-Closed: ${verdict.reason}`
          this.recordAudit({
            tool: 'desktop_act',
            actionSummary: redactStepSummary(step),
            decision: 'deny',
            reason,
            durationMs: Math.round(performance.now() - started),
            ok: false
          })
          outcomes.push({
            index: i,
            line: cmd.raw,
            ok: false,
            decision: 'deny',
            reason,
            durationMs: Math.round(performance.now() - started),
            error: reason
          })
          return { ok: false, mode, outcomes, error: reason }
        }

        if (verdict.action === 'deny') {
          this.recordAudit({
            tool: 'desktop_act',
            actionSummary: redactStepSummary(step),
            decision: 'deny',
            reason: verdict.reason,
            durationMs: Math.round(performance.now() - started),
            ok: false
          })
          outcomes.push({
            index: i,
            line: cmd.raw,
            ok: false,
            decision: 'deny',
            reason: verdict.reason,
            durationMs: Math.round(performance.now() - started),
            error: verdict.reason
          })
          return { ok: false, mode, outcomes, error: verdict.reason }
        }

        if (verdict.action === 'confirm' && mode !== 'dry-run' && !options.preApproved) {
          const approved = options.confirmPrompt ? await options.confirmPrompt(cmd, verdict) : false
          if (!approved) {
            const reason = `${verdict.reason} (not confirmed)`
            this.recordAudit({
              tool: 'desktop_act',
              actionSummary: redactStepSummary(step),
              decision: 'confirm',
              reason,
              durationMs: Math.round(performance.now() - started),
              ok: false
            })
            outcomes.push({
              index: i,
              line: cmd.raw,
              ok: false,
              decision: 'confirm',
              reason,
              durationMs: Math.round(performance.now() - started),
              error: reason
            })
            return { ok: false, mode, outcomes, error: reason }
          }
        }

        // Dry-run mode reports verdict without injecting input
        if (mode === 'dry-run') {
          outcomes.push({
            index: i,
            line: cmd.raw,
            ok: true,
            decision: verdict.action,
            reason: verdict.reason || 'dry-run simulated',
            via: 'dry-run',
            fastPath: verdict.fast,
            durationMs: Math.round(performance.now() - started)
          })
          continue
        }

        const cmdId = `cmd-${crypto.randomBytes(6).toString('hex')}`
        let receipt = await this.bridge.sendCommand({
          cmd_id: cmdId,
          line: cmd.raw,
          mode,
          element: cmd.element,
          ax_only: verdict.axOnly
        })

        // Fast-path fallback: if helper returns ax_focus_failed, re-evaluate through Level 4
        if (!receipt.ok && receipt.error === AX_FOCUS_FAILED && verdict.fast) {
          verdict = await this.gate.evaluate(cmd, {
            context: options.context,
            allowFast: false,
            autoApprove: options.autoApprove
          })
          if (verdict.action === 'deny') {
            outcomes.push({
              index: i,
              line: cmd.raw,
              ok: false,
              decision: 'deny',
              reason: verdict.reason,
              durationMs: Math.round(performance.now() - started),
              error: verdict.reason
            })
            return { ok: false, mode, outcomes, error: verdict.reason }
          }
          if (verdict.action === 'confirm') {
            const approved = options.confirmPrompt
              ? await options.confirmPrompt(cmd, verdict)
              : false
            if (!approved) {
              const reason = `${verdict.reason} (ax_focus_failed fallback not confirmed)`
              outcomes.push({
                index: i,
                line: cmd.raw,
                ok: false,
                decision: 'confirm',
                reason,
                durationMs: Math.round(performance.now() - started),
                error: reason
              })
              return { ok: false, mode, outcomes, error: reason }
            }
          }
          receipt = await this.bridge.sendCommand({
            cmd_id: `${cmdId}-fb`,
            line: cmd.raw,
            mode,
            element: cmd.element,
            ax_only: false
          })
        }

        if (receipt.ok) {
          this.gate.recordExecuted(cmd)
        }

        const durationMs = Math.round(performance.now() - started)
        this.recordAudit({
          tool: 'desktop_act',
          actionSummary: redactStepSummary(step),
          decision: verdict.action,
          reason: verdict.reason || 'allowed',
          durationMs,
          ok: receipt.ok,
          fastPath: verdict.fast
        })

        outcomes.push({
          index: i,
          line: cmd.raw,
          ok: receipt.ok,
          decision: verdict.action,
          reason: verdict.reason || 'allowed',
          via: receipt.via,
          fastPath: verdict.fast,
          durationMs,
          error: receipt.error
        })

        if (!receipt.ok) {
          return { ok: false, mode, outcomes, error: receipt.error ?? 'command failed' }
        }
      }

      return { ok: true, mode, outcomes }
    })
  }

  async openTarget(target: string): Promise<{ ok: boolean; error?: string }> {
    const started = performance.now()
    this.touchActivity()
    if (this.config.executionMode === 'guide') {
      return { ok: false, error: 'Guide mode hard-denies desktop_open.' }
    }
    if (
      this.config.captureMode === 'app' &&
      this.config.privateTargetApp &&
      target.toLowerCase() !== this.config.privateTargetApp.toLowerCase()
    ) {
      return {
        ok: false,
        error: `Private Mode only permits opening "${this.config.privateTargetApp}".`
      }
    }
    if (!this.bridge.isConnected) {
      await this.ensureStarted()
    }
    const cmdId = `open-${crypto.randomBytes(6).toString('hex')}`
    const line = `open ${JSON.stringify(target)}`
    const res = await this.bridge.sendCommand({
      cmd_id: cmdId,
      line,
      mode: this.config.executionMode
    })
    this.recordAudit({
      tool: 'desktop_open',
      actionSummary: `open ${target}`,
      decision: 'allow',
      reason: res.ok ? 'opened' : (res.error ?? 'failed'),
      durationMs: Math.round(performance.now() - started),
      ok: res.ok
    })
    return { ok: res.ok, error: res.error }
  }

  async drawGuide(draw: InkDrawData): Promise<{ ok: boolean; error?: string }> {
    const started = performance.now()
    this.touchActivity()
    if (!this.bridge.isConnected) {
      await this.ensureStarted()
    }
    if (!this.bridge.getLatestFrame() && !this.bridge.isFramesHeld) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.bridge.off('frame', onFrame)
          resolve()
        }, 800)
        const onFrame = (): void => {
          clearTimeout(timer)
          resolve()
        }
        this.bridge.once('frame', onFrame)
      })
    }
    const sent = this.bridge.sendInkDraw(draw)
    this.recordAudit({
      tool: 'desktop_guide',
      actionSummary: `draw ${draw.shapes.length} shape(s)`,
      decision: 'allow',
      reason: 'visual guide only (no input)',
      durationMs: Math.round(performance.now() - started),
      ok: sent
    })
    return sent ? { ok: true } : { ok: false, error: 'helper not connected' }
  }

  stopExecution(reason = 'manual stop'): { ok: boolean } {
    this.emergencyStopped = true
    this.pausedForUser = false
    this.gate.resetSessionState()
    this.bridge.sendReleaseAll()
    if (this.hudVisible) {
      this.hudStatus = 'stopping'
      this.hudCurrentAction = '已停止'
      this.hudPauseReason = null
      this.emitHudState()
      this.scheduleHudHide(1200)
    }
    this.recordAudit({
      tool: 'desktop_stop',
      actionSummary: `stop & release_all (${reason})`,
      decision: 'allow',
      reason,
      durationMs: 0,
      ok: true
    })
    return { ok: true }
  }

  /**
   * Phase 4: WebRTC remote desktop session exclusivity & high-frequency input dispatch.
   */
  setRemoteControlActive(active: boolean): void {
    this.remoteControlActive = active
    if (!active) {
      this.bridge.sendReleaseAll()
    } else {
      this.touchActivity()
      if (!this.bridge.isConnected && this.isRemoteInputAvailable().available) {
        void this.ensureStarted().catch((err) => {
          log.warn('Failed to pre-warm ola-desktop-helper for remote session', {
            error: err instanceof Error ? err.message : String(err)
          })
        })
      }
    }
    this.emit('status-changed', this.getStatus())
  }

  isRemoteInputAvailable(): { available: boolean; error?: string } {
    const cap = resolvePlatformCapability(this.binaryOptions.platform, this.binaryOptions.arch)
    if (cap.supportTier === 'unsupported') {
      return {
        available: false,
        error: cap.reason ?? 'Desktop input is unsupported on this platform.'
      }
    }
    if (!this.launcher.getBinaryPath()) {
      return {
        available: false,
        error: 'Embedded ola-desktop-helper binary is not installed.'
      }
    }
    return { available: true }
  }

  /**
   * Synchronous 300Hz fire-and-forget remote input dispatch for WebRTC remote control.
   * Triggers on-demand helper startup if not yet connected.
   */
  sendRemoteInputSync(
    event: RemoteInputEvent
  ): { success: true } | { success: false; error: string } {
    const availability = this.isRemoteInputAvailable()
    if (!availability.available) {
      return {
        success: false,
        error: availability.error ?? 'Desktop input backend is unavailable.'
      }
    }
    this.touchActivity()
    if (!this.bridge.isConnected) {
      void this.ensureStarted().catch((err) => {
        log.warn('Failed to start ola-desktop-helper for remote input', {
          error: err instanceof Error ? err.message : String(err)
        })
      })
      return {
        success: false,
        error: 'Desktop native helper is starting; please retry shortly.'
      }
    }
    const sent = this.bridge.sendRemoteInput(event)
    return sent
      ? { success: true }
      : { success: false, error: 'Failed to dispatch remote.input to ola-desktop-helper.' }
  }

  async dispatchRemoteInput(event: RemoteInputEvent): Promise<boolean> {
    if (!this.remoteControlActive) {
      return false
    }
    this.touchActivity()
    if (!this.bridge.isConnected) {
      try {
        await this.ensureStarted()
      } catch {
        return false
      }
    }
    return this.bridge.sendRemoteInput(event)
  }

  onWorkspaceSwitch(): void {
    this.stopExecution('workspace switch')
  }

  sleep(): Promise<void> {
    if (this.pendingSleep) return this.pendingSleep
    const p = this.doSleep().finally(() => {
      if (this.pendingSleep === p) {
        this.pendingSleep = null
      }
    })
    this.pendingSleep = p
    return p
  }

  private async doSleep(): Promise<void> {
    this.clearIdleTimer()
    if (this.escapeSleepTimer) {
      clearTimeout(this.escapeSleepTimer)
      this.escapeSleepTimer = null
    }
    if (this.remoteControlActive) return
    this.bridge.sendReleaseAll()
    await this.launcher.stop()
    await this.bridge.stop()
    if (this.state !== 'unsupported') {
      this.state = 'sleeping'
    }
    this.resetHudState()
    this.emit('status-changed', this.getStatus())
  }

  async shutdown(): Promise<void> {
    this.clearIdleTimer()
    if (this.escapeSleepTimer) {
      clearTimeout(this.escapeSleepTimer)
      this.escapeSleepTimer = null
    }
    this.remoteControlActive = false
    this.bridge.sendReleaseAll()
    await this.launcher.stop()
    await this.bridge.stop()
    if (this.state !== 'unsupported') {
      this.state = 'stopped'
    }
    this.resetHudState()
    this.emit('status-changed', this.getStatus())
  }

  private touchActivity(): void {
    this.clearIdleTimer()
    if (this.idleSleepMs <= 0) return
    this.idleTimer = setTimeout(() => {
      if (!this.remoteControlActive && this.acpMutex.pendingCount === 0) {
        log.info('DesktopEngineService entering idle sleep')
        void this.sleep()
      }
    }, this.idleSleepMs)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private isAppExcluded(appNameOrBundle: string): boolean {
    const lower = appNameOrBundle.toLowerCase()
    return this.config.excludedApps.some((ex) => ex.toLowerCase() === lower)
  }

  private recordAudit(entry: Omit<DesktopAuditEntry, 'id' | 'timestamp' | 'mode'>): void {
    this.auditLog.unshift({
      id: `audit-${crypto.randomBytes(5).toString('hex')}`,
      timestamp: Date.now(),
      mode: this.config.executionMode,
      ...entry
    })
    while (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.pop()
    }
  }
}

let singleton: DesktopEngineService | null = null

export function getDesktopEngineService(): DesktopEngineService {
  if (!singleton) {
    singleton = new DesktopEngineService({
      riskDecider: createFastModelRiskDecider()
    })
  }
  return singleton
}

export function resetDesktopEngineServiceForTests(): void {
  singleton = null
}
