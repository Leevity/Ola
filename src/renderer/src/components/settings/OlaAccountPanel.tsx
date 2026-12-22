import {
  LOCAL_PERSONAL_WORKSPACE,
  LOCAL_PERSONAL_WORKSPACE_ID
} from '@renderer/lib/workspace-context'
import { useEffect, useMemo } from 'react'
import { toast } from 'sonner'
import { switchWorkspace } from '@renderer/lib/switch-workspace'
import { Check, Cloud, ExternalLink, Loader2, LogIn, Monitor, RefreshCw, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Badge } from '@renderer/components/ui/badge'
import { useUIStore } from '@renderer/stores/ui-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import {
  SettingsEmptyState,
  SettingsField,
  SettingsInfoNotice,
  SettingsPageHeader,
  SettingsPanelSection,
  SettingsSectionCard,
  SETTINGS_PANEL_CLASS
} from './settings-primitives'

export function OlaAccountPanel(): React.JSX.Element {
  const { t } = useTranslation('settings')
  const account = useRemoteAccountStore((state) => state.account)
  const device = useRemoteAccountStore((state) => state.device)
  const lastSyncedAt = useWorkspaceStore((state) => state.lastSyncedAt)
  const apiBaseUrl = useRemoteAccountStore((state) => state.apiBaseUrl)
  const openAccountAuthPage = useUIStore((state) => state.openAccountAuthPage)
  const setSettingsTab = useUIStore((state) => state.setSettingsTab)
  const syncWorkspaces = useRemoteAccountStore((state) => state.syncWorkspaces)
  const workspaceSyncState = useRemoteAccountStore((state) => state.workspaceSyncState)
  const usage = useRemoteAccountStore((state) => state.usage)
  const usageLoading = useRemoteAccountStore((state) => state.usageLoading)
  const usageError = useRemoteAccountStore((state) => state.usageError)
  const refreshUsage = useRemoteAccountStore((state) => state.refreshUsage)
  const logout = useRemoteAccountStore((state) => state.logout)

  useEffect(() => {
    if (account) {
      void refreshUsage()
    }
  }, [account?.id, refreshUsage])
  const activeWorkspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const olaWorkspaces = useWorkspaceStore((state) => state.olaWorkspaces)
  const workspaces = useMemo(() => [LOCAL_PERSONAL_WORKSPACE, ...olaWorkspaces], [olaWorkspaces])
  const resourcesByWorkspace = useWorkspaceStore((state) => state.resourcesByWorkspace)
  const activeWorkspace = workspaces.find((workspace) => workspace.id === activeWorkspaceId)
  const isLocalWorkspace = activeWorkspace?.kind === 'local-personal'
  const activeWorkspaceName = isLocalWorkspace
    ? t('architecture.pages.olaAccount.spaces.localName')
    : activeWorkspace?.name

  const openAccountSite = (): void => {
    window.open(apiBaseUrl, '_blank', 'noopener,noreferrer')
  }

  return (
    <div className={SETTINGS_PANEL_CLASS}>
      <SettingsPageHeader
        title={t('architecture.pages.olaAccount.title')}
        description={t('architecture.pages.olaAccount.description')}
        icon={Cloud}
      />
      <SettingsInfoNotice>
        {t('architecture.pages.olaAccount.localProviderNotice')}
      </SettingsInfoNotice>
      <SettingsSectionCard
        title={t('architecture.pages.olaAccount.connection.title')}
        description={t('architecture.pages.olaAccount.connection.description')}
        icon={Cloud}
        action={
          account ? (
            <Button variant="outline" size="sm" onClick={() => logout()}>
              {t('architecture.pages.olaAccount.connection.signOut')}
            </Button>
          ) : (
            <Button size="sm" onClick={openAccountAuthPage}>
              <LogIn className="mr-1.5 size-3.5" />
              {t('architecture.pages.olaAccount.connection.signIn')}
            </Button>
          )
        }
      >
        <SettingsField
          label={account?.displayName || t('architecture.pages.olaAccount.connection.notSignedIn')}
          description={
            account?.email || t('architecture.pages.olaAccount.connection.notSignedInDescription')
          }
        >
          <Button variant="ghost" size="sm" onClick={openAccountSite}>
            {t('architecture.pages.olaAccount.connection.manage')}
            <ExternalLink className="ml-1.5 size-3.5" />
          </Button>
        </SettingsField>
        {device && (
          <p className="px-4 pb-3 text-xs text-muted-foreground">
            {t('architecture.pages.olaAccount.deviceRegistered', { name: device.deviceName })}
          </p>
        )}
      </SettingsSectionCard>
      {account && (
        <SettingsSectionCard
          title="平台模型额度"
          description={
            usage?.period ? `统计周期 ${usage.period} · 按请求次数计费` : '按请求次数计费'
          }
          action={
            <Button
              variant="outline"
              size="sm"
              disabled={usageLoading}
              onClick={() => void refreshUsage()}
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 ${usageLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              刷新额度
            </Button>
          }
        >
          {usage ? (
            <div className="space-y-3 px-4 pb-3">
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg border border-border/60 bg-muted/20 p-2.5">
                  <div className="text-muted-foreground">本月已用</div>
                  <div className="mt-1 text-base font-semibold">{usage.used} 次</div>
                </div>
                <div className="rounded-lg border border-border/60 bg-muted/20 p-2.5">
                  <div className="text-muted-foreground">月度额度</div>
                  <div className="mt-1 text-base font-semibold">
                    {usage.unlimited ? '不限' : `${usage.limit} 次`}
                  </div>
                </div>
                <div className="rounded-lg border border-border/60 bg-muted/20 p-2.5">
                  <div className="text-muted-foreground">当前剩余</div>
                  <div className="mt-1 text-base font-semibold">
                    {usage.unlimited ? '不限' : `${usage.remaining} 次`}
                  </div>
                </div>
              </div>
              {usage.bonusRemaining > 0 && (
                <div className="flex items-center justify-between rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                  <span className="font-medium">赠送额度（月度额度用完后优先扣减）</span>
                  <Badge
                    variant="secondary"
                    className="bg-amber-500/20 text-amber-800 dark:text-amber-200"
                  >
                    +{usage.bonusRemaining} 次
                  </Badge>
                </div>
              )}
              {!usage.unlimited && (
                <div className="space-y-1">
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full transition-all ${
                        usage.limit > 0 && usage.used >= usage.limit
                          ? 'bg-destructive'
                          : usage.limit > 0 && usage.used / usage.limit >= 0.8
                            ? 'bg-amber-500'
                            : 'bg-emerald-500'
                      }`}
                      style={{
                        width: `${Math.min(100, usage.limit > 0 ? Math.round((usage.used / usage.limit) * 100) : 0)}%`
                      }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>
                      {usage.limit > 0
                        ? `已使用 ${Math.min(100, Math.round((usage.used / usage.limit) * 100))}%`
                        : '暂无月度基础额度'}
                    </span>
                    <span>总计可用 {usage.remaining + usage.bonusRemaining} 次</span>
                  </div>
                </div>
              )}
            </div>
          ) : usageLoading ? (
            <div
              role="status"
              className="flex items-center gap-2 px-4 pb-3 text-sm text-muted-foreground"
            >
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              正在加载额度信息…
            </div>
          ) : (
            <div className="px-4 pb-3 text-xs text-muted-foreground">
              {usageError || '暂未获取到额度信息，点击右上角重试。'}
            </div>
          )}
        </SettingsSectionCard>
      )}
      <SettingsPanelSection
        title={t('architecture.pages.olaAccount.spaces.title')}
        description={t('architecture.pages.olaAccount.spaces.description')}
      >
        <div className="space-y-2">
          {workspaces.map((workspace) => {
            const selected = workspace.id === activeWorkspaceId
            const resourceCount =
              resourcesByWorkspace[workspace.id]?.filter((item) => item.enabled).length ?? 0
            return (
              <button
                key={workspace.id}
                type="button"
                onClick={() => {
                  void switchWorkspace(workspace.id)
                    .then((switched) => {
                      if (!switched) toast.error(t('layout:sidebar.workspaceBusy'))
                    })
                    .catch(() =>
                      toast.error(t('architecture.pages.olaAccount.spaces.switchFailed'))
                    )
                }}
                aria-pressed={selected}
                className={`flex w-full min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? 'border-primary bg-primary/5'
                    : 'border-border/60 bg-muted/10 hover:bg-muted/30'
                }`}
              >
                <span className="min-w-0 flex-1 basis-40">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {workspace.kind === 'ola-team' ? (
                      <Users className="size-4 shrink-0" />
                    ) : workspace.kind === 'local-personal' ? (
                      <Monitor className="size-4 shrink-0" />
                    ) : (
                      <Cloud className="size-4 shrink-0" />
                    )}
                    <span className="truncate">
                      {workspace.kind === 'local-personal'
                        ? t('architecture.pages.olaAccount.spaces.localName')
                        : workspace.name}
                    </span>
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {workspace.kind === 'local-personal'
                      ? t('architecture.pages.olaAccount.spaces.local')
                      : workspace.kind === 'ola-team'
                        ? t('architecture.pages.olaAccount.spaces.team')
                        : t('architecture.pages.olaAccount.spaces.personal')}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {selected && (
                    <Badge variant="secondary">
                      <Check className="mr-1 size-3" aria-hidden="true" />
                      {t('architecture.pages.olaAccount.spaces.current')}
                    </Badge>
                  )}
                  {workspace.kind === 'local-personal'
                    ? t('architecture.pages.olaAccount.spaces.localModels')
                    : workspaceSyncState === 'syncing'
                      ? t('architecture.pages.olaAccount.resources.loading')
                      : workspaceSyncState === 'unavailable'
                        ? t('architecture.pages.olaAccount.resources.notVerified')
                        : t('architecture.pages.olaAccount.spaces.resourceCount', {
                            count: resourceCount
                          })}
                </span>
              </button>
            )
          })}
        </div>
      </SettingsPanelSection>
      {account && isLocalWorkspace && workspaceSyncState === 'unavailable' && (
        <div role="status">
          <SettingsInfoNotice>
            {t('architecture.pages.olaAccount.syncUnavailable')}
          </SettingsInfoNotice>
        </div>
      )}
      <SettingsSectionCard
        title={t('architecture.pages.olaAccount.resources.title')}
        description={t('architecture.pages.olaAccount.resources.workspace', {
          name: activeWorkspaceName
        })}
        action={
          account ? (
            <Button
              variant="outline"
              size="sm"
              disabled={workspaceSyncState === 'syncing'}
              onClick={() => void syncWorkspaces().catch(() => undefined)}
            >
              <RefreshCw
                className={`mr-1.5 size-3.5 ${workspaceSyncState === 'syncing' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {t(
                workspaceSyncState === 'syncing'
                  ? 'architecture.pages.olaAccount.resources.loading'
                  : 'architecture.pages.olaAccount.resources.refresh'
              )}
            </Button>
          ) : undefined
        }
      >
        {account && lastSyncedAt && workspaceSyncState === 'idle' && !isLocalWorkspace && (
          <p className="mb-3 text-xs text-muted-foreground">
            {t('architecture.pages.olaAccount.lastSynced', {
              time: new Date(lastSyncedAt).toLocaleString()
            })}
          </p>
        )}
        {isLocalWorkspace ? (
          <div className="space-y-3">
            <SettingsInfoNotice>
              {t('architecture.pages.olaAccount.resources.localDescription')}
            </SettingsInfoNotice>
            <Button variant="outline" size="sm" onClick={() => setSettingsTab('provider')}>
              {t('architecture.pages.olaAccount.resources.localAction')}
            </Button>
            {account && (resourcesByWorkspace[LOCAL_PERSONAL_WORKSPACE_ID]?.length ?? 0) > 0 && (
              <div className="space-y-2 pt-2">
                {resourcesByWorkspace[LOCAL_PERSONAL_WORKSPACE_ID].map((resource) => (
                  <div
                    key={resource.id}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 basis-40">
                      <span className="flex items-center gap-1.5 truncate text-sm font-medium">
                        <span className="truncate">{resource.displayName || resource.model}</span>
                        {resource.managedBy === 'platform' && (
                          <Badge variant="secondary" className="text-[10px]">
                            平台默认
                          </Badge>
                        )}
                        {(resource.requestWeight ?? 1) > 1 && (
                          <Badge variant="outline" className="text-[10px]">
                            ×{resource.requestWeight}
                          </Badge>
                        )}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {resource.providerName}
                        {resource.isDefault &&
                          ` · ${t('architecture.pages.olaAccount.defaultModel')}`}
                        {resource.supportsVision && ` · ${t('layout:topbar.vision')}`}
                        {resource.supportsFunctionCall && ` · ${t('layout:topbar.tools')}`}
                      </span>
                    </span>
                    <Badge variant={resource.enabled ? 'secondary' : 'outline'}>
                      {resource.enabled
                        ? t('architecture.pages.olaAccount.resources.available')
                        : t('architecture.pages.olaAccount.resources.unavailable')}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : account && workspaceSyncState === 'syncing' ? (
          <div role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t('architecture.pages.olaAccount.resources.loading')}
          </div>
        ) : account && workspaceSyncState === 'unavailable' ? (
          <div role="status">
            <SettingsInfoNotice>
              {t('architecture.pages.olaAccount.syncUnavailable')}
            </SettingsInfoNotice>
          </div>
        ) : resourcesByWorkspace[activeWorkspaceId]?.length ? (
          <div className="space-y-2">
            {resourcesByWorkspace[activeWorkspaceId].map((resource) => (
              <div
                key={resource.id}
                className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2"
              >
                <span className="min-w-0 flex-1 basis-40">
                  <span className="block truncate text-sm font-medium">
                    {resource.displayName || resource.model}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {resource.providerName}
                    {resource.isDefault && ` · ${t('architecture.pages.olaAccount.defaultModel')}`}
                    {resource.supportsVision && ` · ${t('layout:topbar.vision')}`}
                    {resource.supportsFunctionCall && ` · ${t('layout:topbar.tools')}`}
                  </span>
                </span>
                <Badge variant={resource.enabled ? 'secondary' : 'outline'}>
                  {resource.enabled
                    ? t('architecture.pages.olaAccount.resources.available')
                    : t('architecture.pages.olaAccount.resources.unavailable')}
                </Badge>
              </div>
            ))}
          </div>
        ) : (
          <SettingsEmptyState>
            {t('architecture.pages.olaAccount.resources.empty')}
          </SettingsEmptyState>
        )}
      </SettingsSectionCard>
    </div>
  )
}
