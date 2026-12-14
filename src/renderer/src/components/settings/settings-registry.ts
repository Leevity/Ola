export const SETTINGS_SECTION_IDS = [
  'common',
  'models',
  'execution',
  'integrations',
  'personalization'
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number]
export type SettingsLayout = 'standard' | 'full'
export type SettingsIcon =
  | 'settings'
  | 'briefcase'
  | 'info'
  | 'server'
  | 'cloud'
  | 'sliders'
  | 'layers'
  | 'shield'
  | 'terminal'
  | 'mouse'
  | 'key'
  | 'puzzle'
  | 'blocks'
  | 'refresh'
  | 'wand'
  | 'cable'
  | 'messages'
  | 'globe'
  | 'network'
  | 'bot'
  | 'user'
  | 'book'
  | 'flask'

export type SettingsPageId =
  | 'general'
  | 'workModes'
  | 'about'
  | 'provider'
  | 'modelManagement'
  | 'model'
  | 'olaAccount'
  | 'permission'
  | 'system'
  | 'desktopAutomation'
  | 'credentials'
  | 'plugin'
  | 'externalAgents'
  | 'extension'
  | 'mcp'
  | 'skillsmarket'
  | 'channel'
  | 'websearch'
  | 'projectIntelligence'
  | 'profile'
  | 'memory'
  | 'pet'
export type LegacySettingsPageId = 'hooks' | 'aiCoding' | 'analytics' | 'wiki'
export type SettingsNavigationTarget = SettingsPageId | LegacySettingsPageId

export interface SettingsSectionDefinition {
  id: SettingsSectionId
  labelKey: string
}

export interface SettingsPageDefinition {
  id: SettingsPageId
  section: SettingsSectionId
  titleKey: string
  descriptionKey: string
  icon: SettingsIcon
  layout: SettingsLayout
  /** Existing component key. Kept data-only so routing has no component imports. */
  component: SettingsPageId
  hidden?: boolean
  parentPageId?: SettingsPageId
  anchorId?: string
  legacyIds?: readonly string[]
}

export const SETTINGS_SECTIONS: readonly SettingsSectionDefinition[] = [
  { id: 'common', labelKey: 'architecture.groups.common' },
  { id: 'models', labelKey: 'architecture.groups.models' },
  { id: 'execution', labelKey: 'architecture.groups.execution' },
  { id: 'integrations', labelKey: 'architecture.groups.integrations' },
  { id: 'personalization', labelKey: 'architecture.groups.personalization' }
]

export const SETTINGS_REGISTRY: readonly SettingsPageDefinition[] = [
  {
    id: 'general',
    section: 'common',
    titleKey: 'general.title',
    descriptionKey: 'general.subtitle',
    icon: 'settings',
    layout: 'standard',
    component: 'general'
  },
  {
    id: 'workModes',
    section: 'common',
    titleKey: 'workModes.title',
    descriptionKey: 'workModes.subtitle',
    icon: 'briefcase',
    layout: 'full',
    component: 'workModes',
    hidden: true,
    parentPageId: 'general',
    anchorId: 'default-mode'
  },
  {
    id: 'about',
    section: 'common',
    titleKey: 'about.title',
    descriptionKey: 'about.subtitle',
    icon: 'info',
    layout: 'standard',
    component: 'about',
    hidden: true,
    parentPageId: 'general',
    anchorId: 'about'
  },
  {
    id: 'provider',
    section: 'models',
    titleKey: 'provider.title',
    descriptionKey: 'provider.subtitle',
    icon: 'server',
    layout: 'full',
    component: 'provider'
  },
  {
    id: 'modelManagement',
    section: 'models',
    titleKey: 'provider.modelManagement',
    descriptionKey: 'architecture.pages.modelManagement.description',
    icon: 'layers',
    layout: 'full',
    component: 'modelManagement',
    hidden: true,
    parentPageId: 'provider',
    anchorId: 'model-management'
  },
  {
    id: 'model',
    section: 'models',
    titleKey: 'model.title',
    descriptionKey: 'architecture.pages.model.description',
    icon: 'sliders',
    layout: 'full',
    component: 'model',
    hidden: true,
    parentPageId: 'provider',
    anchorId: 'model-selection'
  },
  {
    id: 'olaAccount',
    section: 'models',
    titleKey: 'architecture.pages.olaAccount.title',
    descriptionKey: 'architecture.pages.olaAccount.description',
    icon: 'cloud',
    layout: 'standard',
    component: 'olaAccount',
    hidden: true,
    parentPageId: 'provider',
    anchorId: 'ola-account'
  },
  {
    id: 'permission',
    section: 'execution',
    titleKey: 'permission.title',
    descriptionKey: 'permission.subtitle',
    icon: 'shield',
    layout: 'standard',
    component: 'permission'
  },
  {
    id: 'system',
    section: 'execution',
    titleKey: 'system.title',
    descriptionKey: 'system.subtitle',
    icon: 'terminal',
    layout: 'standard',
    component: 'system'
  },
  {
    id: 'desktopAutomation',
    section: 'execution',
    titleKey: 'desktopAutomation.title',
    descriptionKey: 'desktopAutomation.subtitle',
    icon: 'mouse',
    layout: 'full',
    component: 'desktopAutomation',
    hidden: true,
    parentPageId: 'system',
    anchorId: 'desktop-automation'
  },
  {
    id: 'credentials',
    section: 'execution',
    titleKey: 'credentials.title',
    descriptionKey: 'credentials.subtitle',
    icon: 'key',
    layout: 'full',
    component: 'credentials',
    hidden: true,
    parentPageId: 'permission',
    anchorId: 'credentials'
  },
  {
    id: 'plugin',
    section: 'integrations',
    titleKey: 'plugin.title',
    descriptionKey: 'plugin.subtitle',
    icon: 'puzzle',
    layout: 'full',
    component: 'plugin'
  },
  {
    id: 'externalAgents',
    section: 'integrations',
    titleKey: 'externalAgents.title',
    descriptionKey: 'externalAgents.subtitle',
    icon: 'bot',
    layout: 'full',
    component: 'externalAgents',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'externalAgents'
  },
  {
    id: 'extension',
    section: 'integrations',
    titleKey: 'extension.title',
    descriptionKey: 'extension.subtitle',
    icon: 'blocks',
    layout: 'full',
    component: 'extension',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'extensions'
  },
  {
    id: 'mcp',
    section: 'integrations',
    titleKey: 'mcp.title',
    descriptionKey: 'mcp.subtitle',
    icon: 'cable',
    layout: 'full',
    component: 'mcp',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'mcp'
  },
  {
    id: 'skillsmarket',
    section: 'integrations',
    titleKey: 'skillsmarket.title',
    descriptionKey: 'skillsmarket.subtitle',
    icon: 'wand',
    layout: 'full',
    component: 'skillsmarket',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'skills-market'
  },
  {
    id: 'channel',
    section: 'integrations',
    titleKey: 'channel.title',
    descriptionKey: 'channel.subtitle',
    icon: 'messages',
    layout: 'standard',
    component: 'channel',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'channels'
  },
  {
    id: 'websearch',
    section: 'integrations',
    titleKey: 'websearch.title',
    descriptionKey: 'websearch.subtitle',
    icon: 'globe',
    layout: 'standard',
    component: 'websearch',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'web-search'
  },
  {
    id: 'projectIntelligence',
    section: 'integrations',
    titleKey: 'architecture.pages.projectIntelligence.title',
    descriptionKey: 'architecture.pages.projectIntelligence.description',
    icon: 'network',
    layout: 'full',
    component: 'projectIntelligence',
    hidden: true,
    parentPageId: 'plugin',
    anchorId: 'project-intelligence',
    legacyIds: ['wiki']
  },
  {
    id: 'profile',
    section: 'personalization',
    titleKey: 'profile.title',
    descriptionKey: 'profile.subtitle',
    icon: 'user',
    layout: 'standard',
    component: 'profile',
    hidden: true,
    parentPageId: 'memory',
    anchorId: 'profile'
  },
  {
    id: 'memory',
    section: 'personalization',
    titleKey: 'memory.title',
    descriptionKey: 'memory.subtitle',
    icon: 'book',
    layout: 'standard',
    component: 'memory'
  },
  {
    id: 'pet',
    section: 'personalization',
    titleKey: 'pet.title',
    descriptionKey: 'pet.subtitle',
    icon: 'flask',
    layout: 'full',
    component: 'pet'
  }
]

const pageById = new Map(SETTINGS_REGISTRY.map((page) => [page.id, page]))
const legacyPageTargets: Readonly<
  Record<LegacySettingsPageId, SettingsPageId | 'usage' | 'petStudio'>
> = {
  hooks: 'general',
  aiCoding: 'general',
  analytics: 'usage',
  wiki: 'projectIntelligence'
}

const legacySectionTargets: Readonly<Record<string, SettingsPageId | 'usage' | 'petStudio'>> = {
  'ai-models': 'provider',
  'execution-security': 'permission',
  capabilities: 'plugin',
  personalization: 'memory',
  'data-usage': 'usage'
}

export const DEFAULT_SETTINGS_PAGE_ID: SettingsPageId = 'general'

export function getSettingsPage(id: string | null | undefined): SettingsPageDefinition | null {
  return id ? (pageById.get(id as SettingsPageId) ?? null) : null
}

export function getPagesForSection(section: SettingsSectionId): readonly SettingsPageDefinition[] {
  return SETTINGS_REGISTRY.filter((page) => page.section === section && !page.hidden)
}

export function resolveSettingsNavigationTarget(
  target?: SettingsNavigationTarget | string | null
): SettingsPageId | 'usage' | 'petStudio' {
  if (!target) return DEFAULT_SETTINGS_PAGE_ID
  return (
    getSettingsPage(target)?.id ??
    legacyPageTargets[target as LegacySettingsPageId] ??
    legacySectionTargets[target] ??
    DEFAULT_SETTINGS_PAGE_ID
  )
}

export interface SettingsSearchRow {
  page: SettingsPageId
  subTab?: string
  titleKey: string
  defaultTitle: string
  keywords: readonly string[]
}

export const SETTINGS_SEARCH_ROWS: readonly SettingsSearchRow[] = [
  {
    page: 'general',
    subTab: 'general',
    titleKey: 'general.language',
    defaultTitle: 'Language & Appearance',
    keywords: [
      'language',
      'theme',
      'dark',
      'light',
      'font',
      'appearance',
      '语言',
      '主题',
      '外观',
      '字体'
    ]
  },
  {
    page: 'general',
    subTab: 'general',
    titleKey: 'general.startup',
    defaultTitle: 'Startup & Window Behavior',
    keywords: ['startup', 'tray', 'launch', 'window', 'zoom', '启动', '托盘', '窗口', '缩放']
  },
  {
    page: 'general',
    subTab: 'about',
    titleKey: 'about.title',
    defaultTitle: 'About & Updates',
    keywords: ['about', 'update', 'version', 'changelog', '关于', '更新', '版本']
  },
  {
    page: 'provider',
    subTab: 'provider',
    titleKey: 'provider.title',
    defaultTitle: 'AI Providers & API Keys',
    keywords: [
      'provider',
      'api key',
      'openai',
      'anthropic',
      'claude',
      'gemini',
      'oauth',
      '模型供应商',
      '密钥'
    ]
  },
  {
    page: 'provider',
    subTab: 'modelManagement',
    titleKey: 'provider.modelManagement',
    defaultTitle: 'Model Management',
    keywords: [
      'model management',
      'default model',
      'fast model',
      'vision',
      'reasoning',
      '模型管理',
      '默认模型',
      '推理'
    ]
  },
  {
    page: 'provider',
    subTab: 'model',
    titleKey: 'model.title',
    defaultTitle: 'Model Parameters',
    keywords: ['temperature', 'max tokens', 'context', 'streaming', '参数', '上下文']
  },
  {
    page: 'permission',
    subTab: 'permission',
    titleKey: 'permission.title',
    defaultTitle: 'Tool Permissions & Rules',
    keywords: [
      'permission',
      'approve',
      'whitelist',
      'bash',
      'sandbox',
      'security',
      '权限',
      '白名单',
      '安全'
    ]
  },
  {
    page: 'permission',
    subTab: 'credentials',
    titleKey: 'credentials.title',
    defaultTitle: 'Credentials & Secrets',
    keywords: ['credential', 'secret', 'token', 'keychain', '凭据', '密钥']
  },
  {
    page: 'permission',
    subTab: 'desktopAutomation',
    titleKey: 'desktopAutomation.title',
    defaultTitle: 'Desktop Automation',
    keywords: ['desktop', 'mouse', 'keyboard', 'screen', 'automation', '桌面自动化', '屏幕控制']
  },
  {
    page: 'system',
    titleKey: 'system.title',
    defaultTitle: 'System, Proxy & Storage',
    keywords: [
      'proxy',
      'network',
      'storage',
      'data',
      'export',
      'import',
      'backup',
      '代理',
      '网络',
      '数据',
      '导入',
      '导出'
    ]
  },
  {
    page: 'plugin',
    subTab: 'plugin',
    titleKey: 'plugin.title',
    defaultTitle: 'Plugins & Extensions',
    keywords: ['plugin', 'extension', 'marketplace', '插件', '扩展']
  },
  {
    page: 'plugin',
    subTab: 'skillsmarket',
    titleKey: 'skillsmarket.title',
    defaultTitle: 'Skills Market',
    keywords: ['skill', 'skills', 'workflow', '技能', '工作流']
  },
  {
    page: 'plugin',
    subTab: 'mcp',
    titleKey: 'mcp.title',
    defaultTitle: 'MCP Servers',
    keywords: ['mcp', 'model context protocol', 'stdio', 'sse', '工具服务']
  },
  {
    page: 'plugin',
    subTab: 'websearch',
    titleKey: 'websearch.title',
    defaultTitle: 'Web Search',
    keywords: ['search', 'web search', 'tavily', 'serper', 'exa', '联网搜索']
  },
  {
    page: 'plugin',
    subTab: 'channel',
    titleKey: 'channel.title',
    defaultTitle: 'Messaging Channels',
    keywords: ['channel', 'feishu', 'dingtalk', 'discord', 'qq', 'bot', '机器人', '飞书', '钉钉']
  },
  {
    page: 'plugin',
    subTab: 'projectIntelligence',
    titleKey: 'architecture.pages.projectIntelligence.title',
    defaultTitle: 'Code Intelligence',
    keywords: ['codegraph', 'wiki', 'index', 'intelligence', '代码图谱', '项目索引']
  },
  {
    page: 'memory',
    subTab: 'memory',
    titleKey: 'memory.title',
    defaultTitle: 'Memory & Context',
    keywords: ['memory', 'remember', 'facts', '记忆', '上下文']
  },
  {
    page: 'memory',
    subTab: 'profile',
    titleKey: 'profile.title',
    defaultTitle: 'User Profile & Instructions',
    keywords: ['profile', 'persona', 'prompt', 'system prompt', '画像', '人设', '偏好']
  },
  {
    page: 'memory',
    subTab: 'workModes',
    titleKey: 'workModes.title',
    defaultTitle: 'Work Modes',
    keywords: ['mode', 'chat', 'cowork', 'code', 'clarify', '工作模式']
  },
  {
    page: 'pet',
    titleKey: 'pet.title',
    defaultTitle: 'Desktop Pet',
    keywords: ['pet', 'companion', 'avatar', '桌面宠物']
  }
]

export function matchSettingsRows(
  query: string,
  translate: (key: string, defaultValue: string) => string
): SettingsSearchRow[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return []
  const tokens = normalized.split(/\s+/).filter(Boolean)
  return SETTINGS_SEARCH_ROWS.filter((row) => {
    const title = translate(row.titleKey, row.defaultTitle).toLocaleLowerCase()
    const haystack = `${title} ${row.keywords.join(' ').toLocaleLowerCase()}`
    return tokens.every((token) => haystack.includes(token))
  })
}
