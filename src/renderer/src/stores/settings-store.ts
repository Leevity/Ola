import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { ProviderType, ReasoningEffortLevel, ThinkingConfig } from '../lib/api/types'
import { isConversationMode, type ConversationMode } from '../lib/conversation-mode'
import { ipcStorage } from '../lib/ipc/ipc-storage'
import { DEFAULT_THEME_MODE, normalizeThemePreferences } from '../lib/theme-preferences'
export { DEFAULT_THEME_MODE } from '../lib/theme-preferences'
import {
  DEFAULT_MOTION_LEVEL,
  isMotionLevel,
  normalizeMotionLevel,
  type MotionLevel
} from '../lib/motion-level'
import {
  DEFAULT_APP_THEME_PRESET,
  DEFAULT_SSH_TERMINAL_THEME_PRESET,
  type AppThemePreset,
  type SshTerminalThemePreset
} from '../lib/theme-presets'
import {
  DEFAULT_ASSIST_CONSENT,
  normalizeAssistConsent,
  type AssistConsent
} from '../lib/recommendation/consent'
import {
  LEFT_SIDEBAR_DEFAULT_WIDTH,
  clampLeftSidebarWidth
} from '@renderer/components/layout/right-panel-defs'
import {
  DEFAULT_BROWSER_USER_DATA_SOURCE,
  normalizeBrowserUserDataSource,
  type BrowserUserDataSource
} from '../../../shared/browser-plugin'
import {
  detectSystemLanguage,
  normalizeLanguageCode,
  type AppLanguage
} from '@renderer/lib/i18n-language'
import {
  DEFAULT_PERMISSION_POLICY,
  sanitizePermissionPolicy,
  type PermissionPolicy
} from '../../../shared/permission-policy'
import {
  DEFAULT_CODE_PROFILE,
  DEFAULT_WORK_PROFILE,
  type TaskProfile,
  type TaskProfileConfig
} from '@renderer/lib/task-profile'

export interface ModelBinding {
  providerId: string
  modelId: string
}

export interface SessionDefaultModelBinding extends ModelBinding {
  useGlobalActiveModel: boolean
}

export type PromptRecommendationModelBinding = ModelBinding | 'disabled' | null

export type PromptRecommendationModelBindings = Record<
  'chat' | 'clarify' | 'execute',
  PromptRecommendationModelBinding
>

export type MainModelSelectionMode = 'auto' | 'manual'
export type MemoryAutomationWritePolicy = 'auto'
export type MemoryScopeMode = 'hybrid'
export type ClarifyPlanModeAutoSwitchTarget = 'off' | 'execute'
export type ProjectDefaultDirectoryMode = 'last-used' | 'custom'
export type FileDiffViewMode = 'split' | 'inline'
export type LiveOutputAnimationStyle = 'agile' | 'elegant'
export type DefaultTaskProfile = TaskProfile
export type OnboardingLanguage = AppLanguage
export type ShellExecutionEndpoint =
  | 'auto'
  | 'zsh'
  | 'bash'
  | 'sh'
  | 'powershell'
  | 'pwsh'
  | 'cmd'
  | 'custom'
export const DEFAULT_SHELL_EXECUTION_ENDPOINT: ShellExecutionEndpoint = 'auto'
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 8
export const MIN_MAX_PARALLEL_TOOL_CALLS = 1
export const MAX_MAX_PARALLEL_TOOL_CALLS = 16

export const DEFAULT_MAX_CONCURRENT_SUB_AGENTS = 2
export const MIN_MAX_CONCURRENT_SUB_AGENTS = 1
export const MAX_MAX_CONCURRENT_SUB_AGENTS = 8

export const DEFAULT_PROVIDER_RETRY_MAX_ATTEMPTS = 4
export const MIN_PROVIDER_RETRY_MAX_ATTEMPTS = 1
export const MAX_PROVIDER_RETRY_MAX_ATTEMPTS = 6

export const DEFAULT_SYSTEM_PROXY_BYPASS_RULES = 'localhost,127.0.0.1,<local>'

export interface NotificationSoundSettings {
  taskComplete: boolean
  permissionApproval: boolean
  planApproval: boolean
}

export const DEFAULT_NOTIFICATION_SOUNDS: NotificationSoundSettings = {
  taskComplete: false,
  permissionApproval: false,
  planApproval: false
}

export interface CustomShortcutSettings {
  openSettings?: string
}

export function normalizeNotificationSounds(value: unknown): NotificationSoundSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_NOTIFICATION_SOUNDS }
  }
  const raw = value as Record<string, unknown>
  return {
    taskComplete: raw.taskComplete === true,
    permissionApproval: raw.permissionApproval === true,
    planApproval: raw.planApproval === true
  }
}

export function normalizeCustomShortcuts(value: unknown): CustomShortcutSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {}
  }
  const raw = value as Record<string, unknown>
  const openSettings =
    typeof raw.openSettings === 'string' && raw.openSettings.trim()
      ? raw.openSettings.trim()
      : undefined
  return openSettings ? { openSettings } : {}
}

export function clampProviderRetryMaxAttempts(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PROVIDER_RETRY_MAX_ATTEMPTS
  return Math.min(
    MAX_PROVIDER_RETRY_MAX_ATTEMPTS,
    Math.max(MIN_PROVIDER_RETRY_MAX_ATTEMPTS, Math.floor(value))
  )
}

export interface RecentWorkingTarget {
  workingFolder: string
  sshConnectionId: string | null
  updatedAt: number
}

const MAX_RECENT_WORKING_TARGETS = 8

function normalizeWorkingFolderPath(folderPath: string): string {
  const trimmed = folderPath.trim()
  if (!trimmed) return ''
  if (trimmed === '/') return '/'
  if (/^[A-Za-z]:[\\/]?$/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}\\`
  }
  return trimmed.replace(/[\\/]+$/, '')
}

export function getRecentWorkingTargetKey(target: {
  workingFolder?: string | null
  sshConnectionId?: string | null
}): string {
  return `${target.sshConnectionId ?? 'local'}::${normalizeWorkingFolderPath(target.workingFolder ?? '').toLowerCase()}`
}

function sanitizeRecentWorkingTargets(targets: unknown): RecentWorkingTarget[] {
  if (!Array.isArray(targets)) return []

  const deduped = new Map<string, RecentWorkingTarget>()

  for (const item of targets) {
    if (!item || typeof item !== 'object') continue

    const workingFolder = normalizeWorkingFolderPath(
      'workingFolder' in item && typeof item.workingFolder === 'string' ? item.workingFolder : ''
    )
    if (!workingFolder) continue

    const sshConnectionId =
      'sshConnectionId' in item && typeof item.sshConnectionId === 'string'
        ? item.sshConnectionId
        : null
    const updatedAt =
      'updatedAt' in item && typeof item.updatedAt === 'number' ? item.updatedAt : Date.now()

    deduped.set(getRecentWorkingTargetKey({ workingFolder, sshConnectionId }), {
      workingFolder,
      sshConnectionId,
      updatedAt
    })
  }

  return Array.from(deduped.values())
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, MAX_RECENT_WORKING_TARGETS)
}

export function clampMaxParallelToolCalls(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_PARALLEL_TOOL_CALLS
  return Math.min(
    MAX_MAX_PARALLEL_TOOL_CALLS,
    Math.max(MIN_MAX_PARALLEL_TOOL_CALLS, Math.floor(value))
  )
}

export function clampMaxConcurrentSubAgents(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MAX_CONCURRENT_SUB_AGENTS
  return Math.min(
    MAX_MAX_CONCURRENT_SUB_AGENTS,
    Math.max(MIN_MAX_CONCURRENT_SUB_AGENTS, Math.floor(value))
  )
}

export function normalizeShellExecutionEndpoint(value: unknown): ShellExecutionEndpoint {
  if (
    value === 'auto' ||
    value === 'zsh' ||
    value === 'bash' ||
    value === 'sh' ||
    value === 'powershell' ||
    value === 'pwsh' ||
    value === 'cmd' ||
    value === 'custom'
  ) {
    return value
  }
  return DEFAULT_SHELL_EXECUTION_ENDPOINT
}

export function resolveShellExecutable({
  endpoint,
  customShellExecutable,
  platform
}: {
  endpoint: ShellExecutionEndpoint
  customShellExecutable?: string | null
  platform?: string | null
}): string | undefined {
  const normalizedEndpoint = normalizeShellExecutionEndpoint(endpoint)
  if (normalizedEndpoint === 'auto') return undefined
  if (normalizedEndpoint === 'custom') {
    const custom = customShellExecutable?.trim()
    return custom || undefined
  }

  const normalizedPlatform = platform?.trim().toLowerCase()
  if (normalizedPlatform === 'win32') {
    if (normalizedEndpoint === 'powershell') return 'powershell.exe'
    if (normalizedEndpoint === 'pwsh') return 'pwsh.exe'
    if (normalizedEndpoint === 'cmd') return 'cmd.exe'
    return undefined
  }

  if (normalizedEndpoint === 'zsh') return '/bin/zsh'
  if (normalizedEndpoint === 'bash') return '/bin/bash'
  if (normalizedEndpoint === 'sh') return '/bin/sh'
  return undefined
}

export function getReasoningEffortKey(
  providerId?: string | null,
  modelId?: string | null
): string | null {
  if (!providerId || !modelId) return null
  return `${providerId}:${modelId}`
}

export function resolveReasoningEffortForModel({
  reasoningEffort,
  reasoningEffortByModel,
  providerId,
  modelId,
  thinkingConfig
}: {
  reasoningEffort: ReasoningEffortLevel
  reasoningEffortByModel?: Record<string, ReasoningEffortLevel>
  providerId?: string | null
  modelId?: string | null
  thinkingConfig?: ThinkingConfig
}): ReasoningEffortLevel {
  const key = getReasoningEffortKey(providerId, modelId)
  const levels = thinkingConfig?.reasoningEffortLevels
  const savedEffort = key ? reasoningEffortByModel?.[key] : undefined

  if (savedEffort && (!levels || levels.includes(savedEffort))) {
    return savedEffort
  }

  return thinkingConfig?.defaultReasoningEffort ?? reasoningEffort
}

export interface SettingsStore {
  provider: ProviderType
  apiKey: string
  baseUrl: string
  model: string
  fastModel: string
  maxTokens: number
  temperature: number
  systemPrompt: string
  theme: 'light' | 'dark' | 'system'
  themePreset: AppThemePreset
  sshTerminalThemePreset: SshTerminalThemePreset
  language: AppLanguage
  autoApprove: boolean
  permissionPolicy: PermissionPolicy
  autoUpdateEnabled: boolean
  clarifyAutoAcceptRecommended: boolean
  clarifyPlanModeAutoSwitchTarget: ClarifyPlanModeAutoSwitchTarget
  devMode: boolean
  thinkingEnabled: boolean
  fastModeEnabled: boolean
  reasoningEffort: ReasoningEffortLevel
  reasoningEffortByModel: Record<string, ReasoningEffortLevel>
  teamToolsEnabled: boolean
  builtinBrowserEnabled: boolean
  browserUserDataReuseEnabled: boolean
  browserUserDataSource: BrowserUserDataSource
  contextCompressionEnabled: boolean
  contextCompressionThreshold: number
  contextCompressionModel: ModelBinding | null
  providerRetryMaxAttempts: number
  editorWorkspaceEnabled: boolean
  editorRemoteLanguageServiceEnabled: boolean
  advancedDrawEnabled: boolean
  videoGenerationEnabled: boolean
  maxParallelToolCalls: number
  maxConcurrentSubAgents: number
  toolResultFormat: 'toon' | 'json'
  fileDiffViewMode: FileDiffViewMode
  shellExecutionEndpoint: ShellExecutionEndpoint
  customShellExecutable: string
  shellEnvironmentVariablesText: string
  userName: string
  userAvatar: string
  onboardingAccessMode: 'account' | 'local' | null
  onboardingCompleted: boolean
  onboardingCompletedAt: number | null
  onboardingInterests: string[]
  defaultSoulTemplateId: string
  conversationGuideSeen: boolean
  defaultTaskProfile: DefaultTaskProfile
  defaultConversationMode?: ConversationMode
  workProfileConfig: TaskProfileConfig
  codeProfileConfig: TaskProfileConfig
  memoryAutomationEnabled: boolean
  memoryAutomationWritePolicy: MemoryAutomationWritePolicy
  memoryAutomationMainSessionsOnly: boolean
  memoryAutomationSummaryBudgetTokens: number
  memoryAutomationDailyRollupEnabled: boolean
  memoryUseMemories: boolean
  memoryGenerateMemories: boolean
  memoryScopeMode: MemoryScopeMode
  memoryMaxRolloutsPerStartup: number
  memoryMinRolloutIdleHours: number
  memoryMaxRawMemoriesForConsolidation: number
  memoryMaxUnusedDays: number
  memorySummaryBudgetTokens: number
  memoryDailyRollupEnabled: boolean

  // Appearance Settings
  backgroundColor: string
  fontFamily: string
  fontSize: number
  motionLevel: MotionLevel
  liveOutputAnimationStyle: LiveOutputAnimationStyle
  toolbarCollapsedByDefault: boolean
  collapseExecutionRunsByDefault: boolean
  toolExecutionDensity: 'compact' | 'balanced' | 'verbose'
  leftSidebarWidth: number

  // Web Search Settings
  webSearchEnabled: boolean
  webSearchProvider:
    | 'tavily'
    | 'searxng'
    | 'exa'
    | 'exa-mcp'
    | 'bocha'
    | 'zhipu'
    | 'google'
    | 'bing'
    | 'baidu'
  webSearchApiKey: string
  webSearchEngine: string
  webSearchMaxResults: number
  webSearchTimeout: number

  // Network Settings
  systemProxyUrl: string
  systemProxyBypassRules: string

  // Notification Sounds & Custom Shortcuts
  notificationSounds: NotificationSoundSettings
  customShortcuts: CustomShortcutSettings

  // Skills Market Settings
  skillsMarketProvider: 'skillsmp'
  skillsMarketApiKey: string

  // Prompt Recommendation Settings
  assistConsent: AssistConsent
  promptRecommendationModels: PromptRecommendationModelBindings
  newSessionDefaultModel: SessionDefaultModelBinding | null
  mainModelSelectionMode: MainModelSelectionMode
  projectDefaultDirectoryMode: ProjectDefaultDirectoryMode
  projectDefaultDirectory: string
  lastProjectDirectory: string
  recentWorkingTargets: RecentWorkingTarget[]

  updateSettings: (patch: Partial<SettingsStoreData>) => void
  pushRecentWorkingTarget: (target: {
    workingFolder: string
    sshConnectionId?: string | null
  }) => void
  clearRecentWorkingTargets: () => void
}

type SettingsStoreData = Omit<
  SettingsStore,
  'updateSettings' | 'pushRecentWorkingTarget' | 'clearRecentWorkingTargets'
>

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set) => ({
      provider: 'anthropic',
      apiKey: '',
      baseUrl: '',
      model: 'claude-sonnet-4-20250514',
      fastModel: 'claude-3-5-haiku-20241022',
      maxTokens: 32000,
      temperature: 0.7,
      systemPrompt: '',
      theme: DEFAULT_THEME_MODE,
      themePreset: DEFAULT_APP_THEME_PRESET,
      sshTerminalThemePreset: DEFAULT_SSH_TERMINAL_THEME_PRESET,
      language: detectSystemLanguage(),
      autoApprove: false,
      permissionPolicy: { ...DEFAULT_PERMISSION_POLICY },
      autoUpdateEnabled: false,
      clarifyAutoAcceptRecommended: false,
      clarifyPlanModeAutoSwitchTarget: 'off',
      devMode: false,
      thinkingEnabled: false,
      fastModeEnabled: false,
      reasoningEffort: 'medium',
      reasoningEffortByModel: {},
      teamToolsEnabled: false,
      builtinBrowserEnabled: true,
      browserUserDataReuseEnabled: true,
      browserUserDataSource: DEFAULT_BROWSER_USER_DATA_SOURCE,
      contextCompressionEnabled: true,
      contextCompressionThreshold: 0.8,
      contextCompressionModel: null,
      providerRetryMaxAttempts: DEFAULT_PROVIDER_RETRY_MAX_ATTEMPTS,
      editorWorkspaceEnabled: false,
      editorRemoteLanguageServiceEnabled: false,
      advancedDrawEnabled: false,
      videoGenerationEnabled: false,
      maxParallelToolCalls: DEFAULT_MAX_PARALLEL_TOOL_CALLS,
      maxConcurrentSubAgents: DEFAULT_MAX_CONCURRENT_SUB_AGENTS,
      toolResultFormat: 'toon',
      fileDiffViewMode: 'split',
      shellExecutionEndpoint: DEFAULT_SHELL_EXECUTION_ENDPOINT,
      customShellExecutable: '',
      shellEnvironmentVariablesText: '',
      userName: '',
      userAvatar: '',
      onboardingAccessMode: null,
      onboardingCompleted: false,
      onboardingCompletedAt: null,
      onboardingInterests: [],
      defaultSoulTemplateId: '',
      conversationGuideSeen: false,
      defaultTaskProfile: 'work',
      defaultConversationMode: undefined,
      workProfileConfig: { ...DEFAULT_WORK_PROFILE },
      codeProfileConfig: { ...DEFAULT_CODE_PROFILE },
      memoryAutomationEnabled: true,
      memoryAutomationWritePolicy: 'auto',
      memoryAutomationMainSessionsOnly: true,
      memoryAutomationSummaryBudgetTokens: 12_000,
      memoryAutomationDailyRollupEnabled: true,
      memoryUseMemories: true,
      memoryGenerateMemories: true,
      memoryScopeMode: 'hybrid',
      memoryMaxRolloutsPerStartup: 8,
      memoryMinRolloutIdleHours: 0,
      memoryMaxRawMemoriesForConsolidation: 500,
      memoryMaxUnusedDays: 180,
      memorySummaryBudgetTokens: 12_000,
      memoryDailyRollupEnabled: true,

      // Appearance Settings
      backgroundColor: '',
      fontFamily: '',
      fontSize: 16,
      motionLevel: DEFAULT_MOTION_LEVEL,
      liveOutputAnimationStyle: 'agile',
      toolbarCollapsedByDefault: false,
      collapseExecutionRunsByDefault: true,
      toolExecutionDensity: 'balanced',
      leftSidebarWidth: LEFT_SIDEBAR_DEFAULT_WIDTH,

      // Web Search Settings
      webSearchEnabled: false,
      webSearchProvider: 'tavily',
      webSearchApiKey: '',
      webSearchEngine: 'google',
      webSearchMaxResults: 5,
      webSearchTimeout: 30000,

      // Network Settings
      systemProxyUrl: '',
      systemProxyBypassRules: DEFAULT_SYSTEM_PROXY_BYPASS_RULES,

      // Notification Sounds & Custom Shortcuts
      notificationSounds: { ...DEFAULT_NOTIFICATION_SOUNDS },
      customShortcuts: {},

      // Skills Market Settings
      skillsMarketProvider: 'skillsmp',
      skillsMarketApiKey: '',

      // Prompt Recommendation Settings
      assistConsent: { ...DEFAULT_ASSIST_CONSENT },
      promptRecommendationModels: {
        chat: null,
        clarify: null,
        execute: null
      },
      newSessionDefaultModel: null,
      mainModelSelectionMode: 'auto',
      projectDefaultDirectoryMode: 'last-used',
      projectDefaultDirectory: '',
      lastProjectDirectory: '',
      recentWorkingTargets: [],

      updateSettings: (patch) =>
        set((state) => {
          const nextPatch = {
            ...patch,
            ...(patch.maxParallelToolCalls === undefined
              ? {}
              : { maxParallelToolCalls: clampMaxParallelToolCalls(patch.maxParallelToolCalls) }),
            ...(patch.maxConcurrentSubAgents === undefined
              ? {}
              : {
                  maxConcurrentSubAgents: clampMaxConcurrentSubAgents(patch.maxConcurrentSubAgents)
                }),
            ...(patch.providerRetryMaxAttempts === undefined
              ? {}
              : {
                  providerRetryMaxAttempts: clampProviderRetryMaxAttempts(
                    patch.providerRetryMaxAttempts
                  )
                })
          }

          const hasChanges = (Object.keys(nextPatch) as Array<keyof SettingsStoreData>).some(
            (key) => !Object.is(state[key], nextPatch[key])
          )
          return hasChanges ? nextPatch : state
        }),
      pushRecentWorkingTarget: (target) =>
        set((state) => ({
          recentWorkingTargets: sanitizeRecentWorkingTargets([
            {
              workingFolder: normalizeWorkingFolderPath(target.workingFolder),
              sshConnectionId: target.sshConnectionId ?? null,
              updatedAt: Date.now()
            },
            ...state.recentWorkingTargets
          ])
        })),
      clearRecentWorkingTargets: () => set({ recentWorkingTargets: [] })
    }),
    {
      name: 'ola-settings',
      version: 31,
      storage: createJSONStorage(() => ipcStorage),
      merge: (persistedState: unknown, currentState: SettingsStore): SettingsStore => {
        const persisted =
          persistedState && typeof persistedState === 'object' && !Array.isArray(persistedState)
            ? (persistedState as Record<string, unknown>)
            : {}
        return {
          ...currentState,
          ...persisted,
          assistConsent: normalizeAssistConsent(persisted.assistConsent),
          notificationSounds: normalizeNotificationSounds(persisted.notificationSounds),
          customShortcuts: normalizeCustomShortcuts(persisted.customShortcuts)
        }
      },
      migrate: (persisted: unknown) => {
        const state = persisted as Record<string, unknown>
        if (typeof state.language === 'string') {
          state.language = normalizeLanguageCode(state.language)
        } else {
          state.language = detectSystemLanguage()
        }
        state.permissionPolicy = sanitizePermissionPolicy(state.permissionPolicy)
        state.contextCompressionThreshold =
          typeof state.contextCompressionThreshold === 'number'
            ? Math.min(0.9, Math.max(0.3, state.contextCompressionThreshold))
            : 0.8
        if (
          !state.contextCompressionModel ||
          typeof state.contextCompressionModel !== 'object' ||
          Array.isArray(state.contextCompressionModel) ||
          typeof (state.contextCompressionModel as Record<string, unknown>).providerId !==
            'string' ||
          typeof (state.contextCompressionModel as Record<string, unknown>).modelId !== 'string'
        ) {
          state.contextCompressionModel = null
        }
        state.providerRetryMaxAttempts = clampProviderRetryMaxAttempts(
          typeof state.providerRetryMaxAttempts === 'number'
            ? state.providerRetryMaxAttempts
            : DEFAULT_PROVIDER_RETRY_MAX_ATTEMPTS
        )
        // Add web search settings if missing
        if (state.webSearchEnabled === undefined) {
          state.webSearchEnabled = false
          state.webSearchProvider = 'tavily'
          state.webSearchApiKey = ''
          state.webSearchEngine = 'google'
          state.webSearchMaxResults = 5
          state.webSearchTimeout = 30000
        }
        if (state.systemProxyUrl === undefined) {
          state.systemProxyUrl = ''
        }
        if (typeof state.systemProxyBypassRules !== 'string') {
          state.systemProxyBypassRules = DEFAULT_SYSTEM_PROXY_BYPASS_RULES
        }
        state.notificationSounds = normalizeNotificationSounds(state.notificationSounds)
        state.customShortcuts = normalizeCustomShortcuts(state.customShortcuts)
        // Add skills market settings if missing
        if (state.skillsMarketProvider === undefined || state.skillsMarketProvider !== 'skillsmp') {
          state.skillsMarketProvider = 'skillsmp'
          state.skillsMarketApiKey = state.skillsMarketApiKey ?? ''
        }
        if (state.promptRecommendationModels === undefined) {
          state.promptRecommendationModels = {
            chat: null,
            clarify: null,
            execute: null
          }
        } else {
          const bindings = state.promptRecommendationModels as Record<
            string,
            PromptRecommendationModelBinding
          >
          // Retired modes fold into `execute` so a saved binding keeps working.
          bindings.execute =
            bindings.execute ?? bindings.code ?? bindings.cowork ?? bindings.acp ?? null
          delete bindings.code
          delete bindings.cowork
          delete bindings.acp
        }
        state.assistConsent = normalizeAssistConsent(state.assistConsent)
        if (state.clarifyPlanModeAutoSwitchTarget === 'code') {
          state.clarifyPlanModeAutoSwitchTarget = 'execute'
        }
        if (state.newSessionDefaultModel === undefined) {
          state.newSessionDefaultModel = null
        }
        if (state.mainModelSelectionMode === undefined) {
          state.mainModelSelectionMode = 'auto'
        }
        if (state.projectDefaultDirectoryMode === undefined) {
          state.projectDefaultDirectoryMode = 'last-used'
        }
        if (state.projectDefaultDirectory === undefined) {
          state.projectDefaultDirectory = ''
        }
        if (state.lastProjectDirectory === undefined) {
          state.lastProjectDirectory = ''
        }
        state.recentWorkingTargets = sanitizeRecentWorkingTargets(state.recentWorkingTargets)
        Object.assign(state, normalizeThemePreferences(state))
        if (state.backgroundColor === undefined) {
          state.backgroundColor = ''
        }
        if (state.fontFamily === undefined) {
          state.fontFamily = ''
        }
        if (state.fontSize === undefined || typeof state.fontSize !== 'number') {
          state.fontSize = 16
        }
        // The old boolean switch folds into the three-level ladder: an explicit opt-out
        // becomes `off`, everything else starts at `full` (which is also the default).
        if (!isMotionLevel(state.motionLevel)) {
          state.motionLevel =
            state.animationsEnabled === false ? 'off' : normalizeMotionLevel(state.motionLevel)
        }
        delete state.animationsEnabled
        if (
          state.liveOutputAnimationStyle === undefined ||
          (state.liveOutputAnimationStyle !== 'agile' &&
            state.liveOutputAnimationStyle !== 'elegant')
        ) {
          state.liveOutputAnimationStyle = 'agile'
        }
        if (state.toolbarCollapsedByDefault === undefined) {
          state.toolbarCollapsedByDefault = false
        }
        if (state.collapseExecutionRunsByDefault === undefined) {
          state.collapseExecutionRunsByDefault = true
        }
        if (
          state.toolExecutionDensity !== 'compact' &&
          state.toolExecutionDensity !== 'balanced' &&
          state.toolExecutionDensity !== 'verbose'
        ) {
          state.toolExecutionDensity = 'balanced'
        }
        if (state.leftSidebarWidth === undefined || typeof state.leftSidebarWidth !== 'number') {
          state.leftSidebarWidth = LEFT_SIDEBAR_DEFAULT_WIDTH
        } else {
          state.leftSidebarWidth = clampLeftSidebarWidth(state.leftSidebarWidth)
        }
        if (state.autoUpdateEnabled === undefined) {
          state.autoUpdateEnabled = false
        }
        if (state.clarifyAutoAcceptRecommended === undefined) {
          state.clarifyAutoAcceptRecommended = false
        }
        if (state.clarifyPlanModeAutoSwitchTarget === undefined) {
          state.clarifyPlanModeAutoSwitchTarget = 'off'
        }
        if (state.editorWorkspaceEnabled === undefined) {
          state.editorWorkspaceEnabled = false
        }
        if (state.editorRemoteLanguageServiceEnabled === undefined) {
          state.editorRemoteLanguageServiceEnabled = false
        }
        if (
          state.maxParallelToolCalls === undefined ||
          typeof state.maxParallelToolCalls !== 'number'
        ) {
          state.maxParallelToolCalls = DEFAULT_MAX_PARALLEL_TOOL_CALLS
        } else {
          state.maxParallelToolCalls = clampMaxParallelToolCalls(state.maxParallelToolCalls)
        }
        if (
          state.maxConcurrentSubAgents === undefined ||
          typeof state.maxConcurrentSubAgents !== 'number'
        ) {
          state.maxConcurrentSubAgents = DEFAULT_MAX_CONCURRENT_SUB_AGENTS
        } else {
          state.maxConcurrentSubAgents = clampMaxConcurrentSubAgents(state.maxConcurrentSubAgents)
        }
        if (state.reasoningEffortByModel === undefined) {
          state.reasoningEffortByModel = {}
        }
        if (state.toolResultFormat === undefined) {
          state.toolResultFormat = 'toon'
        }
        if (state.fileDiffViewMode === undefined) {
          state.fileDiffViewMode = 'split'
        }
        if (state.browserUserDataReuseEnabled === undefined) {
          state.browserUserDataReuseEnabled = true
        }
        state.browserUserDataSource = normalizeBrowserUserDataSource(state.browserUserDataSource)
        state.shellExecutionEndpoint = normalizeShellExecutionEndpoint(state.shellExecutionEndpoint)
        if (typeof state.customShellExecutable !== 'string') {
          state.customShellExecutable = ''
        }
        if (typeof state.shellEnvironmentVariablesText !== 'string') {
          state.shellEnvironmentVariablesText = ''
        }
        if (state.onboardingCompleted === undefined) {
          state.onboardingCompleted = false
        }
        if (
          state.onboardingCompletedAt !== null &&
          typeof state.onboardingCompletedAt !== 'number'
        ) {
          state.onboardingCompletedAt = null
        }
        if (!Array.isArray(state.onboardingInterests)) {
          state.onboardingInterests = []
        } else {
          state.onboardingInterests = state.onboardingInterests.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0
          )
        }
        if (typeof state.defaultSoulTemplateId !== 'string') {
          state.defaultSoulTemplateId = ''
        }
        if (state.conversationGuideSeen === undefined) {
          state.conversationGuideSeen = false
        }
        state.defaultTaskProfile = state.defaultTaskProfile === 'code' ? 'code' : 'work'
        state.defaultConversationMode = isConversationMode(state.defaultConversationMode)
          ? state.defaultConversationMode
          : undefined
        state.workProfileConfig = {
          ...DEFAULT_WORK_PROFILE,
          ...(state.workProfileConfig && typeof state.workProfileConfig === 'object'
            ? state.workProfileConfig
            : {})
        }
        state.codeProfileConfig = {
          ...DEFAULT_CODE_PROFILE,
          ...(state.codeProfileConfig && typeof state.codeProfileConfig === 'object'
            ? state.codeProfileConfig
            : {})
        }
        if (state.memoryAutomationEnabled === undefined) {
          state.memoryAutomationEnabled = true
        }
        state.memoryAutomationWritePolicy = 'auto'
        if (state.memoryAutomationMainSessionsOnly === undefined) {
          state.memoryAutomationMainSessionsOnly = true
        }
        if (
          state.memoryAutomationSummaryBudgetTokens === undefined ||
          typeof state.memoryAutomationSummaryBudgetTokens !== 'number'
        ) {
          state.memoryAutomationSummaryBudgetTokens = 12_000
        }
        if (state.memoryAutomationDailyRollupEnabled === undefined) {
          state.memoryAutomationDailyRollupEnabled = true
        }
        if (state.memoryUseMemories === undefined) {
          state.memoryUseMemories = true
        }
        if (state.memoryGenerateMemories === undefined) {
          state.memoryGenerateMemories = state.memoryAutomationEnabled
        }
        state.memoryScopeMode = 'hybrid'
        if (
          state.memoryMaxRolloutsPerStartup === undefined ||
          typeof state.memoryMaxRolloutsPerStartup !== 'number'
        ) {
          state.memoryMaxRolloutsPerStartup = 8
        }
        if (
          state.memoryMinRolloutIdleHours === undefined ||
          typeof state.memoryMinRolloutIdleHours !== 'number'
        ) {
          state.memoryMinRolloutIdleHours = 0
        }
        if (
          state.memoryMaxRawMemoriesForConsolidation === undefined ||
          typeof state.memoryMaxRawMemoriesForConsolidation !== 'number'
        ) {
          state.memoryMaxRawMemoriesForConsolidation = 500
        }
        if (
          state.memoryMaxUnusedDays === undefined ||
          typeof state.memoryMaxUnusedDays !== 'number'
        ) {
          state.memoryMaxUnusedDays = 180
        }
        if (
          state.memorySummaryBudgetTokens === undefined ||
          typeof state.memorySummaryBudgetTokens !== 'number'
        ) {
          state.memorySummaryBudgetTokens = state.memoryAutomationSummaryBudgetTokens
        }
        if (state.memoryDailyRollupEnabled === undefined) {
          state.memoryDailyRollupEnabled = state.memoryAutomationDailyRollupEnabled
        }
        if (state.advancedDrawEnabled === undefined) state.advancedDrawEnabled = false
        if (state.videoGenerationEnabled === undefined) state.videoGenerationEnabled = false
        return state as unknown as SettingsStore
      },
      partialize: (state) => ({
        provider: state.provider,
        baseUrl: state.baseUrl,
        model: state.model,
        fastModel: state.fastModel,
        maxTokens: state.maxTokens,
        temperature: state.temperature,
        systemPrompt: state.systemPrompt,
        theme: state.theme,
        themePreset: state.themePreset,
        sshTerminalThemePreset: state.sshTerminalThemePreset,
        language: state.language,
        autoApprove: state.autoApprove,
        permissionPolicy: state.permissionPolicy,
        autoUpdateEnabled: state.autoUpdateEnabled,
        clarifyAutoAcceptRecommended: state.clarifyAutoAcceptRecommended,
        clarifyPlanModeAutoSwitchTarget: state.clarifyPlanModeAutoSwitchTarget,
        devMode: state.devMode,
        thinkingEnabled: state.thinkingEnabled,
        fastModeEnabled: state.fastModeEnabled,
        reasoningEffort: state.reasoningEffort,
        reasoningEffortByModel: state.reasoningEffortByModel,
        teamToolsEnabled: state.teamToolsEnabled,
        contextCompressionEnabled: state.contextCompressionEnabled,
        contextCompressionThreshold: state.contextCompressionThreshold,
        contextCompressionModel: state.contextCompressionModel,
        providerRetryMaxAttempts: clampProviderRetryMaxAttempts(state.providerRetryMaxAttempts),
        editorWorkspaceEnabled: state.editorWorkspaceEnabled,
        editorRemoteLanguageServiceEnabled: state.editorRemoteLanguageServiceEnabled,
        advancedDrawEnabled: state.advancedDrawEnabled,
        videoGenerationEnabled: state.videoGenerationEnabled,
        maxParallelToolCalls: clampMaxParallelToolCalls(state.maxParallelToolCalls),
        maxConcurrentSubAgents: clampMaxConcurrentSubAgents(state.maxConcurrentSubAgents),
        toolResultFormat: state.toolResultFormat,
        fileDiffViewMode: state.fileDiffViewMode,
        shellExecutionEndpoint: normalizeShellExecutionEndpoint(state.shellExecutionEndpoint),
        customShellExecutable: state.customShellExecutable,
        shellEnvironmentVariablesText: state.shellEnvironmentVariablesText,
        userName: state.userName,
        userAvatar: state.userAvatar,
        onboardingAccessMode: state.onboardingAccessMode,
        onboardingCompleted: state.onboardingCompleted,
        onboardingCompletedAt: state.onboardingCompletedAt,
        onboardingInterests: state.onboardingInterests,
        defaultSoulTemplateId: state.defaultSoulTemplateId,
        conversationGuideSeen: state.conversationGuideSeen,
        defaultTaskProfile: state.defaultTaskProfile,
        defaultConversationMode: state.defaultConversationMode,
        workProfileConfig: state.workProfileConfig,
        codeProfileConfig: state.codeProfileConfig,
        memoryAutomationEnabled: state.memoryAutomationEnabled,
        memoryAutomationWritePolicy: 'auto' as const,
        memoryAutomationMainSessionsOnly: state.memoryAutomationMainSessionsOnly,
        memoryAutomationSummaryBudgetTokens: state.memoryAutomationSummaryBudgetTokens,
        memoryAutomationDailyRollupEnabled: state.memoryAutomationDailyRollupEnabled,
        memoryUseMemories: state.memoryUseMemories,
        memoryGenerateMemories: state.memoryGenerateMemories,
        memoryScopeMode: 'hybrid' as const,
        memoryMaxRolloutsPerStartup: state.memoryMaxRolloutsPerStartup,
        memoryMinRolloutIdleHours: state.memoryMinRolloutIdleHours,
        memoryMaxRawMemoriesForConsolidation: state.memoryMaxRawMemoriesForConsolidation,
        memoryMaxUnusedDays: state.memoryMaxUnusedDays,
        memorySummaryBudgetTokens: state.memorySummaryBudgetTokens,
        memoryDailyRollupEnabled: state.memoryDailyRollupEnabled,
        // Appearance Settings
        backgroundColor: state.backgroundColor,
        fontFamily: state.fontFamily,
        fontSize: state.fontSize,
        motionLevel: state.motionLevel,
        liveOutputAnimationStyle: state.liveOutputAnimationStyle,
        toolbarCollapsedByDefault: state.toolbarCollapsedByDefault,
        collapseExecutionRunsByDefault: state.collapseExecutionRunsByDefault,
        leftSidebarWidth: clampLeftSidebarWidth(state.leftSidebarWidth),
        // Web Search Settings
        webSearchEnabled: state.webSearchEnabled,
        webSearchProvider: state.webSearchProvider,
        webSearchEngine: state.webSearchEngine,
        webSearchMaxResults: state.webSearchMaxResults,
        webSearchTimeout: state.webSearchTimeout,
        // Network Settings
        systemProxyUrl: state.systemProxyUrl,
        systemProxyBypassRules: state.systemProxyBypassRules,
        // Notification Sounds & Custom Shortcuts
        notificationSounds: normalizeNotificationSounds(state.notificationSounds),
        customShortcuts: normalizeCustomShortcuts(state.customShortcuts),
        // Skills Market Settings
        skillsMarketProvider: state.skillsMarketProvider,
        skillsMarketApiKey: state.skillsMarketApiKey,
        // Prompt Recommendation Settings
        assistConsent: normalizeAssistConsent(state.assistConsent),
        promptRecommendationModels: state.promptRecommendationModels,
        newSessionDefaultModel: state.newSessionDefaultModel,
        mainModelSelectionMode: state.mainModelSelectionMode,
        projectDefaultDirectoryMode: state.projectDefaultDirectoryMode,
        projectDefaultDirectory: state.projectDefaultDirectory,
        lastProjectDirectory: state.lastProjectDirectory,
        recentWorkingTargets: state.recentWorkingTargets,
        builtinBrowserEnabled: state.builtinBrowserEnabled,
        browserUserDataReuseEnabled: state.browserUserDataReuseEnabled,
        browserUserDataSource: normalizeBrowserUserDataSource(state.browserUserDataSource)
        // NOTE: apiKey is intentionally excluded from localStorage persistence.
        // In production, it should be stored securely in the main process.
      })
    }
  )
)
