import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { OlaBrand } from '@renderer/components/brand/OlaBrand'
import {
  ArrowLeft,
  ArrowRight,
  BrainCircuit,
  Briefcase,
  Check,
  Code2,
  KeyRound,
  Languages,
  Loader2,
  PenLine,
  Send,
  Sparkles
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import {
  LANGUAGE_OPTIONS,
  detectSystemLanguage,
  resolveLanguageName
} from '@renderer/lib/i18n-language'
import {
  isMissingFileErrorMessage,
  joinFsPath,
  readTextFile,
  resolveGlobalMemoryHomePath
} from '@renderer/lib/agent/memory-files'
import { cn } from '@renderer/lib/utils'
import { builtinProviderPresets, useProviderStore } from '@renderer/stores/provider-store'
import { useSettingsStore, type OnboardingLanguage } from '@renderer/stores/settings-store'
import type { TaskProfile } from '@renderer/lib/task-profile'
import { DEFAULT_BUILTIN_SOUL_TEMPLATE_ID } from '../../../../shared/builtin-souls'
import { LocalModelOnboardingStep } from './LocalModelOnboardingStep'

type OnboardingStep = 'welcome' | 'provider' | 'local-model' | 'ready'

const STEPS: OnboardingStep[] = ['welcome', 'provider', 'local-model', 'ready']
const PROFILE_BLOCK_START = '<!-- OLA_ONBOARDING_PROFILE_START -->'
const PROFILE_BLOCK_END = '<!-- OLA_ONBOARDING_PROFILE_END -->'
const QUICK_PROVIDER_IDS = [
  'openai',
  'anthropic',
  'deepseek',
  'google',
  'openrouter',
  'ollama'
] as const

function getStepIndex(step: OnboardingStep): number {
  return Math.max(0, STEPS.indexOf(step))
}

function sanitizeNickname(value: string): string {
  return value.trim().replace(/\s+/g, ' ').slice(0, 80)
}

function readIpcError(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const error = (result as { error?: unknown }).error
  return typeof error === 'string' && error.trim() ? error : null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildUserProfileBlock({
  nickname,
  language
}: {
  nickname: string
  language: OnboardingLanguage
}): string {
  const preferredLanguage = resolveLanguageName(language)

  return [
    PROFILE_BLOCK_START,
    '## Ola Profile',
    '',
    `- Name: ${nickname}`,
    `- Preferred language: ${preferredLanguage}`,
    '',
    PROFILE_BLOCK_END
  ].join('\n')
}

function upsertUserProfileBlock(existingContent: string, block: string): string {
  const normalized = existingContent.replace(/\r\n/g, '\n').trim()
  const blockPattern = new RegExp(
    `${escapeRegExp(PROFILE_BLOCK_START)}[\\s\\S]*?${escapeRegExp(PROFILE_BLOCK_END)}`
  )

  if (!normalized) {
    return ['# USER.md', '', block, ''].join('\n')
  }

  if (blockPattern.test(normalized)) {
    return `${normalized.replace(blockPattern, block)}\n`
  }

  return `${normalized}\n\n${block}\n`
}

function BrandHeader({
  language,
  onLanguageChange
}: {
  language: OnboardingLanguage
  onLanguageChange: (language: OnboardingLanguage) => void
}): React.JSX.Element {
  const { t } = useTranslation('common')

  return (
    <header className="flex h-14 shrink-0 items-center justify-between px-5">
      <OlaBrand />
      <Select
        value={language}
        onValueChange={(value) => onLanguageChange(value as OnboardingLanguage)}
      >
        <SelectTrigger
          aria-label={t('onboarding.language.shortLabel')}
          className="h-8 w-[118px] border-transparent bg-transparent text-xs shadow-none hover:bg-muted"
        >
          <Languages className="size-3.5 text-muted-foreground" />
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {LANGUAGE_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </header>
  )
}

function OnboardingMark(): React.JSX.Element {
  return (
    <div className="flex size-12 items-center justify-center rounded-lg border bg-background shadow-sm">
      <BrainCircuit className="size-6 text-primary" />
    </div>
  )
}

function StepButton({
  onClick,
  disabled,
  loading,
  children
}: {
  onClick: () => void
  disabled?: boolean
  loading?: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <Button className="h-11 min-w-36 px-6" onClick={onClick} disabled={disabled || loading}>
      {loading ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
      {children}
    </Button>
  )
}

export function OnboardingPage(): React.JSX.Element {
  const { t, i18n } = useTranslation('common')
  const updateSettings = useSettingsStore((s) => s.updateSettings)
  const persistedLanguage = useSettingsStore((s) => s.language)
  const persistedName = useSettingsStore((s) => s.userName)
  const persistedTaskProfile = useSettingsStore((s) => s.defaultTaskProfile)

  const providers = useProviderStore((s) => s.providers)
  const addProviderFromPreset = useProviderStore((s) => s.addProviderFromPreset)
  const updateProvider = useProviderStore((s) => s.updateProvider)
  const setActiveProvider = useProviderStore((s) => s.setActiveProvider)
  const setActiveModel = useProviderStore((s) => s.setActiveModel)

  const [step, setStep] = useState<OnboardingStep>('welcome')
  const [language, setLanguage] = useState<OnboardingLanguage>(
    persistedLanguage ?? detectSystemLanguage()
  )
  const [taskProfile, setTaskProfile] = useState<TaskProfile>(persistedTaskProfile)
  const [selectedPresetId, setSelectedPresetId] = useState<string>('openai')
  const [apiKey, setApiKey] = useState('')
  const [nickname, setNickname] = useState(persistedName)
  const [finishing, setFinishing] = useState(false)

  const stepIndex = getStepIndex(step)
  const quickPresets = useMemo(
    () =>
      QUICK_PROVIDER_IDS.map((id) =>
        builtinProviderPresets.find((preset) => preset.builtinId === id)
      ).filter((preset): preset is (typeof builtinProviderPresets)[number] => Boolean(preset)),
    []
  )
  const selectedPreset = useMemo(
    () => quickPresets.find((preset) => preset.builtinId === selectedPresetId) ?? quickPresets[0],
    [quickPresets, selectedPresetId]
  )
  const needsApiKey = selectedPreset?.builtinId !== 'ollama'

  const handleLanguageChange = useCallback(
    (nextLanguage: OnboardingLanguage) => {
      setLanguage(nextLanguage)
      updateSettings({ language: nextLanguage })
      void i18n.changeLanguage(nextLanguage)
    },
    [i18n, updateSettings]
  )

  const applyProviderSetup = useCallback((): boolean => {
    const trimmedKey = apiKey.trim()
    if (needsApiKey && !trimmedKey) {
      return false
    }

    const existing = providers.find((item) => item.builtinId === selectedPresetId)
    const providerId = existing?.id ?? addProviderFromPreset(selectedPresetId)
    if (!providerId) return false

    updateProvider(providerId, {
      enabled: true,
      ...(needsApiKey ? { apiKey: trimmedKey } : {})
    })
    setActiveProvider(providerId)

    const currentProvider = useProviderStore
      .getState()
      .providers.find((item) => item.id === providerId)
    const defaultModel =
      currentProvider?.models.find((m) => m.enabled) ?? currentProvider?.models[0]
    if (defaultModel) {
      setActiveModel(defaultModel.id)
    }
    return true
  }, [
    addProviderFromPreset,
    apiKey,
    needsApiKey,
    providers,
    selectedPresetId,
    setActiveModel,
    setActiveProvider,
    updateProvider
  ])

  const goNext = useCallback(() => {
    if (step === 'provider') {
      if (needsApiKey && !apiKey.trim()) {
        toast.info(
          t('onboarding.provider.enterKeyOrSkip', {
            defaultValue: 'Enter an API key or click Skip for now.'
          })
        )
        return
      }
      applyProviderSetup()
    }
    const nextStep = STEPS[Math.min(stepIndex + 1, STEPS.length - 1)]
    setStep(nextStep)
  }, [apiKey, applyProviderSetup, needsApiKey, step, stepIndex, t])

  const skipProviderStep = useCallback(() => {
    setStep('ready')
  }, [])

  const goBack = useCallback(() => {
    const previousStep = STEPS[Math.max(stepIndex - 1, 0)]
    setStep(previousStep)
  }, [stepIndex])

  const writeUserProfile = useCallback(
    async (cleanNickname: string): Promise<void> => {
      if (!cleanNickname) return
      const rootPath = await resolveGlobalMemoryHomePath(ipcClient)
      if (!rootPath) return

      const userPath = joinFsPath(rootPath, 'USER.md')
      const { content, error } = await readTextFile(ipcClient, userPath)
      if (error && !isMissingFileErrorMessage(error)) {
        throw new Error(error)
      }

      const profileBlock = buildUserProfileBlock({
        nickname: cleanNickname,
        language
      })
      const nextContent = upsertUserProfileBlock(content ?? '', profileBlock)
      const writeResult = await ipcClient.invoke(IPC.FS_WRITE_FILE, {
        path: userPath,
        content: nextContent
      })
      const writeError = readIpcError(writeResult)
      if (writeError) throw new Error(writeError)
    },
    [language]
  )

  const finishOnboarding = useCallback(async (): Promise<void> => {
    setFinishing(true)
    const cleanNickname = sanitizeNickname(nickname)
    try {
      await writeUserProfile(cleanNickname)
      updateSettings({
        language,
        userName: cleanNickname,
        defaultTaskProfile: taskProfile,
        defaultSoulTemplateId: DEFAULT_BUILTIN_SOUL_TEMPLATE_ID,
        onboardingCompleted: true,
        onboardingCompletedAt: Date.now()
      })
      toast.success(t('onboarding.done.toast'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      toast.error(t('onboarding.done.failed'), { description: message })
    } finally {
      setFinishing(false)
    }
  }, [language, nickname, t, taskProfile, updateSettings, writeUserProfile])

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <BrandHeader language={language} onLanguageChange={handleLanguageChange} />

      <main className="flex min-h-0 flex-1 items-center justify-center px-5 py-8">
        <div className="w-full max-w-2xl">
          <div className="mb-8 h-1 w-full overflow-hidden rounded bg-muted">
            <div
              className="h-full bg-foreground transition-all duration-300"
              style={{ width: `${((stepIndex + 1) / STEPS.length) * 100}%` }}
            />
          </div>

          <AnimatePresence mode="wait">
            <motion.section
              key={step}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="min-h-[380px]"
            >
              {step === 'welcome' ? (
                <div className="space-y-6">
                  <OnboardingMark />
                  <div className="space-y-2">
                    <h1 className="text-3xl font-semibold">
                      {t('onboarding.welcome.title', { defaultValue: 'Welcome to Ola' })}
                    </h1>
                    <p className="text-sm leading-6 text-muted-foreground">
                      {t('onboarding.profile.subtitle')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-muted-foreground">
                      {t('onboarding.language.title')}
                    </label>
                    <Select
                      value={language}
                      onValueChange={(value) => handleLanguageChange(value as OnboardingLanguage)}
                    >
                      <SelectTrigger className="h-11 w-full px-3 text-sm">
                        <Languages className="size-4 text-muted-foreground" />
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LANGUAGE_OPTIONS.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    {(['work', 'code'] as const).map((value) => {
                      const selected = taskProfile === value
                      const Icon = value === 'work' ? Briefcase : Code2
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setTaskProfile(value)}
                          className={cn(
                            'rounded-xl border p-4 text-left transition-colors',
                            selected
                              ? 'border-foreground bg-foreground text-background'
                              : 'bg-background hover:bg-muted'
                          )}
                        >
                          <div className="flex items-center gap-2.5">
                            <Icon className="size-4" />
                            <span className="text-sm font-semibold">
                              {t(`onboarding.profile.${value}.title`)}
                            </span>
                            {selected ? <Check className="ml-auto size-4" /> : null}
                          </div>
                          <p
                            className={cn(
                              'mt-2 text-xs leading-5',
                              selected ? 'text-background/75' : 'text-muted-foreground'
                            )}
                          >
                            {t(`onboarding.profile.${value}.desc`)}
                          </p>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : null}

              {step === 'provider' ? (
                <div className="space-y-6">
                  <OnboardingMark />
                  <div className="space-y-2">
                    <h1 className="text-3xl font-semibold">
                      {t('onboarding.provider.title', { defaultValue: 'Connect your AI provider' })}
                    </h1>
                    <p className="text-sm text-muted-foreground">
                      {t('onboarding.provider.subtitle', {
                        defaultValue:
                          'Pick a provider and enter your API key so you can start chatting right away.'
                      })}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    {quickPresets.map((preset) => {
                      const selected = preset.builtinId === selectedPresetId
                      return (
                        <button
                          key={preset.builtinId}
                          type="button"
                          onClick={() => setSelectedPresetId(preset.builtinId)}
                          className={cn(
                            'flex items-center justify-between rounded-lg border px-3 py-2.5 text-left text-sm font-medium transition-colors',
                            selected
                              ? 'border-foreground bg-foreground text-background'
                              : 'bg-background hover:bg-muted'
                          )}
                        >
                          <span className="truncate">{preset.name}</span>
                          {selected ? <Check className="size-4 shrink-0" /> : null}
                        </button>
                      )
                    })}
                  </div>

                  {needsApiKey ? (
                    <div className="space-y-2">
                      <label className="text-xs font-medium text-muted-foreground">
                        {t('onboarding.provider.apiKeyLabel', {
                          defaultValue: '{{provider}} API Key',
                          provider: selectedPreset?.name ?? 'Provider'
                        })}
                      </label>
                      <div className="relative">
                        <KeyRound className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          type="password"
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && apiKey.trim()) goNext()
                          }}
                          placeholder="sk-..."
                          className="h-11 pl-10 text-sm"
                          autoFocus
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground">
                      {t('onboarding.provider.ollamaLocalHint', {
                        defaultValue:
                          'Ollama runs locally without an API key. Make sure Ollama is running on your machine.'
                      })}
                    </div>
                  )}
                </div>
              ) : null}

              {step === 'local-model' ? <LocalModelOnboardingStep /> : null}

              {step === 'ready' ? (
                <div className="space-y-6">
                  <OnboardingMark />
                  <div className="space-y-2">
                    <h1 className="text-3xl font-semibold">
                      {t('onboarding.ready.title', { defaultValue: 'Ready to start' })}
                    </h1>
                    <p className="text-sm text-muted-foreground">
                      {t('onboarding.ready.subtitle', {
                        defaultValue:
                          'Optionally set how Ola should address you, then jump right in.'
                      })}
                    </p>
                  </div>

                  <div className="relative">
                    <Input
                      value={nickname}
                      onChange={(event) => setNickname(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void finishOnboarding()
                      }}
                      autoFocus
                      className="h-12 rounded-lg pl-10 text-base"
                      placeholder={t('onboarding.nickname.placeholder')}
                    />
                    <PenLine className="absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  </div>

                  <div className="flex items-center gap-2 rounded-lg border bg-muted/25 px-3.5 py-2.5 text-xs text-muted-foreground">
                    <Sparkles className="size-4 shrink-0 text-primary" />
                    <span>
                      {t('onboarding.ready.tip', {
                        defaultValue:
                          'You can add more models, MCP tools, or custom persona settings anytime in Settings.'
                      })}
                    </span>
                  </div>
                </div>
              ) : null}
            </motion.section>
          </AnimatePresence>

          <div className="mt-6 flex items-center justify-between">
            <Button
              variant="ghost"
              onClick={goBack}
              disabled={stepIndex === 0 || finishing}
              className={cn('text-muted-foreground', stepIndex === 0 && 'invisible')}
            >
              <ArrowLeft className="size-4" />
              {t('onboarding.back')}
            </Button>

            <div className="flex items-center gap-2">
              {step === 'provider' ? (
                <Button variant="ghost" onClick={skipProviderStep} disabled={finishing}>
                  {t('onboarding.provider.skip', { defaultValue: 'Skip for now' })}
                </Button>
              ) : null}
              {step === 'local-model' ? (
                <Button variant="ghost" onClick={goNext} disabled={finishing}>
                  {t('onboarding.localModel.configureLater', { defaultValue: 'Configure later' })}
                </Button>
              ) : null}

              {step === 'ready' ? (
                <StepButton onClick={() => void finishOnboarding()} loading={finishing}>
                  {t('onboarding.done.action')}
                </StepButton>
              ) : (
                <StepButton onClick={goNext}>
                  {step === 'welcome' ? t('onboarding.start') : t('onboarding.next')}
                  <ArrowRight className="size-4" />
                </StepButton>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  )
}
