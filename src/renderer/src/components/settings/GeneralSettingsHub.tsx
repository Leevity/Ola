import { useShallow } from 'zustand/react/shallow'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FolderOpen, Volume2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { Switch } from '@renderer/components/ui/switch'
import { Textarea } from '@renderer/components/ui/textarea'
import { LANGUAGE_OPTIONS } from '@renderer/lib/i18n-language'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import {
  clampCompressionThreshold,
  MAX_CONTEXT_COMPRESSION_THRESHOLD,
  MIN_CONTEXT_COMPRESSION_THRESHOLD
} from '@renderer/lib/agent/context-compression'
import {
  previewNotificationSound,
  type NotificationSoundKind
} from '@renderer/lib/notification-sounds'
import {
  isProviderAvailableForModelSelection,
  useProviderStore
} from '@renderer/stores/provider-store'
import {
  clampMaxConcurrentSubAgents,
  clampMaxParallelToolCalls,
  clampProviderRetryMaxAttempts,
  MAX_MAX_CONCURRENT_SUB_AGENTS,
  MAX_MAX_PARALLEL_TOOL_CALLS,
  MAX_PROVIDER_RETRY_MAX_ATTEMPTS,
  MIN_MAX_CONCURRENT_SUB_AGENTS,
  MIN_MAX_PARALLEL_TOOL_CALLS,
  MIN_PROVIDER_RETRY_MAX_ATTEMPTS,
  resolveShellExecutable,
  type ShellExecutionEndpoint,
  useSettingsStore
} from '@renderer/stores/settings-store'
import {
  DraftInput,
  SETTINGS_PANEL_CLASS,
  SettingField,
  SettingGroup,
  SettingRow,
  SettingsSegmentedTabs
} from './settings-primitives'
import { NetworkProxyPanel } from './NetworkProxyPanel'
import { useHubTabState } from './SettingsHubTabs'

const GENERAL_SUB_TABS = ['app', 'agent', 'shell', 'network'] as const
type GeneralSubTab = (typeof GENERAL_SUB_TABS)[number]

interface ShellEndpointOption {
  value: ShellExecutionEndpoint
  labelKey: string
  descKey: string
}

const SHELL_ENVIRONMENT_VARIABLE_LINE_RE = /^(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*=.*$/

function getInvalidShellEnvironmentVariablesLine(text: string): number | null {
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? ''
    if (!line || line.startsWith('#')) continue
    if (!SHELL_ENVIRONMENT_VARIABLE_LINE_RE.test(line)) {
      return index + 1
    }
  }
  return null
}

function getShellEndpointOptions(platform: string): ShellEndpointOption[] {
  const normalizedPlatform = platform.toLowerCase()
  const base: ShellEndpointOption[] = [
    {
      value: 'auto',
      labelKey: 'system.shell.endpoint.options.auto.label',
      descKey: 'system.shell.endpoint.options.auto.desc'
    }
  ]

  if (normalizedPlatform === 'win32') {
    return [
      ...base,
      {
        value: 'powershell',
        labelKey: 'system.shell.endpoint.options.powershell.label',
        descKey: 'system.shell.endpoint.options.powershell.desc'
      },
      {
        value: 'pwsh',
        labelKey: 'system.shell.endpoint.options.pwsh.label',
        descKey: 'system.shell.endpoint.options.pwsh.desc'
      },
      {
        value: 'cmd',
        labelKey: 'system.shell.endpoint.options.cmd.label',
        descKey: 'system.shell.endpoint.options.cmd.desc'
      },
      {
        value: 'custom',
        labelKey: 'system.shell.endpoint.options.custom.label',
        descKey: 'system.shell.endpoint.options.custom.desc'
      }
    ]
  }

  return [
    ...base,
    {
      value: 'zsh',
      labelKey: 'system.shell.endpoint.options.zsh.label',
      descKey: 'system.shell.endpoint.options.zsh.desc'
    },
    {
      value: 'bash',
      labelKey: 'system.shell.endpoint.options.bash.label',
      descKey: 'system.shell.endpoint.options.bash.desc'
    },
    {
      value: 'sh',
      labelKey: 'system.shell.endpoint.options.sh.label',
      descKey: 'system.shell.endpoint.options.sh.desc'
    },
    {
      value: 'custom',
      labelKey: 'system.shell.endpoint.options.custom.label',
      descKey: 'system.shell.endpoint.options.custom.desc'
    }
  ]
}

function GeneralAppPane(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      collapseExecutionRunsByDefault: s.collapseExecutionRunsByDefault,
      language: s.language,
      lastProjectDirectory: s.lastProjectDirectory,
      notificationSounds: s.notificationSounds,
      projectDefaultDirectory: s.projectDefaultDirectory,
      projectDefaultDirectoryMode: s.projectDefaultDirectoryMode,
      toolExecutionDensity: s.toolExecutionDensity,
      toolbarCollapsedByDefault: s.toolbarCollapsedByDefault,
      updateSettings: s.updateSettings
    }))
  )

  const effectiveProjectDirectory =
    settings.projectDefaultDirectoryMode === 'custom' && settings.projectDefaultDirectory.trim()
      ? settings.projectDefaultDirectory.trim()
      : settings.lastProjectDirectory.trim()

  const handlePickProjectDefaultDirectory = useCallback(async () => {
    const result = (await ipcClient.invoke(IPC.FS_SELECT_FOLDER, {
      defaultPath: effectiveProjectDirectory || undefined
    })) as { canceled?: boolean; path?: string }
    if (result.canceled || !result.path) return
    settings.updateSettings({
      projectDefaultDirectoryMode: 'custom',
      projectDefaultDirectory: result.path,
      lastProjectDirectory: result.path
    })
  }, [effectiveProjectDirectory, settings])

  const soundItems: ReadonlyArray<{
    kind: NotificationSoundKind
    titleKey: string
    defaultTitle: string
    descKey: string
    defaultDesc: string
  }> = [
    {
      kind: 'taskComplete',
      titleKey: 'general.sounds.taskComplete',
      defaultTitle: 'Task Completed',
      descKey: 'general.sounds.taskCompleteDesc',
      defaultDesc: 'Play a gentle chime when an Agent run finishes.'
    },
    {
      kind: 'permissionApproval',
      titleKey: 'general.sounds.permissionApproval',
      defaultTitle: 'Permission Approval Required',
      descKey: 'general.sounds.permissionApprovalDesc',
      defaultDesc: 'Play a sound when a tool request waits for your approval.'
    },
    {
      kind: 'planApproval',
      titleKey: 'general.sounds.planApproval',
      defaultTitle: 'Plan Approval Ready',
      descKey: 'general.sounds.planApprovalDesc',
      defaultDesc: 'Play a sound when a Clarify plan is ready for review.'
    }
  ]

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingGroup title={t('general.groups.basic', { defaultValue: 'Basic' })}>
        <SettingRow title={t('general.language')} description={t('general.languageDesc')} wide>
          <Select
            value={settings.language}
            onValueChange={(v) =>
              settings.updateSettings({ language: v as typeof settings.language })
            }
          >
            <SelectTrigger id="settings-language" className="h-8 w-full text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LANGUAGE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value} className="text-xs">
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          title={t('general.projectDefaultDirectory.useCustom')}
          description={t('general.projectDefaultDirectory.useCustomDesc')}
        >
          <Switch
            id="settings-project-directory-custom"
            checked={settings.projectDefaultDirectoryMode === 'custom'}
            onCheckedChange={(checked) =>
              settings.updateSettings({
                projectDefaultDirectoryMode: checked ? 'custom' : 'last-used'
              })
            }
          />
        </SettingRow>

        <SettingField
          title={t('general.projectDefaultDirectory.title')}
          description={t('general.projectDefaultDirectory.effective', {
            path:
              effectiveProjectDirectory || t('general.projectDefaultDirectory.effectiveFallback')
          })}
          last
        >
          <div className="flex flex-wrap items-center gap-2">
            <DraftInput
              id="settings-project-directory"
              value={settings.projectDefaultDirectory}
              disabled={settings.projectDefaultDirectoryMode !== 'custom'}
              transform={(draft) => draft.trim()}
              onCommit={(next) =>
                settings.updateSettings({
                  projectDefaultDirectory: next,
                  projectDefaultDirectoryMode: next ? 'custom' : 'last-used'
                })
              }
              placeholder="/Users/you/workspace"
              className="h-8 max-w-md flex-1 text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => void handlePickProjectDefaultDirectory()}
              disabled={settings.projectDefaultDirectoryMode !== 'custom'}
            >
              <FolderOpen className="size-3.5" />
              {t('general.projectDefaultDirectory.pickDirectory')}
            </Button>
          </div>
        </SettingField>
      </SettingGroup>

      <SettingGroup title={t('general.groups.workspace', { defaultValue: 'Workspace Behavior' })}>
        <SettingRow
          title={t('general.toolbarCollapsedByDefault')}
          description={t('general.toolbarCollapsedByDefaultDesc')}
        >
          <Switch
            id="settings-toolbar-collapsed"
            checked={settings.toolbarCollapsedByDefault}
            onCheckedChange={(checked) =>
              settings.updateSettings({ toolbarCollapsedByDefault: checked })
            }
          />
        </SettingRow>

        <SettingRow
          title={t('general.collapseExecutionRunsByDefault')}
          description={t('general.collapseExecutionRunsByDefaultDesc')}
        >
          <Switch
            id="settings-runs-collapsed"
            checked={settings.collapseExecutionRunsByDefault}
            onCheckedChange={(checked) =>
              settings.updateSettings({ collapseExecutionRunsByDefault: checked })
            }
          />
        </SettingRow>

        <SettingRow
          title={t('general.toolExecutionDensity')}
          description={t('general.toolExecutionDensityDesc')}
          last
        >
          <Select
            value={settings.toolExecutionDensity}
            onValueChange={(value) =>
              settings.updateSettings({
                toolExecutionDensity: value as typeof settings.toolExecutionDensity
              })
            }
          >
            <SelectTrigger id="settings-tool-density" className="h-8 w-36 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="compact" className="text-xs">
                {t('general.toolExecutionDensityCompact')}
              </SelectItem>
              <SelectItem value="balanced" className="text-xs">
                {t('general.toolExecutionDensityBalanced')}
              </SelectItem>
              <SelectItem value="verbose" className="text-xs">
                {t('general.toolExecutionDensityVerbose')}
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t('general.sounds.title', { defaultValue: 'Notification Sounds' })}>
        {soundItems.map((item, idx) => (
          <SettingRow
            key={item.kind}
            title={t(item.titleKey, { defaultValue: item.defaultTitle })}
            description={t(item.descKey, { defaultValue: item.defaultDesc })}
            last={idx === soundItems.length - 1}
          >
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 text-muted-foreground hover:text-foreground"
                onClick={() => previewNotificationSound(item.kind)}
                title={t('general.sounds.preview', { defaultValue: 'Preview sound' })}
                aria-label={t('general.sounds.preview', { defaultValue: 'Preview sound' })}
              >
                <Volume2 className="size-3.5" />
              </Button>
              <Switch
                checked={Boolean(settings.notificationSounds?.[item.kind])}
                onCheckedChange={(checked) =>
                  settings.updateSettings({
                    notificationSounds: {
                      ...settings.notificationSounds,
                      [item.kind]: checked
                    }
                  })
                }
              />
            </div>
          </SettingRow>
        ))}
      </SettingGroup>
    </div>
  )
}

function GeneralAgentPane(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      contextCompressionEnabled: s.contextCompressionEnabled,
      contextCompressionModel: s.contextCompressionModel,
      contextCompressionThreshold: s.contextCompressionThreshold,
      maxConcurrentSubAgents: s.maxConcurrentSubAgents,
      maxParallelToolCalls: s.maxParallelToolCalls,
      providerRetryMaxAttempts: s.providerRetryMaxAttempts,
      toolResultFormat: s.toolResultFormat,
      updateSettings: s.updateSettings
    }))
  )
  const providers = useProviderStore((state) => state.providers)

  const compressionModels = useMemo(
    () =>
      providers.flatMap((provider) =>
        provider.models
          .filter(
            (model) =>
              model.enabled &&
              (model.category ?? 'chat') === 'chat' &&
              isProviderAvailableForModelSelection(provider)
          )
          .map((model) => ({
            value: `${provider.id}::${model.id}`,
            label: `${provider.name} · ${model.name ?? model.id}`
          }))
      ),
    [providers]
  )

  const compressionValue = settings.contextCompressionModel
    ? `${settings.contextCompressionModel.providerId}::${settings.contextCompressionModel.modelId}`
    : 'current'

  const makeBoundedIntTransform =
    (min: number, max: number) =>
    (draft: string): string | null => {
      const parsed = Number.parseInt(draft.trim(), 10)
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) return null
      return String(parsed)
    }

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingGroup
        title={t('general.groups.contextCompression', { defaultValue: 'Context Compression' })}
      >
        <SettingRow
          title={t('general.contextCompression')}
          description={t('general.contextCompressionDesc')}
          last={!settings.contextCompressionEnabled}
        >
          <Switch
            checked={settings.contextCompressionEnabled}
            onCheckedChange={(checked) =>
              settings.updateSettings({ contextCompressionEnabled: checked })
            }
          />
        </SettingRow>

        {settings.contextCompressionEnabled ? (
          <>
            <SettingRow
              title={t('general.contextCompressionThreshold')}
              description={t('general.contextCompressionThresholdDesc')}
            >
              <div className="flex items-center gap-1.5">
                <DraftInput
                  type="number"
                  min={Math.round(MIN_CONTEXT_COMPRESSION_THRESHOLD * 100)}
                  max={Math.round(MAX_CONTEXT_COMPRESSION_THRESHOLD * 100)}
                  value={String(Math.round(settings.contextCompressionThreshold * 100))}
                  transform={makeBoundedIntTransform(
                    Math.round(MIN_CONTEXT_COMPRESSION_THRESHOLD * 100),
                    Math.round(MAX_CONTEXT_COMPRESSION_THRESHOLD * 100)
                  )}
                  onCommit={(next) =>
                    settings.updateSettings({
                      contextCompressionThreshold: clampCompressionThreshold(Number(next) / 100)
                    })
                  }
                  className="h-8 w-20 text-right font-mono text-xs"
                />
                <span className="text-xs text-muted-foreground">%</span>
              </div>
            </SettingRow>

            <SettingRow title={t('general.contextCompressionModel')} wide last>
              <Select
                value={compressionValue}
                onValueChange={(value) => {
                  const [providerId, modelId] = value === 'current' ? [] : value.split('::')
                  settings.updateSettings({
                    contextCompressionModel: providerId && modelId ? { providerId, modelId } : null
                  })
                }}
              >
                <SelectTrigger className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="current" className="text-xs">
                    {t('general.contextCompressionModelCurrent')}
                  </SelectItem>
                  {compressionModels.map((model) => (
                    <SelectItem key={model.value} value={model.value} className="text-xs">
                      {model.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingRow>
          </>
        ) : null}
      </SettingGroup>

      <SettingGroup
        title={t('general.groups.concurrency', { defaultValue: 'Execution Limits & Protocol' })}
      >
        <SettingRow
          title={t('general.maxParallelToolCalls')}
          description={t('general.maxParallelToolCallsDesc')}
        >
          <DraftInput
            type="number"
            min={MIN_MAX_PARALLEL_TOOL_CALLS}
            max={MAX_MAX_PARALLEL_TOOL_CALLS}
            value={String(settings.maxParallelToolCalls)}
            transform={makeBoundedIntTransform(
              MIN_MAX_PARALLEL_TOOL_CALLS,
              MAX_MAX_PARALLEL_TOOL_CALLS
            )}
            onCommit={(next) =>
              settings.updateSettings({
                maxParallelToolCalls: clampMaxParallelToolCalls(Number(next))
              })
            }
            className="h-8 w-20 text-right font-mono text-xs"
          />
        </SettingRow>

        <SettingRow
          title={t('general.maxConcurrentSubAgents')}
          description={t('general.maxConcurrentSubAgentsDesc')}
        >
          <DraftInput
            type="number"
            min={MIN_MAX_CONCURRENT_SUB_AGENTS}
            max={MAX_MAX_CONCURRENT_SUB_AGENTS}
            value={String(settings.maxConcurrentSubAgents)}
            transform={makeBoundedIntTransform(
              MIN_MAX_CONCURRENT_SUB_AGENTS,
              MAX_MAX_CONCURRENT_SUB_AGENTS
            )}
            onCommit={(next) =>
              settings.updateSettings({
                maxConcurrentSubAgents: clampMaxConcurrentSubAgents(Number(next))
              })
            }
            className="h-8 w-20 text-right font-mono text-xs"
          />
        </SettingRow>

        <SettingRow
          title={t('general.providerRetryMaxAttempts')}
          description={t('general.providerRetryMaxAttemptsDesc')}
        >
          <DraftInput
            type="number"
            min={MIN_PROVIDER_RETRY_MAX_ATTEMPTS}
            max={MAX_PROVIDER_RETRY_MAX_ATTEMPTS}
            value={String(settings.providerRetryMaxAttempts)}
            transform={makeBoundedIntTransform(
              MIN_PROVIDER_RETRY_MAX_ATTEMPTS,
              MAX_PROVIDER_RETRY_MAX_ATTEMPTS
            )}
            onCommit={(next) =>
              settings.updateSettings({
                providerRetryMaxAttempts: clampProviderRetryMaxAttempts(Number(next))
              })
            }
            className="h-8 w-20 text-right font-mono text-xs"
          />
        </SettingRow>

        <SettingRow
          title={t('general.toolResultFormat')}
          description={t('general.toolResultFormatDesc')}
          last
        >
          <Select
            value={settings.toolResultFormat}
            onValueChange={(toolResultFormat: 'toon' | 'json') =>
              settings.updateSettings({ toolResultFormat })
            }
          >
            <SelectTrigger className="h-8 w-40 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="toon" className="text-xs">
                {t('general.toolResultFormatToon')}
              </SelectItem>
              <SelectItem value="json" className="text-xs">
                {t('general.toolResultFormatJson')}
              </SelectItem>
            </SelectContent>
          </Select>
        </SettingRow>
      </SettingGroup>
    </div>
  )
}

function GeneralShellPane(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const settings = useSettingsStore(
    useShallow((s) => ({
      customShellExecutable: s.customShellExecutable,
      shellEnvironmentVariablesText: s.shellEnvironmentVariablesText,
      shellExecutionEndpoint: s.shellExecutionEndpoint,
      updateSettings: s.updateSettings
    }))
  )
  const platform = window.ola?.desktop?.platform ?? ''
  const [shellEnvironmentVariablesDraft, setShellEnvironmentVariablesDraft] = useState(
    settings.shellEnvironmentVariablesText
  )

  const invalidShellEnvironmentVariablesLine = useMemo(
    () => getInvalidShellEnvironmentVariablesLine(shellEnvironmentVariablesDraft),
    [shellEnvironmentVariablesDraft]
  )

  const handleShellEnvironmentVariablesChange = useCallback(
    (value: string) => {
      setShellEnvironmentVariablesDraft(value)
      if (getInvalidShellEnvironmentVariablesLine(value) === null) {
        settings.updateSettings({ shellEnvironmentVariablesText: value })
      }
    },
    [settings]
  )

  useEffect(() => {
    if (useSettingsStore.persist.hasHydrated()) return
    return useSettingsStore.persist.onFinishHydration(() => {
      setShellEnvironmentVariablesDraft(useSettingsStore.getState().shellEnvironmentVariablesText)
    })
  }, [])

  const shellOptions = getShellEndpointOptions(platform)
  const activeShellOption =
    shellOptions.find((option) => option.value === settings.shellExecutionEndpoint) ??
    shellOptions[0]
  const selectedShellEndpoint = activeShellOption.value
  const resolvedShell = resolveShellExecutable({
    endpoint: selectedShellEndpoint,
    customShellExecutable: settings.customShellExecutable,
    platform
  })

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingGroup title={t('system.shell.endpoint.title')}>
        <SettingRow
          title={t('system.shell.endpoint.title')}
          description={
            <>
              <span>{t('system.shell.endpoint.desc')}</span>
              {activeShellOption ? (
                <span className="mt-0.5 block text-muted-foreground/80">
                  {t(activeShellOption.descKey)}
                </span>
              ) : null}
            </>
          }
          wide
        >
          <div className="flex w-full items-center gap-2">
            <Select
              value={selectedShellEndpoint}
              onValueChange={(value: ShellExecutionEndpoint) =>
                settings.updateSettings({ shellExecutionEndpoint: value })
              }
            >
              <SelectTrigger id="settings-shell-endpoint" className="h-8 flex-1 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectLabel>{t('system.shell.endpoint.selectLabel')}</SelectLabel>
                  {shellOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value} className="text-xs">
                      {t(option.labelKey)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Badge variant="secondary" className="shrink-0 text-[11px]">
              {platform === 'win32'
                ? 'Windows'
                : platform === 'darwin'
                  ? 'macOS'
                  : platform === 'linux'
                    ? 'Linux'
                    : platform || 'OS'}
            </Badge>
          </div>
        </SettingRow>

        {selectedShellEndpoint === 'custom' ? (
          <SettingRow title={t('system.shell.customPath')} wide>
            <DraftInput
              id="settings-shell-custom-path"
              value={settings.customShellExecutable}
              transform={(draft) => draft.trim()}
              onCommit={(next) => settings.updateSettings({ customShellExecutable: next })}
              placeholder={
                platform === 'win32'
                  ? t('system.shell.customPlaceholderWindows')
                  : t('system.shell.customPlaceholderPosix')
              }
              className="h-8 w-full font-mono text-xs"
            />
          </SettingRow>
        ) : null}

        <div className="py-3">
          <p className="rounded-lg border border-border/60 bg-muted/20 px-3 py-2 font-mono text-xs text-muted-foreground break-all">
            {resolvedShell
              ? t('system.shell.resolvedShell', { shell: resolvedShell })
              : t('system.shell.resolvedAuto')}
          </p>
        </div>

        <SettingField
          title={t('system.shell.environment.title')}
          description={t('system.shell.environment.desc')}
          last
        >
          <Textarea
            id="settings-shell-environment"
            aria-invalid={invalidShellEnvironmentVariablesLine !== null}
            value={shellEnvironmentVariablesDraft}
            onChange={(event) => handleShellEnvironmentVariablesChange(event.target.value)}
            placeholder={t('system.shell.environment.placeholder')}
            rows={7}
            className={`font-mono text-xs leading-5 ${
              invalidShellEnvironmentVariablesLine !== null
                ? 'border-destructive focus-visible:ring-destructive'
                : ''
            }`}
          />
          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
            <p>{t('system.shell.environment.formatHint')}</p>
            <p>{t('system.shell.environment.precedenceHint')}</p>
            <p>{t('system.shell.environment.newSessionHint')}</p>
            {invalidShellEnvironmentVariablesLine !== null ? (
              <p className="text-destructive">
                {t('system.shell.environment.validationError', {
                  line: invalidShellEnvironmentVariablesLine
                })}
              </p>
            ) : null}
          </div>
        </SettingField>
      </SettingGroup>
    </div>
  )
}

export function GeneralSettingsHub({
  initialSubTab = 'app'
}: {
  initialSubTab?: GeneralSubTab
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [tab, setTab] = useHubTabState<GeneralSubTab>('general', initialSubTab, GENERAL_SUB_TABS)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SettingsSegmentedTabs
        active={tab}
        onChange={(id) => setTab(id as GeneralSubTab)}
        tabs={[
          { id: 'app', label: t('general.tabs.app', { defaultValue: 'App' }) },
          { id: 'agent', label: t('general.tabs.agent', { defaultValue: 'Agent & Tasks' }) },
          { id: 'shell', label: t('general.tabs.shell', { defaultValue: 'Terminal & Shell' }) },
          { id: 'network', label: t('network.tabLabel', { defaultValue: 'Network Proxy' }) }
        ]}
      />
      <div key={tab} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'app' ? (
          <GeneralAppPane />
        ) : tab === 'agent' ? (
          <GeneralAgentPane />
        ) : tab === 'shell' ? (
          <GeneralShellPane />
        ) : (
          <NetworkProxyPanel />
        )}
      </div>
    </div>
  )
}
