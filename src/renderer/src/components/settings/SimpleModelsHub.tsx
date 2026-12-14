import { useMemo, useState, type ReactNode } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  KeyRound,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Zap
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import type { AIProvider } from '@renderer/lib/api/types'
import { useProviderStore } from '@renderer/stores/provider-store'
import { useRemoteAccountStore } from '@renderer/stores/remote-account-store'
import { useUIStore } from '@renderer/stores/ui-store'
import { CatalogSyncBar } from './CatalogSyncBar'
import { OlaAccountPanel } from './OlaAccountPanel'

type HubMode = 'simple' | 'account' | 'advanced'
type WizardMethod = 'choose' | 'apikey' | 'oauth'

export function SimpleModelsHub({
  renderAdvancedPanel
}: {
  renderAdvancedPanel: (selectedProviderId: string | null) => ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('settings')
  const [hubMode, setHubMode] = useState<HubMode>('simple')
  const [focusedProviderId, setFocusedProviderId] = useState<string | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [wizardMethod, setWizardMethod] = useState<WizardMethod>('choose')
  const [selectedProviderId, setSelectedProviderId] = useState('')
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [baseUrlInput, setBaseUrlInput] = useState('')
  const [showAdvancedInput, setShowAdvancedInput] = useState(false)

  const providers = useProviderStore((s) => s.providers)
  const activeProviderId = useProviderStore((s) => s.activeProviderId)
  const activeModelId = useProviderStore((s) => s.activeModelId)
  const activeFastProviderId = useProviderStore((s) => s.activeFastProviderId)
  const activeFastModelId = useProviderStore((s) => s.activeFastModelId)
  const setActiveProvider = useProviderStore((s) => s.setActiveProvider)
  const setActiveModel = useProviderStore((s) => s.setActiveModel)
  const setActiveFastProvider = useProviderStore((s) => s.setActiveFastProvider)
  const setActiveFastModel = useProviderStore((s) => s.setActiveFastModel)
  const updateProvider = useProviderStore((s) => s.updateProvider)

  const account = useRemoteAccountStore((s) => s.account)
  const openAccountAuthPage = useUIStore((s) => s.openAccountAuthPage)

  const connectedProviders = useMemo(
    () =>
      providers.filter(
        (p) => p.enabled || Boolean(p.apiKey?.trim()) || Boolean(p.oauth?.accessToken)
      ),
    [providers]
  )

  const oauthProviders = useMemo(
    () => providers.filter((p) => Boolean(p.oauthConfig || p.authMode === 'oauth')),
    [providers]
  )

  const selectableModelOptions = useMemo(() => {
    const items: Array<{
      providerId: string
      providerName: string
      modelId: string
      label: string
    }> = []
    for (const p of connectedProviders) {
      for (const m of p.models) {
        if (!m.enabled) continue
        items.push({
          providerId: p.id,
          providerName: p.name,
          modelId: m.id,
          label: `${p.name} · ${m.name || m.id}`
        })
      }
    }
    return items
  }, [connectedProviders])

  const openWizard = (method: WizardMethod = 'choose'): void => {
    const fallbackProvider = providers.find((p) => p.builtinId === 'openai') ?? providers[0] ?? null
    setWizardMethod(method)
    setSelectedProviderId(fallbackProvider?.id ?? '')
    setApiKeyInput(fallbackProvider?.apiKey ?? '')
    setBaseUrlInput(fallbackProvider?.baseUrl ?? '')
    setShowAdvancedInput(false)
    setWizardOpen(true)
  }

  const handleSaveApiKey = (e: React.FormEvent): void => {
    e.preventDefault()
    const target = providers.find((p) => p.id === selectedProviderId)
    if (!target || !apiKeyInput.trim()) return
    const patch: Partial<Omit<AIProvider, 'id'>> = {
      apiKey: apiKeyInput.trim(),
      enabled: true
    }
    if (baseUrlInput.trim()) {
      patch.baseUrl = baseUrlInput.trim()
    }
    updateProvider(target.id, patch)
    const firstEnabledModel = target.models.find((m) => m.enabled) ?? target.models[0]
    if (!activeProviderId && firstEnabledModel) {
      setActiveProvider(target.id)
      setActiveModel(firstEnabledModel.id)
    }
    toast.success(
      t('provider.simpleSavedSource', {
        name: target.name,
        defaultValue: 'Connected {{name}} and enabled it.'
      })
    )
    setWizardOpen(false)
  }

  const activeMainValue =
    activeProviderId && activeModelId ? `${activeProviderId}::${activeModelId}` : ''
  const activeFastValue =
    activeFastProviderId && activeFastModelId ? `${activeFastProviderId}::${activeFastModelId}` : ''

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 px-3 py-2 sm:px-4">
        <div className="flex flex-wrap items-center gap-1" data-provider-modes>
          <Button
            size="sm"
            variant={hubMode === 'simple' ? 'default' : 'ghost'}
            aria-pressed={hubMode === 'simple'}
            className="h-7 px-3 text-xs"
            onClick={() => setHubMode('simple')}
          >
            <Sparkles className="mr-1.5 size-3.5" />
            {t('provider.simpleModeTab', { defaultValue: 'Quick Setup' })}
          </Button>
          <Button
            size="sm"
            variant={hubMode === 'account' ? 'default' : 'ghost'}
            aria-pressed={hubMode === 'account'}
            className="h-7 px-3 text-xs"
            onClick={() => setHubMode('account')}
          >
            <Cloud className="mr-1.5 size-3.5" />
            {t('provider.cloudAccountTab', { defaultValue: 'Ola Account' })}
          </Button>
          <Button
            size="sm"
            variant={hubMode === 'advanced' ? 'default' : 'ghost'}
            aria-pressed={hubMode === 'advanced'}
            className="h-7 px-3 text-xs"
            onClick={() => setHubMode('advanced')}
          >
            <SlidersHorizontal className="mr-1.5 size-3.5" />
            {t('provider.advancedProvidersTab', { defaultValue: 'Advanced Providers' })}
          </Button>
        </div>

        {hubMode === 'simple' && (
          <Button
            size="sm"
            className="h-8 gap-1.5 px-3 text-xs"
            onClick={() => openWizard('choose')}
          >
            <Plus className="size-3.5" />
            {t('provider.addSourceButton', { defaultValue: 'Add Model Source' })}
          </Button>
        )}
      </div>

      {hubMode === 'advanced' ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <CatalogSyncBar />
          {renderAdvancedPanel(focusedProviderId)}
        </div>
      ) : hubMode === 'account' ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <OlaAccountPanel />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <div className="mx-auto max-w-3xl space-y-5">
            {/* Active Default Models */}
            <section className="rounded-xl border border-border/50 bg-card/50 p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {t('provider.simpleActiveTitle', { defaultValue: 'Default Models' })}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t('provider.simpleActiveDesc', {
                      defaultValue:
                        'Choose the primary model for tasks and fast model for lightweight steps.'
                    })}
                  </p>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-1.5 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <Sparkles className="size-3.5 text-primary" />
                    {t('provider.simpleMainModelLabel', { defaultValue: 'Main Model' })}
                  </span>
                  <div className="relative">
                    <select
                      className="h-9 w-full appearance-none rounded-lg border border-border/80 bg-background px-3 pr-8 text-xs text-foreground transition-colors hover:border-border focus:outline-none focus:ring-2 focus:ring-ring"
                      value={activeMainValue}
                      onChange={(e) => {
                        const [pid, mid] = e.target.value.split('::')
                        if (pid && mid) {
                          setActiveProvider(pid)
                          setActiveModel(mid)
                        }
                      }}
                    >
                      <option value="">
                        {t('provider.simpleSelectModelPlaceholder', {
                          defaultValue: 'Select a model...'
                        })}
                      </option>
                      {selectableModelOptions.map((item) => (
                        <option
                          key={`main-${item.providerId}-${item.modelId}`}
                          value={`${item.providerId}::${item.modelId}`}
                        >
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  </div>
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <Zap className="size-3.5 text-amber-500" />
                    {t('provider.simpleFastModelLabel', { defaultValue: 'Fast Model' })}
                  </span>
                  <div className="relative">
                    <select
                      className="h-9 w-full appearance-none rounded-lg border border-border/80 bg-background px-3 pr-8 text-xs text-foreground transition-colors hover:border-border focus:outline-none focus:ring-2 focus:ring-ring"
                      value={activeFastValue}
                      onChange={(e) => {
                        const [pid, mid] = e.target.value.split('::')
                        if (pid && mid) {
                          setActiveFastProvider(pid)
                          setActiveFastModel(mid)
                        }
                      }}
                    >
                      <option value="">
                        {t('provider.simpleSelectModelPlaceholder', {
                          defaultValue: 'Select a model...'
                        })}
                      </option>
                      {selectableModelOptions.map((item) => (
                        <option
                          key={`fast-${item.providerId}-${item.modelId}`}
                          value={`${item.providerId}::${item.modelId}`}
                        >
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  </div>
                </label>
              </div>
            </section>

            {/* Connected Sources */}
            <section className="rounded-xl border border-border/50 bg-card/50 p-5">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {t('provider.simpleSourcesTitle', { defaultValue: 'Connected Model Sources' })}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t('provider.simpleSourcesDesc', {
                      defaultValue:
                        'Only configured providers are shown here. Use Ola Cloud, OAuth, or your own API key.'
                    })}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => openWizard('choose')}>
                  <Plus className="mr-1.5 size-3.5" />
                  {t('provider.addSourceButton', { defaultValue: 'Add Model Source' })}
                </Button>
              </div>

              <div className="space-y-2.5">
                {/* Ola Cloud Account row */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-4 py-3 transition-colors hover:border-border">
                  <div className="flex items-center gap-3">
                    <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                      <Cloud className="size-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                        <span
                          className={`size-2 rounded-full ${account ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`}
                        />
                        <span>
                          {t('provider.simpleCloudRowTitle', {
                            defaultValue: 'Ola Cloud Account (Personal / Team)'
                          })}
                        </span>
                        <Badge variant={account ? 'default' : 'secondary'} className="text-xs">
                          {account
                            ? t('provider.simpleConnected', { defaultValue: 'Connected' })
                            : t('provider.simpleNotSignedIn', { defaultValue: 'Not signed in' })}
                        </Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {account
                          ? account.email
                          : t('provider.simpleCloudRowDesc', {
                              defaultValue:
                                'Sign in once to share Personal and Team models across Desktop and CLI.'
                            })}
                      </p>
                    </div>
                  </div>
                  {account ? (
                    <Button size="sm" variant="outline" onClick={() => setHubMode('account')}>
                      {t('provider.simpleManage', { defaultValue: 'Manage' })}
                    </Button>
                  ) : (
                    <Button size="sm" onClick={openAccountAuthPage}>
                      {t('provider.simpleSignIn', { defaultValue: 'Sign In' })}
                    </Button>
                  )}
                </div>

                {/* Local configured providers */}
                {connectedProviders.length === 0 ? (
                  <div className="rounded-xl border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
                    {t('provider.simpleNoLocalSources', {
                      defaultValue:
                        'No local API key or OAuth provider configured yet. Click "Add Model Source" above.'
                    })}
                  </div>
                ) : (
                  connectedProviders.map((provider) => {
                    const enabledCount = provider.models.filter((m) => m.enabled).length
                    const isOAuth =
                      Boolean(provider.oauth?.accessToken) || provider.authMode === 'oauth'
                    return (
                      <div
                        key={provider.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 px-4 py-3 transition-colors hover:border-border"
                      >
                        <div className="flex items-center gap-3">
                          <div className="flex size-9 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600">
                            <CheckCircle2 className="size-4" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                              <span className="size-2 rounded-full bg-emerald-500" />
                              <span>{provider.name}</span>
                              <Badge variant="outline" className="text-xs">
                                {isOAuth ? 'OAuth' : 'API Key'}
                              </Badge>
                            </div>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {t('provider.simpleEnabledModelsCount', {
                                count: enabledCount,
                                defaultValue: '{{count}} models enabled'
                              })}
                            </p>
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setFocusedProviderId(provider.id)
                            setHubMode('advanced')
                          }}
                        >
                          {t('provider.simpleConfigure', { defaultValue: 'Configure' })}
                        </Button>
                      </div>
                    )
                  })
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* Add Model Source Wizard */}
      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent className="settings-dialog max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {t('provider.wizardTitle', { defaultValue: 'Add Model Source' })}
            </DialogTitle>
            <DialogDescription>
              {t('provider.wizardDesc', {
                defaultValue: 'Pick the easiest way to connect AI models to Ola.'
              })}
            </DialogDescription>
          </DialogHeader>

          {wizardMethod === 'choose' ? (
            <div className="grid gap-3 pt-2">
              <button
                type="button"
                className="flex items-center justify-between gap-3 rounded-xl border border-border/80 p-4 text-left transition-colors hover:border-primary/40 hover:bg-muted/30"
                onClick={() => {
                  setWizardOpen(false)
                  if (account) setHubMode('account')
                  else openAccountAuthPage()
                }}
              >
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <Cloud className="size-5" />
                  </div>
                  <div>
                    <div className="text-sm font-medium text-foreground">
                      {t('provider.wizardCloudTitle', {
                        defaultValue: 'Ola Cloud Account (Recommended)'
                      })}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t('provider.wizardCloudDesc', {
                        defaultValue:
                          'Sign in with Ola to use Personal or Team managed models with zero API key setup.'
                      })}
                    </p>
                  </div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>

              <button
                type="button"
                className="flex items-center justify-between gap-3 rounded-xl border border-border/80 p-4 text-left transition-colors hover:border-emerald-500/40 hover:bg-muted/30"
                onClick={() => setWizardMethod('oauth')}
              >
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-600">
                    <ShieldCheck className="size-5" />
                  </div>
                  <div>
                    <div className="text-sm font-medium text-foreground">
                      {t('provider.wizardOAuthTitle', { defaultValue: 'OAuth Login' })}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t('provider.wizardOAuthDesc', {
                        defaultValue:
                          'Sign in with your existing AI subscription account (OpenAI, Copilot, Google, etc.).'
                      })}
                    </p>
                  </div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>

              <button
                type="button"
                className="flex items-center justify-between gap-3 rounded-xl border border-border/80 p-4 text-left transition-colors hover:border-amber-500/40 hover:bg-muted/30"
                onClick={() => setWizardMethod('apikey')}
              >
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10 text-amber-600">
                    <KeyRound className="size-5" />
                  </div>
                  <div>
                    <div className="text-sm font-medium text-foreground">
                      {t('provider.wizardApiKeyTitle', { defaultValue: 'Local API Key' })}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t('provider.wizardApiKeyDesc', {
                        defaultValue:
                          'Select a provider from the dynamic catalog and paste your API key (stored locally only).'
                      })}
                    </p>
                  </div>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </div>
          ) : wizardMethod === 'oauth' ? (
            <div className="space-y-3 pt-2">
              <p className="text-xs text-muted-foreground">
                {t('provider.wizardOAuthPickDesc', {
                  defaultValue:
                    'Choose an OAuth-supported provider to sign in via Advanced Providers:'
                })}
              </p>
              <div className="space-y-2">
                {oauthProviders.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border px-3 py-2.5"
                  >
                    <span className="text-xs font-medium">{p.name}</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setFocusedProviderId(p.id)
                        setWizardOpen(false)
                        setHubMode('advanced')
                      }}
                    >
                      {t('provider.wizardGoOAuth', { defaultValue: 'Sign in with OAuth' })}
                    </Button>
                  </div>
                ))}
              </div>
              <div className="flex justify-end">
                <Button variant="ghost" size="sm" onClick={() => setWizardMethod('choose')}>
                  {t('provider.wizardBack', { defaultValue: 'Back' })}
                </Button>
              </div>
            </div>
          ) : (
            <form className="space-y-3 pt-2" onSubmit={handleSaveApiKey}>
              <label className="block space-y-1 text-xs">
                <span className="font-medium">
                  {t('provider.wizardSelectProvider', { defaultValue: 'AI Provider' })}
                </span>
                <select
                  className="h-9 w-full rounded-md border bg-background px-3 text-xs"
                  value={selectedProviderId}
                  onChange={(e) => {
                    const next = providers.find((p) => p.id === e.target.value)
                    setSelectedProviderId(e.target.value)
                    setApiKeyInput(next?.apiKey ?? '')
                    setBaseUrlInput(next?.baseUrl ?? '')
                  }}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium">
                  {t('provider.wizardApiKeyInput', { defaultValue: 'API Key' })}
                </span>
                <Input
                  type="password"
                  required
                  placeholder="sk-..."
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                />
              </label>

              <button
                type="button"
                className="text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => setShowAdvancedInput((prev) => !prev)}
              >
                {showAdvancedInput
                  ? t('provider.wizardHideAdvanced', { defaultValue: 'Hide advanced endpoint' })
                  : t('provider.wizardShowAdvanced', {
                      defaultValue: 'Custom Base URL (optional)'
                    })}
              </button>

              {showAdvancedInput && (
                <Input
                  placeholder="https://api.openai.com/v1"
                  value={baseUrlInput}
                  onChange={(e) => setBaseUrlInput(e.target.value)}
                />
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setWizardMethod('choose')}
                >
                  {t('provider.wizardBack', { defaultValue: 'Back' })}
                </Button>
                <Button type="submit" size="sm" disabled={!apiKeyInput.trim()}>
                  {t('provider.wizardSaveEnable', { defaultValue: 'Save & Enable' })}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
