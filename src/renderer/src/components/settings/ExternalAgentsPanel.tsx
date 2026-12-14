import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bot,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Terminal,
  Trash2
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type {
  AcpAgentOverride,
  AcpAgentsUserConfig,
  AcpPermissionMode,
  CustomAcpAgentConfig
} from '../../../../shared/acp/config'
import { DEFAULT_ACP_AGENTS_CONFIG } from '../../../../shared/acp/config'
import type { AgentCatalogEntry, AgentScanResult } from '../../../../shared/agent-catalog/contracts'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Switch } from '@renderer/components/ui/switch'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useAcpStore } from '@renderer/stores/acp-store'
import {
  SETTINGS_PANEL_CLASS,
  SettingsEmptyState,
  SettingsField,
  SettingsInfoNotice,
  SettingsPageHeader,
  SettingsSectionCard
} from './settings-primitives'

interface AcpCatalogPayload {
  catalog: AgentCatalogEntry[]
  scan: AgentScanResult | null
  mcpServers: Array<{ id: string; name: string; enabled: boolean }>
  config?: AcpAgentsUserConfig
}

const INSTALL_HINTS: Record<string, string> = {
  'claude-code': 'npm install -g @anthropic-ai/claude-code',
  codex: 'npm install -g @openai/codex',
  gemini: 'npm install -g @google/gemini-cli',
  opencode: 'npm install -g opencode-ai'
}

const PERMISSION_MODE_OPTIONS: AcpPermissionMode[] = [
  'standard',
  'approve-edits',
  'read-only',
  'full-access'
]

export function ExternalAgentsPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [loading, setLoading] = useState(true)
  const [rescanning, setRescanning] = useState(false)
  const [saving, setSaving] = useState(false)
  const [catalog, setCatalog] = useState<AgentCatalogEntry[]>([])
  const [scan, setScan] = useState<AgentScanResult | null>(null)
  const [mcpServers, setMcpServers] = useState<
    Array<{ id: string; name: string; enabled: boolean }>
  >([])
  const [config, setConfig] = useState<AcpAgentsUserConfig>(DEFAULT_ACP_AGENTS_CONFIG)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const [newCustomId, setNewCustomId] = useState('')
  const [newCustomName, setNewCustomName] = useState('')
  const [newCustomCommand, setNewCustomCommand] = useState('')
  const [newCustomArgs, setNewCustomArgs] = useState('')
  const [showAddCustom, setShowAddCustom] = useState(false)

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const payload = (await ipcClient.invoke(IPC.ACP_CATALOG_LIST)) as AcpCatalogPayload
      setCatalog(payload.catalog ?? [])
      setScan(payload.scan ?? null)
      setMcpServers(payload.mcpServers ?? [])
      setConfig(payload.config ?? DEFAULT_ACP_AGENTS_CONFIG)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const persistConfig = useCallback(
    async (next: AcpAgentsUserConfig, successMessage?: string) => {
      setSaving(true)
      try {
        const saved = (await ipcClient.invoke(
          IPC.ACP_CONFIG_UPDATE,
          next
        )) as AcpAgentsUserConfig
        setConfig(saved)
        if (successMessage) toast.success(successMessage)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error))
      } finally {
        setSaving(false)
      }
    },
    []
  )

  const handleRescan = async (): Promise<void> => {
    setRescanning(true)
    try {
      const result = (await ipcClient.invoke(IPC.ACP_CATALOG_RESCAN)) as {
        scan?: AgentScanResult | null
      }
      if (result?.scan) setScan(result.scan)
      toast.success(
        t('externalAgents.rescanDone', { defaultValue: 'Local ACP agent scan completed' })
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setRescanning(false)
    }
  }

  const updateOverride = (agentId: string, patch: Partial<AcpAgentOverride>): void => {
    const currentOverride = config.overrides[agentId] ?? {}
    const next: AcpAgentsUserConfig = {
      ...config,
      overrides: {
        ...config.overrides,
        [agentId]: {
          ...currentOverride,
          ...patch
        }
      }
    }
    void persistConfig(next)
  }

  const toggleMcpForBuiltin = (agentId: string, serverId: string): void => {
    const current = config.overrides[agentId]?.mcpServerIds ?? []
    const nextIds = current.includes(serverId)
      ? current.filter((item) => item !== serverId)
      : [...current, serverId]
    updateOverride(agentId, { mcpServerIds: nextIds })
  }

  const handleAddCustomAgent = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    const id = newCustomId.trim().toLowerCase()
    const name = newCustomName.trim()
    const command = newCustomCommand.trim()
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || id === 'subagent') {
      toast.error(
        t('externalAgents.custom.invalidId', {
          defaultValue: 'Agent ID must use lowercase letters, digits, or hyphens'
        })
      )
      return
    }
    if (!name || !command) {
      toast.error(
        t('externalAgents.custom.missingFields', {
          defaultValue: 'Name and command are required'
        })
      )
      return
    }
    if (
      catalog.some((entry) => entry.id === id) ||
      config.customAgents.some((entry) => entry.id === id)
    ) {
      toast.error(
        t('externalAgents.custom.duplicateId', {
          defaultValue: 'An agent with this ID already exists'
        })
      )
      return
    }
    const args = newCustomArgs
      .trim()
      .split(/\s+/)
      .filter(Boolean)
    const entry: CustomAcpAgentConfig = {
      id,
      name,
      enabled: true,
      command,
      args,
      dialectId: 'default',
      permissionMode: 'standard'
    }
    await persistConfig(
      {
        ...config,
        customAgents: [...config.customAgents, entry]
      },
      t('externalAgents.custom.added', { defaultValue: 'Custom ACP agent added' })
    )
    setNewCustomId('')
    setNewCustomName('')
    setNewCustomCommand('')
    setNewCustomArgs('')
    setShowAddCustom(false)
  }

  const handleRemoveCustomAgent = (id: string): void => {
    const nextDefault =
      config.defaultDelegationBackend === id ? 'subagent' : config.defaultDelegationBackend
    void persistConfig(
      {
        ...config,
        defaultDelegationBackend: nextDefault,
        customAgents: config.customAgents.filter((item) => item.id !== id)
      },
      t('externalAgents.custom.removed', { defaultValue: 'Custom ACP agent removed' })
    )
  }

  const handleToggleCustomAgent = (id: string, enabled: boolean): void => {
    void persistConfig({
      ...config,
      customAgents: config.customAgents.map((item) =>
        item.id === id ? { ...item, enabled } : item
      )
    })
  }

  const delegationBackendOptions = useMemo(() => {
    const items: Array<{ id: string; label: string }> = [
      {
        id: 'subagent',
        label: t('externalAgents.delegation.builtinOption', {
          defaultValue: 'Ola Built-in Sub-Agent (Default)'
        })
      }
    ]
    for (const entry of catalog) {
      if (!entry.capabilities.supportsAcp) continue
      const scanEntry = scan?.entries[entry.id]
      const override = config.overrides[entry.id]
      const enabled =
        override?.enabled ?? (scanEntry ? Boolean(scanEntry.found && scanEntry.acpAvailable) : false)
      if (!enabled) continue
      items.push({
        id: entry.id,
        label: `${entry.name} (ACP)`
      })
    }
    for (const custom of config.customAgents) {
      if (!custom.enabled) continue
      items.push({
        id: custom.id,
        label: `${custom.name} (Custom ACP)`
      })
    }
    return items
  }, [catalog, config.customAgents, config.overrides, scan, t])

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader
        title={t('externalAgents.title', { defaultValue: 'External Agents (ACP)' })}
        description={t('externalAgents.subtitle', {
          defaultValue:
            'Connect external ACP-compatible CLI agents and unify them with Ola ACP delegation mode.'
        })}
        icon={Bot}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={handleRescan} disabled={rescanning}>
              {rescanning ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 size-3.5" />
              )}
              {t('externalAgents.rescan', { defaultValue: 'Rescan Local CLIs' })}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => useAcpStore.getState().setDialogOpen(true)}
            >
              <ExternalLink className="mr-1.5 size-3.5" />
              {t('externalAgents.openSessions', { defaultValue: 'Open ACP Sessions' })}
            </Button>
          </div>
        }
      />

      <SettingsInfoNotice>
        {t('externalAgents.fusionNotice', {
          defaultValue:
            'External ACP agents share the same permission ceiling, working folder, cancellation propagation, and implementation/verification evidence gate as built-in sub-agents.'
        })}
      </SettingsInfoNotice>

      {/* Default ACP Delegation Backend */}
      <SettingsSectionCard
        title={t('externalAgents.delegation.title', {
          defaultValue: 'ACP Delegation Execution Backend'
        })}
        description={t('externalAgents.delegation.description', {
          defaultValue:
            'Choose which executor handles delegated tasks by default when a conversation runs in ACP (Delegate) mode.'
        })}
        icon={Bot}
      >
        <SettingsField
          label={t('externalAgents.delegation.backendLabel', {
            defaultValue: 'Default delegation backend'
          })}
          description={t('externalAgents.delegation.backendDesc', {
            defaultValue:
              'You can switch between Ola built-in sub-agents and any enabled external ACP agent.'
          })}
        >
          <select
            className="h-9 min-w-[220px] rounded-lg border border-border/80 bg-background px-3 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            value={config.defaultDelegationBackend}
            disabled={saving}
            onChange={(event) => {
              void persistConfig(
                {
                  ...config,
                  defaultDelegationBackend: event.target.value
                },
                t('externalAgents.saved', { defaultValue: 'ACP agent settings saved' })
              )
            }}
          >
            {delegationBackendOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </SettingsField>
      </SettingsSectionCard>

      {/* Built-in ACP Agents */}
      <SettingsSectionCard
        title={t('externalAgents.builtin.title', { defaultValue: 'Built-in ACP Agents' })}
        description={t('externalAgents.builtin.description', {
          defaultValue:
            'Auto-detected local CLI agents supporting the Agent Client Protocol (Claude Code, Codex, Gemini CLI, OpenCode).'
        })}
        icon={Terminal}
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 p-6 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span>{t('externalAgents.loading', { defaultValue: 'Scanning ACP agents...' })}</span>
          </div>
        ) : catalog.length === 0 ? (
          <div className="p-4">
            <SettingsEmptyState>
              {t('externalAgents.builtin.empty', { defaultValue: 'No catalog agents found' })}
            </SettingsEmptyState>
          </div>
        ) : (
          <div className="divide-y divide-border/50">
            {catalog.map((entry) => {
              const scanEntry = scan?.entries[entry.id]
              const override = config.overrides[entry.id] ?? {}
              const isDetected = Boolean(scanEntry?.found && scanEntry?.acpAvailable)
              const isEnabled = override.enabled ?? isDetected
              const isExpanded = expandedId === entry.id
              const installHint = INSTALL_HINTS[entry.id]

              return (
                <div key={entry.id} className="px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-foreground">{entry.name}</span>
                        <Badge variant={isDetected ? 'default' : 'secondary'} className="text-[11px]">
                          {isDetected
                            ? t('externalAgents.status.ready', { defaultValue: 'Ready' })
                            : scanEntry?.found
                              ? t('externalAgents.status.unavailable', {
                                  defaultValue: 'ACP Unavailable'
                                })
                              : t('externalAgents.status.notInstalled', {
                                  defaultValue: 'Not Installed'
                                })}
                        </Badge>
                        {scanEntry?.version && (
                          <span className="text-xs text-muted-foreground">
                            v{scanEntry.version}
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-muted-foreground">
                        {override.executablePath ||
                          scanEntry?.executablePath ||
                          (installHint
                            ? `${t('externalAgents.installHint', { defaultValue: 'Install:' })} ${installHint}`
                            : entry.detect.executables.join(', '))}
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <Switch
                        checked={isEnabled}
                        disabled={saving || !entry.capabilities.supportsAcp}
                        onCheckedChange={(checked) => updateOverride(entry.id, { enabled: checked })}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-xs"
                        onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      >
                        {t('externalAgents.configure', { defaultValue: 'Configure' })}
                        {isExpanded ? (
                          <ChevronUp className="ml-1 size-3.5" />
                        ) : (
                          <ChevronDown className="ml-1 size-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-3 space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3.5">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-foreground">
                            {t('externalAgents.fields.executablePath', {
                              defaultValue: 'Custom executable path (optional)'
                            })}
                          </span>
                          <Input
                            className="h-8 text-xs"
                            value={override.executablePath ?? ''}
                            placeholder={scanEntry?.executablePath ?? entry.detect.executables[0]}
                            onChange={(event) =>
                              updateOverride(entry.id, { executablePath: event.target.value })
                            }
                          />
                        </label>
                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-foreground">
                            {t('externalAgents.fields.permissionMode', {
                              defaultValue: 'Default permission mode'
                            })}
                          </span>
                          <select
                            className="h-8 w-full rounded-md border border-border/80 bg-background px-2.5 text-xs text-foreground"
                            value={override.permissionMode ?? 'standard'}
                            onChange={(event) =>
                              updateOverride(entry.id, {
                                permissionMode: event.target.value as AcpPermissionMode
                              })
                            }
                          >
                            {PERMISSION_MODE_OPTIONS.map((mode) => (
                              <option key={mode} value={mode}>
                                {mode}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <label className="block space-y-1 text-xs">
                        <span className="font-medium text-foreground">
                          {t('externalAgents.fields.extraArgs', {
                            defaultValue: 'Extra CLI arguments (space-separated)'
                          })}
                        </span>
                        <Input
                          className="h-8 text-xs"
                          value={(override.extraArgs ?? []).join(' ')}
                          placeholder="--model sonnet"
                          onChange={(event) =>
                            updateOverride(entry.id, {
                              extraArgs: event.target.value
                                .trim()
                                .split(/\s+/)
                                .filter(Boolean)
                            })
                          }
                        />
                      </label>

                      {entry.capabilities.supportsMcpConfig && mcpServers.length > 0 && (
                        <div className="space-y-1.5 text-xs">
                          <span className="font-medium text-foreground">
                            {t('externalAgents.fields.mcpForwarding', {
                              defaultValue: 'Forward MCP servers'
                            })}
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {mcpServers.map((server) => {
                              const selected = (override.mcpServerIds ?? []).includes(server.id)
                              return (
                                <button
                                  key={server.id}
                                  type="button"
                                  onClick={() => toggleMcpForBuiltin(entry.id, server.id)}
                                  className={`rounded-md border px-2 py-1 text-xs transition-colors ${
                                    selected
                                      ? 'border-foreground/30 bg-foreground/8 text-foreground'
                                      : 'border-border/60 text-muted-foreground hover:text-foreground'
                                  }`}
                                >
                                  {server.name}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </SettingsSectionCard>

      {/* Custom External ACP Agents */}
      <SettingsSectionCard
        title={t('externalAgents.custom.title', { defaultValue: 'Custom ACP Agents' })}
        description={t('externalAgents.custom.description', {
          defaultValue:
            'Register any custom CLI or wrapper that speaks the Agent Client Protocol over stdio.'
        })}
        icon={Plus}
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => setShowAddCustom((value) => !value)}
          >
            <Plus className="mr-1.5 size-3.5" />
            {t('externalAgents.custom.addButton', { defaultValue: 'Add Custom Agent' })}
          </Button>
        }
      >
        <div className="space-y-3 p-4">
          {showAddCustom && (
            <form
              onSubmit={handleAddCustomAgent}
              className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3.5"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">
                    {t('externalAgents.custom.idLabel', { defaultValue: 'Agent ID' })}
                  </span>
                  <Input
                    className="h-8 text-xs"
                    value={newCustomId}
                    onChange={(event) => setNewCustomId(event.target.value)}
                    placeholder="my-acp-agent"
                    required
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">
                    {t('externalAgents.custom.nameLabel', { defaultValue: 'Display Name' })}
                  </span>
                  <Input
                    className="h-8 text-xs"
                    value={newCustomName}
                    onChange={(event) => setNewCustomName(event.target.value)}
                    placeholder="My Custom Agent"
                    required
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">
                    {t('externalAgents.custom.commandLabel', { defaultValue: 'Command' })}
                  </span>
                  <Input
                    className="h-8 text-xs"
                    value={newCustomCommand}
                    onChange={(event) => setNewCustomCommand(event.target.value)}
                    placeholder="/usr/local/bin/my-agent"
                    required
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">
                    {t('externalAgents.custom.argsLabel', { defaultValue: 'Arguments' })}
                  </span>
                  <Input
                    className="h-8 text-xs"
                    value={newCustomArgs}
                    onChange={(event) => setNewCustomArgs(event.target.value)}
                    placeholder="--acp"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowAddCustom(false)}
                >
                  {t('common.cancel', { defaultValue: 'Cancel' })}
                </Button>
                <Button type="submit" size="sm" disabled={saving}>
                  {t('common.save', { defaultValue: 'Save' })}
                </Button>
              </div>
            </form>
          )}

          {config.customAgents.length === 0 ? (
            <SettingsEmptyState>
              {t('externalAgents.custom.empty', {
                defaultValue: 'No custom ACP agents configured'
              })}
            </SettingsEmptyState>
          ) : (
            <div className="divide-y divide-border/50 rounded-lg border border-border/60">
              {config.customAgents.map((agent) => (
                <div
                  key={agent.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                      <span>{agent.name}</span>
                      <Badge variant="secondary" className="text-[11px]">
                        {agent.id}
                      </Badge>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {[agent.command, ...agent.args].join(' ')}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={agent.enabled}
                      disabled={saving}
                      onCheckedChange={(checked) => handleToggleCustomAgent(agent.id, checked)}
                    />
                    <Button
                      size="icon"
                      variant="ghost"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      onClick={() => handleRemoveCustomAgent(agent.id)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </SettingsSectionCard>
    </div>
  )
}
