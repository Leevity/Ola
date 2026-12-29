/**
 * Pure-data catalog of主流 AI provider presets shared between Main and Renderer
 * for System Butler guided provider setup.
 *
 * Boundary rule: Zero imports from `electron`, `react`, `zustand`, `src/main/**`,
 * `src/renderer/**`, or `src/preload/**`.
 */

export type ButlerProviderProtocol = 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini'

export interface ButlerProviderPreset {
  id: string
  displayName: string
  aliases: string[]
  protocol: ButlerProviderProtocol
  baseUrl: string
  defaultModelId: string
  recommendedModels: string[]
  requiresApiKey: boolean
  apiKeyPlaceholder?: string
  docsHint?: string
}

export interface ButlerProviderPresetSummary {
  id: string
  displayName: string
  protocol: ButlerProviderProtocol
  baseUrl: string
  defaultModelId: string
  requiresApiKey: boolean
}

export const BUTLER_PROVIDER_PRESETS: readonly ButlerProviderPreset[] = [
  {
    id: 'deepseek',
    displayName: 'DeepSeek',
    aliases: ['deepseek', '深度求索', 'ds'],
    protocol: 'openai-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModelId: 'deepseek-chat',
    recommendedModels: ['deepseek-chat', 'deepseek-reasoner'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...',
    docsHint: 'platform.deepseek.com'
  },
  {
    id: 'openai',
    displayName: 'OpenAI',
    aliases: ['openai', 'chatgpt', 'gpt', 'gpt-4', 'gpt-4o', 'o1', 'o3'],
    protocol: 'openai-chat',
    baseUrl: 'https://api.openai.com/v1',
    defaultModelId: 'gpt-4o',
    recommendedModels: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...',
    docsHint: 'platform.openai.com'
  },
  {
    id: 'anthropic',
    displayName: 'Anthropic Claude',
    aliases: ['anthropic', 'claude', 'sonnet', 'opus'],
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModelId: 'claude-3-7-sonnet-20250219',
    recommendedModels: [
      'claude-3-7-sonnet-20250219',
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-20241022'
    ],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-ant-...',
    docsHint: 'console.anthropic.com'
  },
  {
    id: 'qwen',
    displayName: '通义千问 (Qwen / DashScope)',
    aliases: ['qwen', '通义千问', '千问', 'dashscope', '阿里', '阿里云', 'bailian', '百炼'],
    protocol: 'openai-chat',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModelId: 'qwen-plus',
    recommendedModels: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-coder-plus'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...',
    docsHint: 'dashscope.console.aliyun.com'
  },
  {
    id: 'moonshot',
    displayName: 'Moonshot (Kimi)',
    aliases: ['moonshot', 'kimi', '月之暗面'],
    protocol: 'openai-chat',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModelId: 'moonshot-v1-8k',
    recommendedModels: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...',
    docsHint: 'platform.moonshot.cn'
  },
  {
    id: 'siliconflow',
    displayName: 'SiliconFlow (硅基流动)',
    aliases: ['siliconflow', '硅基流动', '硅基'],
    protocol: 'openai-chat',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModelId: 'deepseek-ai/DeepSeek-V3',
    recommendedModels: [
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Qwen/Qwen2.5-72B-Instruct'
    ],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...',
    docsHint: 'cloud.siliconflow.cn'
  },
  {
    id: 'bigmodel',
    displayName: '智谱 AI (GLM)',
    aliases: ['bigmodel', 'zhipu', '智谱', 'glm', 'chatglm'],
    protocol: 'openai-chat',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModelId: 'glm-4-plus',
    recommendedModels: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'API Key',
    docsHint: 'open.bigmodel.cn'
  },
  {
    id: 'volcengine',
    displayName: '火山引擎 (豆包 / Ark)',
    aliases: ['volcengine', 'ark', '火山', '火山引擎', '豆包', 'doubao'],
    protocol: 'openai-chat',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModelId: 'doubao-1-5-pro-32k-250115',
    recommendedModels: ['doubao-1-5-pro-32k-250115', 'deepseek-v3-250324'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'API Key',
    docsHint: 'console.volcengine.com/ark'
  },
  {
    id: 'google',
    displayName: 'Google Gemini',
    aliases: ['google', 'gemini', 'ai studio'],
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModelId: 'gemini-2.5-flash',
    recommendedModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'AIza...',
    docsHint: 'aistudio.google.com'
  },
  {
    id: 'openrouter',
    displayName: 'OpenRouter',
    aliases: ['openrouter', 'or'],
    protocol: 'openai-chat',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModelId: 'openai/gpt-4o-mini',
    recommendedModels: [
      'openai/gpt-4o-mini',
      'anthropic/claude-3.5-sonnet',
      'deepseek/deepseek-chat'
    ],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-or-...',
    docsHint: 'openrouter.ai'
  },
  {
    id: 'minimax',
    displayName: 'MiniMax (海螺)',
    aliases: ['minimax', '海螺', 'abab'],
    protocol: 'openai-chat',
    baseUrl: 'https://api.minimax.chat/v1',
    defaultModelId: 'MiniMax-Text-01',
    recommendedModels: ['MiniMax-Text-01', 'abab6.5s-chat'],
    requiresApiKey: true,
    apiKeyPlaceholder: 'API Key',
    docsHint: 'platform.minimaxi.com'
  },
  {
    id: 'ollama',
    displayName: 'Ollama (本地)',
    aliases: ['ollama', '本地 ollama', 'local ollama'],
    protocol: 'openai-chat',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModelId: 'qwen2.5:7b',
    recommendedModels: ['qwen2.5:7b', 'qwen2.5:3b', 'llama3.1:8b', 'deepseek-r1:7b'],
    requiresApiKey: false,
    docsHint: 'ollama.com'
  },
  {
    id: 'custom',
    displayName: '自定义 OpenAI 兼容服务商',
    aliases: ['custom', '自定义', '兼容', 'openai compatible', 'oneapi', 'newapi'],
    protocol: 'openai-chat',
    baseUrl: '',
    defaultModelId: '',
    recommendedModels: [],
    requiresApiKey: true,
    apiKeyPlaceholder: 'sk-...'
  }
]

/**
 * Matches a user-supplied provider name/alias to the best preset.
 * Falls back to the `custom` preset when no known provider matches.
 */
export function matchProviderPreset(query: string): ButlerProviderPreset {
  const normalized = query.trim().toLowerCase()
  const custom = BUTLER_PROVIDER_PRESETS.find((p) => p.id === 'custom')!
  if (!normalized) return custom

  // Exact ID match first
  const exactId = BUTLER_PROVIDER_PRESETS.find((p) => p.id === normalized)
  if (exactId) return exactId

  // Alias exact or substring match (prefer longer alias matches to avoid short false hits)
  let bestPreset: ButlerProviderPreset | null = null
  let bestScore = 0

  for (const preset of BUTLER_PROVIDER_PRESETS) {
    if (preset.id === 'custom') continue
    for (const alias of preset.aliases) {
      const a = alias.toLowerCase()
      if (normalized === a) {
        return preset
      }
      if (a.length >= 2 && (normalized.includes(a) || a.includes(normalized))) {
        const score = a.length
        if (score > bestScore) {
          bestScore = score
          bestPreset = preset
        }
      }
    }
    const nameLower = preset.displayName.toLowerCase()
    if (normalized.includes(preset.id) || nameLower.includes(normalized)) {
      const score = preset.id.length + 1
      if (score > bestScore) {
        bestScore = score
        bestPreset = preset
      }
    }
  }

  return bestPreset ?? custom
}

export function listProviderPresetSummaries(): ButlerProviderPresetSummary[] {
  return BUTLER_PROVIDER_PRESETS.map((p) => ({
    id: p.id,
    displayName: p.displayName,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    defaultModelId: p.defaultModelId,
    requiresApiKey: p.requiresApiKey
  }))
}
