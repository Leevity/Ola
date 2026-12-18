import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  Mic,
  MousePointer2,
  OctagonX,
  RefreshCw,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useUIStore } from '@renderer/stores/ui-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import {
  SettingsEmptyState,
  SettingsInfoNotice,
  SettingsPageHeader,
  SettingsSafetyNotice,
  SettingsSectionCard
} from './settings-primitives'
import type {
  DesktopAuditEntry,
  DesktopAutomationConfig,
  DesktopDryRunResult,
  DesktopEngineStatusSnapshot,
  DesktopExecutionMode
} from '../../../../shared/desktop-automation'

const EXECUTION_MODES: DesktopExecutionMode[] = ['dry-run', 'background', 'guide', 'drive']

function parseAppList(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

export function DesktopAutomationPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const openSettingsPage = useUIStore((state) => state.openSettingsPage)
  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const [status, setStatus] = useState<DesktopEngineStatusSnapshot | null>(null)
  const [auditEntries, setAuditEntries] = useState<DesktopAuditEntry[]>([])
  const [dryRunResult, setDryRunResult] = useState<DesktopDryRunResult | null>(null)
  const [runningDryRun, setRunningDryRun] = useState(false)
  const [checkingPerms, setCheckingPerms] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [excludedAppsText, setExcludedAppsText] = useState('')
  const [privateAppDraft, setPrivateAppDraft] = useState('')

  const syncDraftFields = useCallback((cfg: DesktopAutomationConfig): void => {
    setExcludedAppsText(cfg.excludedApps.join('\n'))
    setPrivateAppDraft(cfg.privateTargetApp ?? '')
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    setLoadError(null)
    try {
      const [nextStatus, nextAudit] = await Promise.all([
        ipcClient.invoke(IPC.DESKTOP_AUTOMATION_STATUS, {
          workspaceId
        }) as Promise<DesktopEngineStatusSnapshot>,
        ipcClient.invoke(IPC.DESKTOP_AUTOMATION_AUDIT_LIST, {
          workspaceId
        }) as Promise<DesktopAuditEntry[]>
      ])
      if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return
      setStatus(nextStatus)
      setAuditEntries(Array.isArray(nextAudit) ? nextAudit.slice(0, 20) : [])
      syncDraftFields(nextStatus.config)
    } catch {
      if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return
      setLoadError('desktopAutomation.errors.loadFailed')
    }
  }, [syncDraftFields, workspaceId])

  useEffect(() => {
    void refresh()
    const unsubscribe = ipcClient.on(IPC.DESKTOP_AUTOMATION_STATUS_CHANGED, (payload) => {
      const snapshot = payload as DesktopEngineStatusSnapshot
      if (snapshot && typeof snapshot === 'object' && 'state' in snapshot) {
        setStatus(snapshot)
      }
    })
    return () => {
      unsubscribe?.()
    }
  }, [refresh])

  const updateConfig = async (patch: Partial<DesktopAutomationConfig>): Promise<void> => {
    try {
      const updated = (await ipcClient.invoke(IPC.DESKTOP_AUTOMATION_CONFIG_UPDATE, {
        workspaceId,
        patch
      })) as DesktopAutomationConfig
      setStatus((prev) => (prev ? { ...prev, config: updated } : prev))
      syncDraftFields(updated)
    } catch {
      toast.error(
        t('desktopAutomation.errors.configUpdateFailed', {
          defaultValue: 'Failed to update desktop automation settings'
        })
      )
    }
  }

  const handleCheckPermissions = async (): Promise<void> => {
    setCheckingPerms(true)
    try {
      await ipcClient.invoke(IPC.DESKTOP_AUTOMATION_CHECK_PERMISSIONS, { workspaceId })
      await refresh()
    } catch {
      toast.error(
        t('desktopAutomation.errors.permissionCheckFailed', {
          defaultValue: 'Permission check failed'
        })
      )
    } finally {
      setCheckingPerms(false)
    }
  }

  const handleOpenPermissionPane = async (
    pane: 'screenRecording' | 'accessibility' | 'inputMonitoring'
  ): Promise<void> => {
    try {
      await ipcClient.invoke(IPC.DESKTOP_AUTOMATION_OPEN_PERMISSION_SETTINGS, {
        workspaceId,
        pane
      })
    } catch {
      toast.error(
        t('desktopAutomation.errors.openSettingsFailed', {
          defaultValue: 'Could not open System Settings'
        })
      )
    }
  }

  const handleDryRun = async (): Promise<void> => {
    setRunningDryRun(true)
    try {
      const result = (await ipcClient.invoke(IPC.DESKTOP_AUTOMATION_DRY_RUN, {
        workspaceId
      })) as DesktopDryRunResult
      setDryRunResult(result)
      await refresh()
      if (result.ok) {
        toast.success(
          t('desktopAutomation.dryRun.successToast', {
            defaultValue: 'Dry-run self-check passed'
          })
        )
      } else {
        toast.error(
          t('desktopAutomation.dryRun.failedToast', {
            defaultValue: 'Dry-run self-check failed'
          }),
          { description: result.error }
        )
      }
    } catch {
      toast.error(
        t('desktopAutomation.dryRun.failedToast', {
          defaultValue: 'Dry-run self-check failed'
        })
      )
    } finally {
      setRunningDryRun(false)
    }
  }

  const handleEmergencyStop = async (): Promise<void> => {
    setStopping(true)
    try {
      await ipcClient.invoke(IPC.DESKTOP_AUTOMATION_STOP, {
        workspaceId,
        reason: 'Manual emergency stop from settings'
      })
      toast.info(
        t('desktopAutomation.stop.stoppedToast', {
          defaultValue: 'Desktop automation stopped and all keys released'
        })
      )
      await refresh()
    } catch {
      toast.error(
        t('desktopAutomation.errors.stopFailed', {
          defaultValue: 'Failed to stop desktop automation'
        })
      )
    } finally {
      setStopping(false)
    }
  }

  const config = status?.config
  const isUnsupported = status?.supportTier === 'unsupported'
  const isPreview = status?.supportTier === 'preview'

  return (
    <div className="w-full space-y-3">
      <SettingsPageHeader
        icon={MousePointer2}
        title={t('desktopAutomation.title', { defaultValue: 'Desktop Automation' })}
        description={t('desktopAutomation.subtitle', {
          defaultValue:
            'Built-in native desktop engine for observing windows, accessibility trees, and guarded input execution.'
        })}
        action={
          <Button size="sm" variant="outline" onClick={() => openSettingsPage('voice')}>
            <Mic className="mr-1.5 size-3.5" />
            {t('desktopAutomation.voiceSteeringShortcut', {
              defaultValue: 'Voice Steering Settings'
            })}
          </Button>
        }
      />

      <SettingsSafetyNotice>
        {t('desktopAutomation.safetyNotice', {
          defaultValue:
            'High-risk system shortcuts and destructive commands are always blocked or require explicit confirmation. Press Esc twice within 1 second to immediately halt input and release all keys.'
        })}
      </SettingsSafetyNotice>

      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/40 p-3 text-sm"
        >
          <span className="min-w-0 flex-1">
            {t(loadError, { defaultValue: 'Unable to load desktop engine status.' })}
          </span>
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            {t('desktopAutomation.errors.retry', { defaultValue: 'Retry' })}
          </Button>
        </div>
      ) : null}

      {isUnsupported ? (
        <SettingsInfoNotice>
          {t('desktopAutomation.platform.unsupportedNotice', {
            platform: status?.platform ?? '',
            arch: status?.arch ?? '',
            defaultValue:
              'This platform/architecture ({{platform}}-{{arch}}) is not supported by the built-in desktop automation engine.'
          })}
        </SettingsInfoNotice>
      ) : null}

      {isPreview ? (
        <SettingsInfoNotice>
          {t('desktopAutomation.platform.previewNotice', {
            platform: status?.platform ?? '',
            arch: status?.arch ?? '',
            defaultValue:
              'Desktop automation on {{platform}}-{{arch}} is currently in Preview. Some window focus or portal behaviors may vary.'
          })}
        </SettingsInfoNotice>
      ) : null}

      {/* Block 1: Engine Status, OS Permissions & Dry-run Self-check */}
      <SettingsSectionCard
        title={t('desktopAutomation.engine.title', { defaultValue: 'Native Engine & Permissions' })}
        description={t('desktopAutomation.engine.description', {
          defaultValue:
            'Runs locally via the built-in ola-desktop-helper binary with loopback HMAC authentication.'
        })}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={checkingPerms || isUnsupported}
              onClick={() => void handleCheckPermissions()}
            >
              <RefreshCw className={`mr-1.5 size-3.5 ${checkingPerms ? 'animate-spin' : ''}`} />
              {t('desktopAutomation.engine.checkPermissions', {
                defaultValue: 'Check Permissions'
              })}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={runningDryRun || isUnsupported}
              onClick={() => void handleDryRun()}
            >
              <Activity className="mr-1.5 size-3.5" />
              {runningDryRun
                ? t('desktopAutomation.dryRun.running', { defaultValue: 'Checking...' })
                : t('desktopAutomation.dryRun.run', { defaultValue: 'Dry-run Self-check' })}
            </Button>
            <Button
              size="sm"
              variant="destructive"
              disabled={stopping || isUnsupported}
              onClick={() => void handleEmergencyStop()}
            >
              <OctagonX className="mr-1.5 size-3.5" />
              {t('desktopAutomation.stop.button', { defaultValue: 'Emergency Stop' })}
            </Button>
          </div>
        }
      >
        {status ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant={status.state === 'ready' ? 'secondary' : 'outline'}>
                {t(`desktopAutomation.engine.states.${status.state}`, {
                  defaultValue: status.state
                })}
              </Badge>
              <Badge variant="outline">
                {t(`desktopAutomation.platform.tiers.${status.supportTier}`, {
                  defaultValue: status.supportTier
                })}
              </Badge>
              <Badge variant="outline">{status.backend}</Badge>
              {status.helperPid ? (
                <span className="text-muted-foreground">PID {status.helperPid}</span>
              ) : null}
              {status.frontmostApp ? (
                <span className="text-muted-foreground">
                  {t('desktopAutomation.engine.frontmostApp', {
                    app: status.frontmostApp,
                    defaultValue: 'Frontmost: {{app}}'
                  })}
                </span>
              ) : null}
              {status.remoteControlActive ? (
                <Badge variant="destructive">
                  {t('desktopAutomation.engine.remoteControlActive', {
                    defaultValue: 'WebRTC Remote Active'
                  })}
                </Badge>
              ) : null}
            </div>

            {status.lastError ? (
              <p className="text-xs text-destructive">{status.lastError}</p>
            ) : null}

            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  ['screenRecording', status.permissions.screenRecording],
                  ['accessibility', status.permissions.accessibility],
                  ['postEvents', status.permissions.postEvents],
                  ['inputMonitoring', status.permissions.inputMonitoring]
                ] as const
              ).map(([permKey, granted]) => (
                <div
                  key={permKey}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/10 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2">
                    {granted ? (
                      <CheckCircle2 className="size-4 text-emerald-600" />
                    ) : (
                      <CircleAlert className="size-4 text-amber-600" />
                    )}
                    <span>
                      {t(`desktopAutomation.permissions.${permKey}`, {
                        defaultValue: permKey
                      })}
                    </span>
                  </div>
                  {!granted &&
                  status.platform === 'darwin' &&
                  (permKey === 'screenRecording' ||
                    permKey === 'accessibility' ||
                    permKey === 'inputMonitoring') ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => void handleOpenPermissionPane(permKey)}
                    >
                      <ExternalLink className="mr-1 size-3" />
                      {t('desktopAutomation.permissions.openSettings', {
                        defaultValue: 'Open Settings'
                      })}
                    </Button>
                  ) : (
                    <Badge variant={granted ? 'secondary' : 'outline'} className="text-[11px]">
                      {granted
                        ? t('desktopAutomation.permissions.granted', { defaultValue: 'Granted' })
                        : t('desktopAutomation.permissions.missing', { defaultValue: 'Required' })}
                    </Badge>
                  )}
                </div>
              ))}
            </div>

            {status.permissions.guidance ? (
              <p className="text-xs text-muted-foreground">{status.permissions.guidance}</p>
            ) : null}

            {dryRunResult ? (
              <SettingsInfoNotice>
                {dryRunResult.ok
                  ? t('desktopAutomation.dryRun.summaryOk', {
                      app: dryRunResult.frontmostApp ?? 'Unknown',
                      count: dryRunResult.elementCount,
                      ms: dryRunResult.durationMs,
                      defaultValue:
                        'Dry-run OK: frontmost={{app}}, {{count}} AX elements, {{ms}}ms.'
                    })
                  : t('desktopAutomation.dryRun.summaryFailed', {
                      error: dryRunResult.error ?? 'Unknown error',
                      defaultValue: 'Dry-run failed: {{error}}'
                    })}
              </SettingsInfoNotice>
            ) : null}
          </div>
        ) : null}
      </SettingsSectionCard>

      {/* Block 2: Execution Mode & Drive Secondary Consent */}
      {config ? (
        <SettingsSectionCard
          title={t('desktopAutomation.mode.title', { defaultValue: 'Execution Mode' })}
          description={t('desktopAutomation.mode.description', {
            defaultValue:
              'Choose how much control the agent has over desktop input. Background mode uses accessibility actions without moving your cursor.'
          })}
        >
          <div className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-2">
              {EXECUTION_MODES.map((mode) => {
                const selected = config.executionMode === mode
                const disabled = isUnsupported || (mode === 'drive' && !config.driveConsentGranted)
                return (
                  <button
                    key={mode}
                    type="button"
                    disabled={disabled}
                    onClick={() => void updateConfig({ executionMode: mode })}
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      selected
                        ? 'border-primary bg-primary/5'
                        : 'border-border/60 hover:border-border'
                    } ${disabled ? 'cursor-not-allowed opacity-55' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">
                        {t(`desktopAutomation.mode.options.${mode}.title`, { defaultValue: mode })}
                      </span>
                      {selected ? (
                        <Badge variant="secondary" className="text-[11px]">
                          {t('desktopAutomation.mode.active', { defaultValue: 'Active' })}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t(`desktopAutomation.mode.options.${mode}.desc`, { defaultValue: '' })}
                    </p>
                  </button>
                )
              })}
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
              <div>
                <p className="text-sm font-medium">
                  {t('desktopAutomation.mode.driveConsentTitle', {
                    defaultValue: 'Allow Full Input Control (Drive Mode)'
                  })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('desktopAutomation.mode.driveConsentDesc', {
                    defaultValue:
                      'Explicitly authorize Drive mode so the engine can move your pointer and type into focused apps when accessibility actions are unavailable.'
                  })}
                </p>
              </div>
              <Switch
                aria-label={t('desktopAutomation.mode.driveConsentTitle', {
                  defaultValue: 'Allow Full Input Control (Drive Mode)'
                })}
                checked={config.driveConsentGranted}
                disabled={isUnsupported}
                onCheckedChange={(checked) => {
                  void updateConfig({
                    driveConsentGranted: checked,
                    ...(!checked && config.executionMode === 'drive'
                      ? { executionMode: 'background' }
                      : {})
                  })
                }}
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border/60 p-3">
              <div>
                <p className="text-sm font-medium">
                  {t('desktopAutomation.safety.confirmHighRiskTitle', {
                    defaultValue: 'Require Confirmation for High-Risk Actions'
                  })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('desktopAutomation.safety.confirmHighRiskDesc', {
                    defaultValue:
                      'Prompt before sensitive submits, purchases, or window changes. Hard-deny rules and Quit/Close shortcuts are always enforced even if auto-approve is enabled.'
                  })}
                </p>
              </div>
              <Switch
                aria-label={t('desktopAutomation.safety.confirmHighRiskTitle', {
                  defaultValue: 'Require Confirmation for High-Risk Actions'
                })}
                checked={config.confirmHighRisk}
                disabled={isUnsupported}
                onCheckedChange={(checked) => void updateConfig({ confirmHighRisk: checked })}
              />
            </div>
          </div>
        </SettingsSectionCard>
      ) : null}

      {/* Block 3: Privacy & Safety Gate */}
      {config ? (
        <SettingsSectionCard
          title={t('desktopAutomation.privacy.title', { defaultValue: 'Privacy & Safety Gate' })}
          description={t('desktopAutomation.privacy.description', {
            defaultValue:
              'Control screen capture scope, password field redaction, excluded apps, and hardware emergency stop.'
          })}
        >
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  {t('desktopAutomation.privacy.captureMode', { defaultValue: 'Capture Scope' })}
                </label>
                <Select
                  value={config.captureMode}
                  disabled={isUnsupported}
                  onValueChange={(value) =>
                    void updateConfig({ captureMode: value as 'screen' | 'app' })
                  }
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="screen" className="text-xs">
                      {t('desktopAutomation.privacy.captureModes.screen', {
                        defaultValue: 'Full Screen (Redacted)'
                      })}
                    </SelectItem>
                    <SelectItem value="app" className="text-xs">
                      {t('desktopAutomation.privacy.captureModes.app', {
                        defaultValue: 'Single App Only'
                      })}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {config.captureMode === 'app' ? (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">
                    {t('desktopAutomation.privacy.targetApp', {
                      defaultValue: 'Target App Bundle ID / Name'
                    })}
                  </label>
                  <Input
                    className="h-8 text-xs"
                    value={privateAppDraft}
                    placeholder="com.apple.Safari"
                    onChange={(event) => setPrivateAppDraft(event.target.value)}
                    onBlur={() =>
                      void updateConfig({
                        privateTargetApp: privateAppDraft.trim() || null
                      })
                    }
                  />
                </div>
              ) : null}
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border/60 p-3">
              <div>
                <p className="text-sm font-medium">
                  {t('desktopAutomation.privacy.passwordMasking', {
                    defaultValue: 'Mask Password Fields & Pause Frames'
                  })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('desktopAutomation.privacy.passwordMaskingDesc', {
                    defaultValue:
                      'Automatically hold frames and block input whenever a password manager or secure text field is focused.'
                  })}
                </p>
              </div>
              <Switch
                aria-label={t('desktopAutomation.privacy.passwordMasking', {
                  defaultValue: 'Mask Password Fields & Pause Frames'
                })}
                checked={config.passwordMaskingEnabled}
                disabled={isUnsupported}
                onCheckedChange={(checked) =>
                  void updateConfig({ passwordMaskingEnabled: checked })
                }
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border/60 p-3">
              <div>
                <p className="text-sm font-medium">
                  {t('desktopAutomation.privacy.doubleEscStop', {
                    defaultValue: 'Double-Esc Physical Emergency Stop'
                  })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('desktopAutomation.privacy.doubleEscStopDesc', {
                    defaultValue:
                      'Pressing Esc twice within 1 second immediately halts execution and releases all held keys.'
                  })}
                </p>
              </div>
              <Switch
                aria-label={t('desktopAutomation.privacy.doubleEscStop', {
                  defaultValue: 'Double-Esc Physical Emergency Stop'
                })}
                checked={config.doubleEscEmergencyStop}
                disabled={isUnsupported}
                onCheckedChange={(checked) =>
                  void updateConfig({ doubleEscEmergencyStop: checked })
                }
              />
            </div>

            <div className="flex items-start justify-between gap-4 rounded-lg border border-border/60 p-3">
              <div>
                <p className="text-sm font-medium">
                  {t('desktopAutomation.privacy.fastModelRiskEval', {
                    defaultValue: 'Fast-Model Risk Evaluation'
                  })}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t('desktopAutomation.privacy.fastModelRiskEvalDesc', {
                    defaultValue:
                      'Use the configured fast model to score pixel-level clicks and ambiguous actions (falls back locally if unavailable or >2.5s).'
                  })}
                </p>
              </div>
              <Switch
                aria-label={t('desktopAutomation.privacy.fastModelRiskEval', {
                  defaultValue: 'Fast-Model Risk Evaluation'
                })}
                checked={config.fastModelRiskEvalEnabled}
                disabled={isUnsupported}
                onCheckedChange={(checked) =>
                  void updateConfig({ fastModelRiskEvalEnabled: checked })
                }
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">
                {t('desktopAutomation.privacy.excludedApps', {
                  defaultValue: 'Excluded Applications (one per line)'
                })}
              </label>
              <Textarea
                className="min-h-24 font-mono text-xs"
                value={excludedAppsText}
                disabled={isUnsupported}
                onChange={(event) => setExcludedAppsText(event.target.value)}
                onBlur={() => void updateConfig({ excludedApps: parseAppList(excludedAppsText) })}
              />
            </div>
          </div>
        </SettingsSectionCard>
      ) : null}

      {/* Block 4: Recent 20 Redacted Audit Records */}
      <SettingsSectionCard
        title={t('desktopAutomation.audit.title', { defaultValue: 'Recent Audit Log' })}
        description={t('desktopAutomation.audit.description', {
          defaultValue: 'Latest 20 redacted desktop automation decisions and actions.'
        })}
        action={
          <Button size="sm" variant="ghost" onClick={() => void refresh()}>
            <RefreshCw className="mr-1.5 size-3.5" />
            {t('desktopAutomation.audit.refresh', { defaultValue: 'Refresh' })}
          </Button>
        }
      >
        {auditEntries.length === 0 ? (
          <SettingsEmptyState>
            {t('desktopAutomation.audit.empty', {
              defaultValue: 'No desktop automation actions recorded yet.'
            })}
          </SettingsEmptyState>
        ) : (
          <div className="space-y-2">
            {auditEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-muted/10 px-3 py-2 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {entry.decision === 'deny' ? (
                      <ShieldAlert className="size-3.5 text-destructive" />
                    ) : (
                      <ShieldCheck className="size-3.5 text-emerald-600" />
                    )}
                    <span className="font-medium">{entry.tool}</span>
                    <Badge
                      variant={
                        entry.decision === 'deny'
                          ? 'destructive'
                          : entry.decision === 'confirm'
                            ? 'outline'
                            : 'secondary'
                      }
                      className="text-[10px]"
                    >
                      {entry.decision}
                    </Badge>
                    <span className="text-muted-foreground">{entry.mode}</span>
                    {entry.fastPath ? (
                      <Badge variant="outline" className="text-[10px]">
                        AX fast-path
                      </Badge>
                    ) : null}
                  </div>
                  <p className="truncate text-muted-foreground">{entry.actionSummary}</p>
                  {entry.reason ? (
                    <p className="truncate text-[11px] text-muted-foreground/80">{entry.reason}</p>
                  ) : null}
                </div>
                <div className="shrink-0 text-right text-[11px] text-muted-foreground">
                  <div>{new Date(entry.timestamp).toLocaleTimeString()}</div>
                  <div>{entry.durationMs}ms</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsSectionCard>
    </div>
  )
}
