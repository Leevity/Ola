import type { AIModelConfig, AIProvider, ModelCategory } from '@renderer/lib/api/types'
import type { BuiltinProviderPreset } from '@renderer/stores/providers'
import { previewProviderRequestUrl } from '../../../../../shared/openai-model-protocol'
import { isSeedanceVideoModelId } from '../../../../../shared/seedance-video-endpoint'

export type ModelSettingsTab =
  | 'chat'
  | 'image'
  | 'video'
  | 'speech'
  | 'management'
  | 'routing'
  | 'account'

export type ModelVendorId =
  | 'all'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'deepseek'
  | 'qwen'
  | 'zhipu'
  | 'moonshot'
  | 'minimax'
  | 'doubao'
  | 'xai'
  | 'meta'
  | 'mistral'
  | 'other'

export interface ModelVendorMeta {
  id: ModelVendorId
  label: string
}

export const MODEL_VENDORS: readonly ModelVendorMeta[] = [
  { id: 'all', label: '全部模型' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'google', label: 'Google' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'qwen', label: '通义千问' },
  { id: 'zhipu', label: '智谱 GLM' },
  { id: 'moonshot', label: '月之暗面' },
  { id: 'minimax', label: 'MiniMax' },
  { id: 'doubao', label: '豆包 / 火山' },
  { id: 'xai', label: 'xAI' },
  { id: 'meta', label: 'Meta Llama' },
  { id: 'mistral', label: 'Mistral' },
  { id: 'other', label: '其他厂商' }
] as const

const BUILTIN_TO_VENDOR: Readonly<Record<string, Exclude<ModelVendorId, 'all'>>> = {
  openai: 'openai',
  'codex-oauth': 'openai',
  'azure-openai': 'openai',
  anthropic: 'anthropic',
  google: 'google',
  deepseek: 'deepseek',
  qwen: 'qwen',
  'qwen-coding': 'qwen',
  bigmodel: 'zhipu',
  'bigmodel-coding': 'zhipu',
  moonshot: 'moonshot',
  'moonshot-coding': 'moonshot',
  minimax: 'minimax',
  'minimax-coding': 'minimax',
  volcengine: 'doubao',
  xai: 'xai'
}

export function inferModelVendor(
  modelId: string,
  modelName = '',
  sourceBuiltinIds: readonly (string | undefined)[] = []
): Exclude<ModelVendorId, 'all'> {
  const id = modelId.trim().toLowerCase()
  const name = modelName.trim().toLowerCase()
  const combined = `${id} ${name}`

  // Explicit namespace prefix (e.g. openrouter "anthropic/claude-...", "openai/gpt-...")
  if (
    id.startsWith('openai/') ||
    /(^|[/\-_.])(gpt|chatgpt|o1|o3|o4|whisper|dall-e|sora|codex)([\-_.]|$)/.test(id)
  ) {
    return 'openai'
  }
  if (id.startsWith('anthropic/') || id.includes('claude')) {
    return 'anthropic'
  }
  if (id.startsWith('google/') || /(^|[/\-_.])(gemini|imagen|veo|gemma)([\-_.]|$)/.test(id)) {
    return 'google'
  }
  if (id.startsWith('deepseek/') || id.includes('deepseek')) {
    return 'deepseek'
  }
  if (id.startsWith('qwen/') || /(^|[/\-_.])(qwen|qwq|qvq|wanx|wan2)([\-_.]|$)/.test(id)) {
    return 'qwen'
  }
  if (
    id.startsWith('z-ai/') ||
    id.startsWith('zhipu/') ||
    /(^|[/\-_.])(glm|cogview|cogvideo|chatglm)([\-_.]|$)/.test(id)
  ) {
    return 'zhipu'
  }
  if (
    id.startsWith('moonshotai/') ||
    id.startsWith('moonshot/') ||
    /(^|[/\-_.])(kimi|moonshot)([\-_.]|$)/.test(id)
  ) {
    return 'moonshot'
  }
  if (id.startsWith('minimax/') || id.includes('minimax') || /(^|[/\-_.])abab/.test(id)) {
    return 'minimax'
  }
  if (
    id.startsWith('bytedance/') ||
    /(^|[/\-_.])(doubao|seedance|seedream|skylark)([\-_.]|$)/.test(id)
  ) {
    return 'doubao'
  }
  if (id.startsWith('x-ai/') || id.startsWith('xai/') || /(^|[/\-_.])grok([\-_.]|$)/.test(id)) {
    return 'xai'
  }
  if (
    id.startsWith('meta-llama/') ||
    id.startsWith('meta/') ||
    /(^|[/\-_.])llama([\-_.]|$)/.test(id)
  ) {
    return 'meta'
  }
  if (
    id.startsWith('mistralai/') ||
    /(^|[/\-_.])(mistral|mixtral|codestral|pixtral|ministral)([\-_.]|$)/.test(id)
  ) {
    return 'mistral'
  }

  // Name-based fallback
  if (combined.includes('claude')) return 'anthropic'
  if (combined.includes('gemini')) return 'google'
  if (combined.includes('deepseek')) return 'deepseek'
  if (combined.includes('qwen') || combined.includes('通义')) return 'qwen'
  if (combined.includes('glm') || combined.includes('智谱')) return 'zhipu'
  if (combined.includes('kimi') || combined.includes('moonshot')) return 'moonshot'
  if (combined.includes('minimax')) return 'minimax'
  if (combined.includes('doubao') || combined.includes('豆包') || combined.includes('seedance'))
    return 'doubao'
  if (combined.includes('grok')) return 'xai'
  if (combined.includes('llama')) return 'meta'
  if (combined.includes('mistral')) return 'mistral'
  if (/\bgpt\b/.test(combined)) return 'openai'

  // Source provider builtinId fallback
  for (const builtinId of sourceBuiltinIds) {
    if (!builtinId) continue
    const mapped = BUILTIN_TO_VENDOR[builtinId]
    if (mapped) return mapped
  }

  return 'other'
}

export type ProviderCatalogTab = 'recommended' | 'domestic' | 'aggregator' | 'overseas' | 'local'

export interface ProviderCatalogTabMeta {
  id: ProviderCatalogTab
  labelKey: string
  defaultLabel: string
}

export const PROVIDER_CATALOG_TABS: readonly ProviderCatalogTabMeta[] = [
  { id: 'recommended', labelKey: 'provider.catalogTabs.recommended', defaultLabel: '推荐服务' },
  { id: 'domestic', labelKey: 'provider.catalogTabs.domestic', defaultLabel: '国内服务' },
  { id: 'aggregator', labelKey: 'provider.catalogTabs.aggregator', defaultLabel: '聚合平台' },
  { id: 'overseas', labelKey: 'provider.catalogTabs.overseas', defaultLabel: '海外平台' },
  { id: 'local', labelKey: 'provider.catalogTabs.local', defaultLabel: '本地模型' }
] as const

interface PresetCatalogMeta {
  tabs: readonly ProviderCatalogTab[]
  note: string
}

const PRESET_CATALOG_META: Readonly<Record<string, PresetCatalogMeta>> = {
  openai: {
    tabs: ['recommended', 'overseas'],
    note: 'OpenAI 官方接口，支持 Responses API 与多模态模型'
  },
  anthropic: {
    tabs: ['recommended', 'overseas'],
    note: 'Claude 官方 Messages API，原生支持思考与提示词缓存'
  },
  google: {
    tabs: ['recommended', 'overseas'],
    note: 'Google Gemini 官方接口，支持超长上下文与生图'
  },
  deepseek: {
    tabs: ['recommended', 'domestic'],
    note: 'DeepSeek 官方接口，高性价比对话与深度推理'
  },
  openrouter: {
    tabs: ['recommended', 'aggregator'],
    note: '一站式聚合主流海外与开源模型，统一 OpenAI 协议'
  },
  'codex-oauth': {
    tabs: ['recommended', 'overseas'],
    note: '使用 ChatGPT / Codex 订阅账号 OAuth 登录，免手动填 Key'
  },
  'copilot-oauth': {
    tabs: ['recommended', 'overseas'],
    note: '使用 GitHub Copilot 订阅 OAuth 登录，支持多模型配额'
  },
  'moonshot-coding': {
    tabs: ['recommended', 'domestic'],
    note: 'Kimi Coding 套餐专用端点（与按量付费 Key 不通用）'
  },
  moonshot: {
    tabs: ['domestic'],
    note: '月之暗面 Kimi 按量付费官方接口'
  },
  'qwen-coding': {
    tabs: ['recommended', 'domestic'],
    note: '阿里云百炼 Qwen Coding 套餐专用端点'
  },
  qwen: {
    tabs: ['domestic'],
    note: '通义千问阿里云百炼官方接口'
  },
  'bigmodel-coding': {
    tabs: ['recommended', 'domestic'],
    note: '智谱 GLM Coding 套餐专用端点（与按量 Key 不通用）'
  },
  bigmodel: {
    tabs: ['domestic'],
    note: '智谱 BigModel 按量付费官方接口'
  },
  volcengine: {
    tabs: ['recommended', 'domestic'],
    note: '火山方舟豆包与 Seedance 视频/图像生成服务'
  },
  'minimax-coding': {
    tabs: ['domestic'],
    note: 'MiniMax Coding 套餐专用端点'
  },
  minimax: {
    tabs: ['domestic'],
    note: 'MiniMax 官方开放平台接口'
  },
  'baidu-coding': {
    tabs: ['domestic'],
    note: '百度千帆 Coding 套餐专用端点'
  },
  baidu: {
    tabs: ['domestic'],
    note: '百度智能云千帆大模型平台'
  },
  'xiaomi-coding': {
    tabs: ['domestic'],
    note: '小米 MiMo Coding 套餐专用端点'
  },
  xiaomi: {
    tabs: ['domestic'],
    note: '小米 MiMo 开放平台接口'
  },
  longcat: {
    tabs: ['domestic'],
    note: '美团 LongCat 开放平台（Anthropic 兼容协议）'
  },
  whalecloud: {
    tabs: ['domestic'],
    note: '浩鲸云大模型服务平台'
  },
  siliconflow: {
    tabs: ['recommended', 'aggregator'],
    note: '硅基流动国内聚合平台，支持 DeepSeek/Qwen 及生图模型'
  },
  'gitee-ai': {
    tabs: ['aggregator'],
    note: 'Gitee AI 模力方舟国内模型聚合平台'
  },
  'azure-openai': {
    tabs: ['overseas'],
    note: '微软 Azure OpenAI 企业托管部署'
  },
  xai: {
    tabs: ['overseas'],
    note: 'xAI Grok 官方 API 接口'
  },
  ollama: {
    tabs: ['local'],
    note: '本地 Ollama 运行开源模型，无需 API Key'
  }
}

export interface CatalogPresetEntry {
  preset: BuiltinProviderPreset
  tabs: readonly ProviderCatalogTab[]
  requestUrl: string
  note: string
}

export function buildCatalogPresetEntries(
  presets: readonly BuiltinProviderPreset[]
): CatalogPresetEntry[] {
  return presets.map((preset) => {
    const meta = PRESET_CATALOG_META[preset.builtinId]
    return {
      preset,
      tabs: meta?.tabs ?? ['overseas'],
      requestUrl: previewProviderRequestUrl(preset.defaultBaseUrl, preset.type),
      note:
        meta?.note ??
        (preset.authMode === 'oauth'
          ? '支持 OAuth 授权登录'
          : preset.requiresApiKey === false
            ? '本地或免密钥服务'
            : `${preset.type} 协议服务商`)
    }
  })
}

export function getCatalogPresetsForTab(
  entries: readonly CatalogPresetEntry[],
  tab: ProviderCatalogTab
): CatalogPresetEntry[] {
  return entries.filter((entry) => entry.tabs.includes(tab))
}

export function filterCatalogPresets(
  entries: readonly CatalogPresetEntry[],
  query: string
): CatalogPresetEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...entries]
  return entries.filter((entry) => {
    const { preset, requestUrl, note } = entry
    return (
      preset.name.toLowerCase().includes(q) ||
      preset.builtinId.toLowerCase().includes(q) ||
      preset.defaultBaseUrl.toLowerCase().includes(q) ||
      requestUrl.toLowerCase().includes(q) ||
      note.toLowerCase().includes(q)
    )
  })
}

export function getCatalogTabCounts(
  entries: readonly CatalogPresetEntry[]
): Record<ProviderCatalogTab, number> {
  const counts: Record<ProviderCatalogTab, number> = {
    recommended: 0,
    domestic: 0,
    aggregator: 0,
    overseas: 0,
    local: 0
  }
  for (const entry of entries) {
    for (const tab of entry.tabs) {
      counts[tab] += 1
    }
  }
  return counts
}

export function isPresetEnabledInProviders(
  builtinId: string,
  providers: readonly AIProvider[]
): boolean {
  return providers.some((p) => p.builtinId === builtinId && p.enabled)
}

export function getPrimaryModelLabelForProvider(
  provider: AIProvider,
  activeProviderId: string | null,
  activeModelId: string
): string | null {
  if (provider.id === activeProviderId && activeModelId) {
    const matched = provider.models.find((m) => m.id === activeModelId)
    return matched ? matched.id : activeModelId
  }
  const firstEnabled = provider.models.find(
    (m) => m.enabled && (!m.category || m.category === 'chat')
  )
  if (firstEnabled) return firstEnabled.id
  const anyEnabled = provider.models.find((m) => m.enabled)
  if (anyEnabled) return anyEnabled.id
  return provider.models[0]?.id ?? null
}

export function isProviderAuthReady(provider: AIProvider): boolean {
  const authMode = provider.authMode ?? 'apiKey'
  if (authMode === 'apiKey') {
    return provider.requiresApiKey === false || Boolean(provider.apiKey?.trim())
  }
  if (authMode === 'oauth') {
    return Boolean(provider.oauth?.accessToken)
  }
  if (authMode === 'channel') {
    return Boolean(provider.channel?.accessToken)
  }
  return true
}

export interface ModalityProviderGroup {
  provider: AIProvider
  models: AIModelConfig[]
  enabledModels: AIModelConfig[]
}

export function getModalityProviderGroups(
  providers: readonly AIProvider[],
  category: Exclude<ModelCategory, 'chat' | 'embedding'>
): ModalityProviderGroup[] {
  const groups: ModalityProviderGroup[] = []
  for (const provider of providers) {
    if (!provider.enabled) continue
    const models = provider.models.filter(
      (m) =>
        m.category === category ||
        // Seedance models pulled from OpenAI-compatible aggregators may have no stored category.
        (category === 'video' && !m.category && isSeedanceVideoModelId(m.id))
    )
    if (models.length === 0) continue
    groups.push({
      provider,
      models,
      enabledModels: models.filter((m) => m.enabled)
    })
  }
  return groups
}
