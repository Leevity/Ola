export const SETTINGS_SECTION_IDS = [
  'common',
  'models',
  'integrations',
  'execution',
  'data',
  'personalization',
  'system'
] as const

export type SettingsSectionId = (typeof SETTINGS_SECTION_IDS)[number]
export type SettingsLayout = 'standard' | 'full'
export type SettingsIcon =
  | 'settings'
  | 'palette'
  | 'briefcase'
  | 'info'
  | 'server'
  | 'cloud'
  | 'sliders'
  | 'layers'
  | 'shield'
  | 'terminal'
  | 'mouse'
  | 'mic'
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
  | 'chart'
  | 'database'
  | 'paw'
  | 'flask'

export type SettingsPageId =
  | 'general'
  | 'preferences'
  | 'workModes'
  | 'about'
  | 'provider'
  | 'modelManagement'
  | 'model'
  | 'olaAccount'
  | 'permission'
  | 'system'
  | 'desktopAutomation'
  | 'voice'
  | 'credentials'
  | 'plugin'
  | 'externalAgents'
  | 'extension'
  | 'mcp'
  | 'skillsmarket'
  | 'channel'
  | 'websearch'
  | 'projectIntelligence'
  | 'usage'
  | 'data'
  | 'profile'
  | 'memory'
  | 'pet'
  | 'experimental'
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
  { id: 'integrations', labelKey: 'architecture.groups.integrations' },
  { id: 'execution', labelKey: 'architecture.groups.execution' },
  { id: 'data', labelKey: 'architecture.groups.data' },
  { id: 'personalization', labelKey: 'architecture.groups.personalization' },
  { id: 'system', labelKey: 'architecture.groups.system' }
]

export const SETTINGS_REGISTRY: readonly SettingsPageDefinition[] = [
  {
    id: 'general',
    section: 'common',
    titleKey: 'general.title',
    descriptionKey: 'general.subtitle',
    icon: 'settings',
    layout: 'full',
    component: 'general'
  },
  {
    id: 'preferences',
    section: 'common',
    titleKey: 'preferences.title',
    descriptionKey: 'preferences.subtitle',
    icon: 'palette',
    layout: 'full',
    component: 'preferences'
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
    parentPageId: 'preferences',
    anchorId: 'profileModes'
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
    id: 'permission',
    section: 'execution',
    titleKey: 'permission.title',
    descriptionKey: 'permission.subtitle',
    icon: 'shield',
    layout: 'full',
    component: 'permission'
  },
  {
    id: 'system',
    section: 'execution',
    titleKey: 'system.title',
    descriptionKey: 'system.subtitle',
    icon: 'terminal',
    layout: 'standard',
    component: 'system',
    hidden: true,
    parentPageId: 'general',
    anchorId: 'shell'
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
    parentPageId: 'permission',
    anchorId: 'desktopAutomation'
  },
  {
    id: 'voice',
    section: 'common',
    titleKey: 'voice.title',
    descriptionKey: 'voice.subtitle',
    icon: 'mic',
    layout: 'standard',
    component: 'voice'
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
    id: 'usage',
    section: 'data',
    titleKey: 'analytics.title',
    descriptionKey: 'analytics.subtitle',
    icon: 'chart',
    layout: 'standard',
    component: 'usage',
    legacyIds: ['analytics']
  },
  {
    id: 'data',
    section: 'data',
    titleKey: 'dataStorage.title',
    descriptionKey: 'dataStorage.subtitle',
    icon: 'database',
    layout: 'full',
    component: 'data'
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
    parentPageId: 'preferences',
    anchorId: 'profileModes'
  },
  {
    id: 'memory',
    section: 'personalization',
    titleKey: 'memory.title',
    descriptionKey: 'memory.subtitle',
    icon: 'book',
    layout: 'standard',
    component: 'memory',
    hidden: true,
    parentPageId: 'preferences',
    anchorId: 'memory'
  },
  {
    id: 'pet',
    section: 'personalization',
    titleKey: 'pet.title',
    descriptionKey: 'pet.subtitle',
    icon: 'paw',
    layout: 'full',
    component: 'pet'
  },
  {
    id: 'experimental',
    section: 'system',
    titleKey: 'experimental.title',
    descriptionKey: 'experimental.subtitle',
    icon: 'flask',
    layout: 'standard',
    component: 'experimental'
  },
  {
    id: 'about',
    section: 'system',
    titleKey: 'about.title',
    descriptionKey: 'about.subtitle',
    icon: 'info',
    layout: 'standard',
    component: 'about'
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
  personalization: 'preferences',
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
  // General › App
  {
    page: 'general',
    subTab: 'app',
    titleKey: 'general.language',
    defaultTitle: 'Language',
    keywords: ['language', 'locale', 'chinese', 'english', 'i18n', '语言', '中文', '英文']
  },
  {
    page: 'general',
    subTab: 'app',
    titleKey: 'general.projectDefaultDirectory.title',
    defaultTitle: 'Default Project Directory',
    keywords: [
      'directory',
      'folder',
      'workspace',
      'project',
      'default path',
      '项目目录',
      '默认目录',
      '文件夹'
    ]
  },
  {
    page: 'general',
    subTab: 'app',
    titleKey: 'general.toolbarCollapsedByDefault',
    defaultTitle: 'Collapse Sidebar by Default',
    keywords: ['toolbar', 'sidebar', 'collapse', 'layout', '工具栏', '侧边栏', '默认折叠']
  },
  {
    page: 'general',
    subTab: 'app',
    titleKey: 'general.collapseExecutionRunsByDefault',
    defaultTitle: 'Collapse Execution Runs by Default',
    keywords: ['execution', 'runs', 'collapse', 'cards', '执行记录', '执行过程', '折叠']
  },
  {
    page: 'general',
    subTab: 'app',
    titleKey: 'general.toolExecutionDensity',
    defaultTitle: 'Tool Execution Density',
    keywords: ['density', 'compact', 'balanced', 'verbose', 'tool', '工具密度', '紧凑', '详细']
  },
  {
    page: 'general',
    subTab: 'app',
    titleKey: 'general.sounds.title',
    defaultTitle: 'Notification Sounds',
    keywords: [
      'sound',
      'audio',
      'chime',
      'notification',
      'alert',
      'task complete',
      'permission',
      'plan',
      '提示音',
      '声音',
      '通知音',
      '完成提示'
    ]
  },

  // General › Agent & Tasks
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.contextCompression',
    defaultTitle: 'Context Compression',
    keywords: ['compression', 'context', 'compact', 'token', 'summary', '上下文压缩', '压缩']
  },
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.contextCompressionThreshold',
    defaultTitle: 'Compression Threshold',
    keywords: ['threshold', 'compression', 'percent', 'context limit', '压缩阈值', '阈值']
  },
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.contextCompressionModel',
    defaultTitle: 'Compression Model',
    keywords: ['compression model', 'summary model', '压缩模型']
  },
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.maxParallelToolCalls',
    defaultTitle: 'Max Parallel Tool Calls',
    keywords: ['parallel', 'concurrency', 'tool calls', 'limit', '并行工具', '并发']
  },
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.maxConcurrentSubAgents',
    defaultTitle: 'Max Concurrent Sub-Agents',
    keywords: ['subagent', 'concurrent', 'parallel', 'agent', '并发子代理', '子代理并发']
  },
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.providerRetryMaxAttempts',
    defaultTitle: 'Provider Retry Attempts',
    keywords: ['retry', 'attempts', 'backoff', 'failure', '重试', '重试次数']
  },
  {
    page: 'general',
    subTab: 'agent',
    titleKey: 'general.toolResultFormat',
    defaultTitle: 'Tool Result Format',
    keywords: ['toon', 'json', 'tool result', 'format', '工具结果格式']
  },

  // General › Terminal & Shell
  {
    page: 'general',
    subTab: 'shell',
    titleKey: 'system.shell.endpoint.title',
    defaultTitle: 'Shell Execution Endpoint',
    keywords: ['shell', 'terminal', 'zsh', 'bash', 'powershell', 'cmd', '终端', '命令行']
  },
  {
    page: 'general',
    subTab: 'shell',
    titleKey: 'system.shell.customPath',
    defaultTitle: 'Custom Shell Executable',
    keywords: ['custom shell', 'executable', 'path', '自定义 shell', '路径']
  },
  {
    page: 'general',
    subTab: 'shell',
    titleKey: 'system.shell.environment.title',
    defaultTitle: 'Shell Environment Variables',
    keywords: ['env', 'environment', 'variables', 'export', '环境变量']
  },

  // Preferences › Theme & Appearance
  {
    page: 'preferences',
    subTab: 'theme',
    titleKey: 'general.appearance.title',
    defaultTitle: 'Theme & Appearance',
    keywords: [
      'theme',
      'dark',
      'light',
      'preset',
      'appearance',
      '主题',
      '外观',
      '暗黑',
      '亮色',
      '预设'
    ]
  },
  {
    page: 'preferences',
    subTab: 'theme',
    titleKey: 'general.appearance.background',
    defaultTitle: 'Background Color',
    keywords: ['background', 'color', 'tint', '背景色', '背景颜色']
  },
  {
    page: 'preferences',
    subTab: 'theme',
    titleKey: 'general.appearance.font',
    defaultTitle: 'Interface Font',
    keywords: ['font', 'typeface', 'inter', 'monospace', '字体', '界面字体']
  },
  {
    page: 'preferences',
    subTab: 'theme',
    titleKey: 'general.appearance.fontSize',
    defaultTitle: 'Font Size',
    keywords: ['font size', 'text size', 'scale', '字号', '字体大小']
  },
  {
    page: 'preferences',
    subTab: 'theme',
    titleKey: 'general.motionLevel',
    defaultTitle: 'Motion Level',
    keywords: ['motion', 'animation', 'reduce motion', '动效', '动画等级']
  },
  {
    page: 'preferences',
    subTab: 'theme',
    titleKey: 'general.liveOutputAnimation.title',
    defaultTitle: 'Streaming Output Animation',
    keywords: ['streaming', 'live output', 'agile', 'elegant', 'cursor', '流式输出动画', '打字效果']
  },

  // Preferences › Shortcuts
  {
    page: 'preferences',
    subTab: 'shortcuts',
    titleKey: 'shortcuts.title',
    defaultTitle: 'Keyboard Shortcuts',
    keywords: ['shortcut', 'hotkey', 'keybinding', 'keyboard', 'record', '快捷键', '热键', '键盘']
  },

  // Preferences › Memory, Profile & Modes
  {
    page: 'preferences',
    subTab: 'memory',
    titleKey: 'memory.title',
    defaultTitle: 'Global Persona & Memory (SOUL / USER / MEMORY)',
    keywords: [
      'memory',
      'soul',
      'user.md',
      'memory.md',
      'daily',
      'remember',
      '全局记忆',
      '人格',
      '记忆文件'
    ]
  },
  {
    page: 'preferences',
    subTab: 'profileModes',
    titleKey: 'profile.title',
    defaultTitle: 'Profile',
    keywords: [
      'profile',
      'avatar',
      'display name',
      'activity',
      '个人资料',
      '头像',
      '昵称',
      '活跃度'
    ]
  },

  // AI Providers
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
      'deepseek',
      'ollama',
      'oauth',
      '服务商',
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
      'catalog',
      'default model',
      'fast model',
      'vision',
      'reasoning',
      '模型管理',
      '模型库',
      '默认模型',
      '推理'
    ]
  },
  {
    page: 'provider',
    subTab: 'model',
    titleKey: 'model.title',
    defaultTitle: 'Model Routing & Parameters',
    keywords: ['temperature', 'max tokens', 'routing', 'parameters', '模型路由', '参数']
  },
  {
    page: 'provider',
    subTab: 'olaAccount',
    titleKey: 'architecture.pages.olaAccount.title',
    defaultTitle: 'Cloud Account & Remote',
    keywords: ['cloud', 'account', 'login', 'remote', '云账号', '登录', '远程']
  },

  // Connections & Extensions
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
    keywords: ['skill', 'skills', 'workflow', '技能', '技能市场', '工作流']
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
    keywords: [
      'channel',
      'feishu',
      'dingtalk',
      'discord',
      'qq',
      'bot',
      '机器人',
      '消息渠道',
      '飞书',
      '钉钉'
    ]
  },
  {
    page: 'plugin',
    subTab: 'externalAgents',
    titleKey: 'externalAgents.title',
    defaultTitle: 'External Agents (ACP)',
    keywords: ['acp', 'external agent', 'codex', 'claude code', '外部 agent']
  },
  {
    page: 'plugin',
    subTab: 'projectIntelligence',
    titleKey: 'architecture.pages.projectIntelligence.title',
    defaultTitle: 'Code Intelligence',
    keywords: ['codegraph', 'wiki', 'index', 'intelligence', '代码智能', '代码图谱', '项目索引']
  },
  {
    page: 'general',
    subTab: 'network',
    titleKey: 'network.proxyTitle',
    defaultTitle: 'System Proxy',
    keywords: ['proxy', 'http', 'socks5', 'network', '代理', '网络代理', '系统代理']
  },
  {
    page: 'general',
    subTab: 'network',
    titleKey: 'network.bypassTitle',
    defaultTitle: 'Proxy Bypass Rules',
    keywords: ['bypass', 'no_proxy', 'localhost', 'whitelist', '直连白名单', '白名单', '代理绕过']
  },

  // Permissions & Security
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
      '规则',
      '安全'
    ]
  },
  {
    page: 'permission',
    subTab: 'credentials',
    titleKey: 'credentials.title',
    defaultTitle: 'Credentials & Secrets',
    keywords: ['credential', 'secret', 'token', 'keychain', '凭据', '凭据管理']
  },
  {
    page: 'permission',
    subTab: 'desktopAutomation',
    titleKey: 'desktopAutomation.title',
    defaultTitle: 'Desktop Automation',
    keywords: ['desktop', 'mouse', 'keyboard', 'screen', 'automation', '桌面自动化', '屏幕控制']
  },
  {
    page: 'voice',
    titleKey: 'voice.title',
    defaultTitle: 'Voice Input & Steering',
    keywords: [
      'voice',
      'microphone',
      'mic',
      'stt',
      'speech',
      'whisper',
      'steering',
      '语音',
      '麦克风',
      '语音输入',
      '语音指挥'
    ]
  },

  // Usage Analytics
  {
    page: 'usage',
    titleKey: 'analytics.title',
    defaultTitle: 'Usage Analytics & Cost',
    keywords: [
      'usage',
      'analytics',
      'token',
      'cost',
      'cache',
      'bill',
      'log',
      '使用统计',
      '费用',
      '缓存命中率',
      '日志'
    ]
  },

  // Data & Storage
  {
    page: 'data',
    titleKey: 'dataStorage.statsTitle',
    defaultTitle: 'Storage Usage & Directory',
    keywords: ['storage', 'disk', 'directory', 'userdata', 'size', '存储统计', '数据目录', '占用']
  },
  {
    page: 'data',
    titleKey: 'dataStorage.vacuumTitle',
    defaultTitle: 'Optimize Database (VACUUM)',
    keywords: ['vacuum', 'sqlite', 'optimize', 'compact', 'db', '优化数据库', '压缩数据库']
  },
  {
    page: 'data',
    titleKey: 'dataStorage.cleanupTitle',
    defaultTitle: 'Clean Up History & Attachments',
    keywords: [
      'cleanup',
      'clean',
      'purge',
      'attachments',
      'history',
      'clear',
      '清理',
      '附件',
      '清空历史'
    ]
  },
  {
    page: 'data',
    titleKey: 'general.data.title',
    defaultTitle: 'Backup, Restore & Reset',
    keywords: [
      'backup',
      'restore',
      'export',
      'import',
      'json',
      'reset',
      '备份',
      '恢复',
      '导出',
      '重置'
    ]
  },

  // Desktop Pet
  {
    page: 'pet',
    titleKey: 'pet.title',
    defaultTitle: 'Desktop Pet',
    keywords: ['pet', 'companion', 'avatar', '桌面宠物', '宠物']
  },

  // Experimental & Diagnostics
  {
    page: 'experimental',
    titleKey: 'general.teamTools',
    defaultTitle: 'Team Tools & Multi-Agent',
    keywords: ['team', 'multi-agent', 'experimental', '团队工具', '实验']
  },
  {
    page: 'experimental',
    titleKey: 'general.editorWorkspace',
    defaultTitle: 'Editor Workspace & Language Service',
    keywords: ['editor', 'workspace', 'lsp', 'remote language', '编辑器工作区']
  },
  {
    page: 'experimental',
    titleKey: 'general.advancedDraw',
    defaultTitle: 'Advanced Draw & Video Generation',
    keywords: ['draw', 'video', 'generation', '高级绘图', '视频生成']
  },
  {
    page: 'experimental',
    titleKey: 'general.devMode',
    defaultTitle: 'Developer Mode & RunTrace Diagnostics',
    keywords: [
      'dev',
      'developer',
      'debug',
      'runtrace',
      'trace',
      'diagnostics',
      '开发者模式',
      '链路追踪',
      '诊断'
    ]
  },

  // About & Updates
  {
    page: 'about',
    titleKey: 'general.autoUpdate',
    defaultTitle: 'Software Updates & Auto-Update',
    keywords: [
      'update',
      'auto update',
      'upgrade',
      'version',
      'changelog',
      '更新',
      '自动更新',
      '检查更新',
      '版本'
    ]
  },
  {
    page: 'about',
    titleKey: 'about.title',
    defaultTitle: 'About Ola',
    keywords: ['about', 'github', 'license', 'release', '关于']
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

export function matchSettingsPages(
  query: string,
  translate: (key: string, defaultValue?: string) => string
): SettingsPageDefinition[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return []
  const tokens = normalized.split(/\s+/).filter(Boolean)
  return SETTINGS_REGISTRY.filter((page) => {
    if (page.hidden) return false
    const title = translate(page.titleKey, page.id).toLocaleLowerCase()
    const desc = translate(page.descriptionKey, '').toLocaleLowerCase()
    const haystack = `${title} ${desc} ${page.id.toLocaleLowerCase()}`
    return tokens.every((token) => haystack.includes(token))
  })
}
