/**
 * Independent Zustand store for Ola-AI (System Butler).
 *
 * Completely decoupled from `chat-store.ts` so opening, chatting, or downloading
 * local models inside Ola-AI never triggers re-renders in the main conversation pane
 * or mixes `system_butler` entries into regular session history.
 *
 * Persists only the lightweight `system_butler` message log (latest 100 entries) so
 * history survives restarts and is shared with the detached `?appView=ola-ai` window.
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import i18n from '@renderer/locales'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { useSettingsStore } from './settings-store'
import {
  redactBriefingSecrets,
  SYSTEM_BUTLER_SESSION_KIND,
  type ButlerCloudModelOption,
  type ButlerSelectedModelRef,
  type DebugInferInput,
  type DebugInferResult,
  type HardwareProbeResult,
  type LocalLlmHubBindManifest,
  type LocalLlmRuntimeConfig,
  type LocalLlmStatusSnapshot,
  type LocalModelDownloadProgress,
  type LocalModelListItem,
  type LocalRoutingDecision,
  type SystemButlerPlaybookId
} from '../../../shared/local-llm/contracts'
import {
  BUTLER_TOOL_SCHEMAS,
  type ButlerActionConfirmResult,
  type ButlerConfigDraft,
  type ButlerHistoryMessage,
  type ButlerInferStreamEvent,
  type ButlerSkillDefinition,
  type PendingButlerAction
} from '../../../shared/local-llm/butler-skill-contracts'
import { detectHighRiskButlerIntent } from '../../../shared/local-llm/system-butler'

const MAX_PERSISTED_MESSAGES = 100
export const OLA_AI_BUTLER_STORAGE_KEY = 'ola-ai-system-butler-session'

export type OlaAIButlerCardAction = 'open-models' | 'open-mcp-settings' | 'open-provider-settings'

export interface OlaAIButlerStatusItem {
  id: string
  label: string
  detail: string
  status: 'ok' | 'warn' | 'error'
  action?: {
    label: string
    kind: OlaAIButlerCardAction
  }
}

export interface OlaAIButlerCard {
  kind: 'env-check' | 'mcp-diagnostics' | 'cloud-unconfigured' | 'daily-briefing'
  title: string
  summary?: string
  items: OlaAIButlerStatusItem[]
}

export interface OlaAIButlerMessage {
  id: string
  sessionKind: typeof SYSTEM_BUTLER_SESSION_KIND
  role: 'user' | 'assistant' | 'system'
  kind?: 'session-divider'
  text: string
  engine: 'local' | 'cloud' | 'system'
  modelLabel?: string
  createdAt: number
  playbookId?: SystemButlerPlaybookId
  riskReason?: string | null
  escalated?: boolean
  routingReason?: string
  card?: OlaAIButlerCard
  pendingAction?: PendingButlerAction
  pendingActionStatus?: 'pending' | 'confirmed' | 'rejected' | 'undone'
  pendingActionResultText?: string
  pendingActionUndoPatch?: Record<string, unknown>
  configDraft?: ButlerConfigDraft
  strictLocalBlocked?: boolean
  matchedSkillIds?: string[]
  toolName?: string
  toolLabel?: string
  toolExecuted?: boolean
  latencyMs?: number
  streamRequestId?: string
  streaming?: boolean
  activeToolStatus?: 'running' | 'done' | 'error'
}

export interface OlaAIMcpSummary {
  id: string
  name: string
  status: string
  error?: string
}

export interface OlaAIPendingConfirmation {
  id: string
  kind: 'briefing_send' | 'high_risk_action'
  title: string
  summary: string
  payloadText: string
  channelId?: string
  createdAt: number
}

interface LocalInferIpcResult {
  engine: 'local' | 'cloud'
  decision: LocalRoutingDecision
  text?: string
  modelId?: string
  latencyMs: number
  toolExecuted?: boolean
  toolName?: string
  localAnswer?: string
  pendingAction?: PendingButlerAction
  configDraft?: ButlerConfigDraft
  strictLocalBlocked?: boolean
  matchedSkillIds?: string[]
}

interface CloudEscalateIpcResult {
  ok: boolean
  text?: string
  providerName?: string
  modelId?: string
  error?: string
  latencyMs: number
}

interface OlaAIButlerState {
  isOpen: boolean
  activeTab: 'chat' | 'skills' | 'models'
  sessionKind: typeof SYSTEM_BUTLER_SESSION_KIND
  messages: OlaAIButlerMessage[]
  hardware: HardwareProbeResult | null
  models: LocalModelListItem[]
  cloudModels: ButlerCloudModelOption[]
  skills: ButlerSkillDefinition[]
  status: LocalLlmStatusSnapshot | null
  runtimeConfig: LocalLlmRuntimeConfig | null
  recentLogs: string[]
  debugResult: DebugInferResult | null
  downloadProgress: LocalModelDownloadProgress | null
  mcpServers: OlaAIMcpSummary[]
  pendingConfirmation: OlaAIPendingConfirmation | null
  activeDraftId: string | null
  isBusy: boolean
  error: string | null
  listenersInitialized: boolean

  setOpen: (open: boolean) => void
  toggleOpen: () => void
  setActiveTab: (tab: 'chat' | 'skills' | 'models') => void
  clearError: () => void
  clearMessages: () => void
  startNewConversation: () => void
  initListeners: () => void
  refreshAll: () => Promise<void>
  loadCloudModels: () => Promise<ButlerCloudModelOption[]>
  toggleCloudModel: (providerId: string, modelId: string) => Promise<void>
  selectButlerModel: (target: ButlerSelectedModelRef) => Promise<void>
  loadSkills: () => Promise<ButlerSkillDefinition[]>
  toggleSkill: (skillId: string, enabled: boolean) => Promise<void>
  reloadSkills: () => Promise<ButlerSkillDefinition[]>
  openSkillsDir: () => Promise<void>
  probeHardware: () => Promise<void>
  downloadModel: (modelId: string) => Promise<void>
  cancelDownload: () => Promise<void>
  switchModel: (modelId: string, startEngine?: boolean) => Promise<void>
  importGguf: (options?: {
    filePath?: string
    displayName?: string
    expectedSha256?: string
    startEngine?: boolean
  }) => Promise<boolean>
  bindRemoteEndpoint: (input: {
    baseUrl: string
    token?: string
    modelId: string
    displayName?: string
    contextLength?: number
  }) => Promise<boolean>
  clearRemoteEndpoint: () => Promise<void>
  bindHubManifest: (
    manifest: LocalLlmHubBindManifest,
    options?: { startEngine?: boolean }
  ) => Promise<boolean>
  deleteModel: (modelId: string) => Promise<void>
  stopEngine: () => Promise<void>
  loadRuntimeConfig: () => Promise<LocalLlmRuntimeConfig | null>
  updateRuntimeConfig: (
    patch: Partial<LocalLlmRuntimeConfig>,
    options?: { restartIfRunning?: boolean }
  ) => Promise<boolean>
  refreshLogs: (limit?: number) => Promise<string[]>
  runDebugInfer: (input: DebugInferInput) => Promise<DebugInferResult | null>
  refreshMcpStatus: () => Promise<OlaAIMcpSummary[]>
  sendPrompt: (text: string) => Promise<void>
  escalateMessageToCloud: (messageId: string) => Promise<void>
  runPlaybook: (playbookId: SystemButlerPlaybookId) => Promise<void>
  scheduleDailyBriefingCron: (cronExpr?: string) => Promise<void>
  confirmPendingAction: (approved: boolean) => Promise<void>
  confirmButlerToolAction: (messageId: string, actionId: string) => Promise<void>
  rejectButlerToolAction: (messageId: string, actionId: string) => Promise<void>
  undoButlerSettingsPatch: (messageId: string, undoPatch: Record<string, unknown>) => Promise<void>
  updateMessageConfigDraft: (messageId: string, nextDraft: ButlerConfigDraft) => void
  clearActiveDraftId: (draftId?: string) => void
  popOutDetachedWindow: () => void
}

export function isCloudUnconfiguredError(error?: string | null): boolean {
  if (!error) return false
  return (
    /No cloud AI provider/i.test(error) ||
    /missing a valid endpoint or API key/i.test(error) ||
    /No local or cloud model/i.test(error)
  )
}

/** Turns raw cloud/provider failures into a short Chinese explanation (never a bare English HTTP error). */
export function describeCloudFailure(error?: string | null): string {
  const raw = (error ?? '').trim()
  const status = raw.match(/HTTP (\d{3})/i)?.[1]
  if (status === '402') {
    return '云端模型服务返回 402（账户余额不足或额度已用完），请检查该服务商的余额或更换可用的云端模型。'
  }
  if (status === '401' || status === '403') {
    return (
      '云端模型服务拒绝了请求（' +
      status +
      '，API Key 无效或无权限），请在「设置 → AI 服务商」检查密钥。'
    )
  }
  if (status === '404') {
    return '云端模型服务返回 404，请检查 API 地址或模型名称是否正确。'
  }
  if (status === '429') {
    return '云端模型服务返回 429（请求过于频繁或额度受限），请稍后重试。'
  }
  if (status && status.startsWith('5')) {
    return '云端模型服务暂时不可用（' + status + '），请稍后重试。'
  }
  if (/timed out/i.test(raw)) return '云端模型请求超时，请检查网络后重试。'
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|network/i.test(raw)) {
    return '无法连接云端模型服务，请检查网络或代理设置。'
  }
  return raw ? '云端模型调用失败：' + raw : '云端模型调用失败。'
}

/** Never show raw tool-call markup (JSON-style, XML-style, or HTML-escaped) to the user. */
export function sanitizeButlerDisplayText(text: string): string {
  const open = /(?:<|&lt;)\s*tool_call\s*(?:>|&gt;)/i
  const close = /(?:<|&lt;)\s*\/\s*tool_call\s*(?:>|&gt;)/i
  const inner = /(?:<|&lt;)\s*\/?\s*(?:tool_name|parameters?|arguments?|command|cmd)\s*(?:>|&gt;)/i
  if (!open.test(text) && !close.test(text) && !inner.test(text)) return text
  const cleaned = text
    .replace(
      /(?:<|&lt;)\s*tool_call\s*(?:>|&gt;)[\s\S]*?(?:(?:<|&lt;)\s*\/\s*tool_call\s*(?:>|&gt;)|$)/gi,
      ''
    )
    .replace(/(?:<|&lt;)\s*\/?\s*tool_call\s*(?:>|&gt;)/gi, '')
    .replace(
      /(?:<|&lt;)\s*\/?\s*(?:tool_name|parameters?|arguments?|command|cmd)\s*(?:>|&gt;)[^\n]*/gi,
      ''
    )
    .trim()
  return cleaned || '模型返回了工具调用，但没有可显示的结果。请换一种说法再试。'
}

export function buildLocalEngineMissingBinaryCard(): OlaAIButlerCard {
  return {
    kind: 'cloud-unconfigured',
    title: '本地推理内核不存在，无法启动本地模型',
    summary:
      '未找到 llama-server 可执行文件。请将 llama.cpp 的 llama-server（Windows 为 llama-server.exe 及其 DLL）放到以下任一位置后重启小欧助理。',
    items: [
      {
        id: 'binary-locations',
        label: '可放置位置',
        detail:
          '用户目录 ~/.ola/bin/ 或 ~/.ola/local-llm/；或设置环境变量 OLA_LLAMA_SERVER_PATH 指向 llama-server 可执行文件（或其目录）；也可加入系统 PATH。开发模式下还可放到仓库 build/local-llm/<平台-架构>/ 或 resources/bin/。',
        status: 'error',
        action: { label: '查看模型管理 →', kind: 'open-models' }
      },
      {
        id: 'remote-alt',
        label: '或者绑定远程 llama-server',
        detail: '在「模型管理」中绑定局域网/远程 OpenAI 兼容的 llama-server 地址，无需本机二进制。',
        status: 'warn',
        action: { label: '前往模型管理 →', kind: 'open-models' }
      },
      {
        id: 'cloud-alt',
        label: '或者配置云端模型',
        detail: '前往「设置 → AI 服务商」添加可用的云端模型。',
        status: 'warn',
        action: { label: '前往服务商设置 →', kind: 'open-provider-settings' }
      }
    ]
  }
}

export function buildCloudUnconfiguredCard(detail?: string): OlaAIButlerCard {
  return {
    kind: 'cloud-unconfigured',
    title: '未检测到可用云端模型',
    summary: '本地引擎未启动，且当前未配置可用的云端 AI 模型或未登录 Ola 账号。',
    items: [
      {
        id: 'cloud-provider',
        label: '云端 AI 模型',
        detail: detail || '请前往「设置 → 模型」添加 API Key，或登录 Ola 账号使用默认额度模型',
        status: 'error',
        action: {
          label: '前往模型设置 →',
          kind: 'open-provider-settings'
        }
      },
      {
        id: 'local-engine-alt',
        label: '本地小模型引擎（可选）',
        detail: '也可安装 0.5B 本地推理模型，离线秒级响应系统诊断',
        status: 'warn',
        action: {
          label: '前往安装',
          kind: 'open-models'
        }
      }
    ]
  }
}

export function buildEnvironmentCheckCard(
  hw: HardwareProbeResult | null,
  st: LocalLlmStatusSnapshot | null,
  servers: OlaAIMcpSummary[]
): { card: OlaAIButlerCard; text: string } {
  const connectedCount = servers.filter((s) => s.status === 'connected').length
  const items: OlaAIButlerStatusItem[] = []

  if (hw) {
    items.push({
      id: 'hardware',
      label: '设备硬件环境',
      detail: `${hw.totalRamGB} GB 内存 · ${hw.availableDiskGB} GB 可用磁盘 · 推荐 ${hw.recommendedTier.toUpperCase()} (${hw.recommendedModelId})`,
      status: 'ok'
    })
  } else {
    items.push({
      id: 'hardware',
      label: '设备硬件环境',
      detail: '暂未获取到硬件信息',
      status: 'warn'
    })
  }

  if (!st) {
    items.push({
      id: 'local-engine',
      label: '本地推理引擎',
      detail: '无法读取本地引擎状态',
      status: 'error',
      action: { label: '前往安装', kind: 'open-models' }
    })
  } else if (!st.binaryAvailable || !st.activeModelId) {
    items.push({
      id: 'local-engine',
      label: '本地推理引擎',
      detail: !st.binaryAvailable
        ? '缺少本地推理内核，安装模型后即可离线运行'
        : '尚未安装或启用本地模型，当前将自动回退至云端分析',
      status: 'warn',
      action: { label: '前往安装', kind: 'open-models' }
    })
  } else if (st.engineState === 'running') {
    items.push({
      id: 'local-engine',
      label: '本地推理引擎',
      detail: `运行中 · 当前模型 ${st.activeModelId}`,
      status: 'ok'
    })
  } else {
    items.push({
      id: 'local-engine',
      label: '本地推理引擎',
      detail: `已安装 (${st.activeModelId})，当前未启动`,
      status: 'warn',
      action: { label: '前往安装', kind: 'open-models' }
    })
  }

  if (servers.length === 0) {
    items.push({
      id: 'mcp',
      label: 'MCP 扩展连接',
      detail: '尚未配置任何 MCP 服务',
      status: 'warn',
      action: { label: '配置 MCP', kind: 'open-mcp-settings' }
    })
  } else if (connectedCount === servers.length) {
    items.push({
      id: 'mcp',
      label: 'MCP 扩展连接',
      detail: `已配置 ${servers.length} 个服务，全部连接正常`,
      status: 'ok'
    })
  } else {
    items.push({
      id: 'mcp',
      label: 'MCP 扩展连接',
      detail: `已连接 ${connectedCount}/${servers.length} 个服务，存在异常连接`,
      status: 'warn',
      action: { label: '配置 MCP', kind: 'open-mcp-settings' }
    })
  }

  const card: OlaAIButlerCard = {
    kind: 'env-check',
    title: '系统环境体检报告',
    summary: `共检测 ${items.length} 项核心能力`,
    items
  }
  const text = [card.title, ...items.map((item) => `- ${item.label}：${item.detail}`)].join('\n')
  return { card, text }
}

export function buildMcpDiagnosticsCard(servers: OlaAIMcpSummary[]): {
  card: OlaAIButlerCard
  text: string
} {
  if (servers.length === 0) {
    const card: OlaAIButlerCard = {
      kind: 'mcp-diagnostics',
      title: 'MCP 连接诊断',
      summary: '当前尚未配置 MCP 扩展服务',
      items: [
        {
          id: 'mcp-empty',
          label: '未配置 MCP 服务',
          detail: '配置 MCP 后可让小欧助理与主对话直接调用外部工具与数据源',
          status: 'warn',
          action: { label: '配置 MCP', kind: 'open-mcp-settings' }
        }
      ]
    }
    return { card, text: 'MCP 连接诊断：尚未配置任何 MCP 服务。' }
  }

  const connectedCount = servers.filter((s) => s.status === 'connected').length
  const items: OlaAIButlerStatusItem[] = servers.map((s) => ({
    id: `mcp-${s.id}`,
    label: s.name,
    detail:
      s.status === 'connected'
        ? '已连接'
        : s.error
          ? `${s.status}（${s.error}）`
          : `未连接（${s.status}）`,
    status: s.status === 'connected' ? 'ok' : s.error ? 'error' : 'warn',
    ...(s.status !== 'connected'
      ? { action: { label: '配置 MCP', kind: 'open-mcp-settings' as const } }
      : {})
  }))

  const card: OlaAIButlerCard = {
    kind: 'mcp-diagnostics',
    title: 'MCP 连接诊断',
    summary: `已连接 ${connectedCount}/${servers.length} 个服务`,
    items
  }
  const text = [
    `MCP 连接诊断（已连接 ${connectedCount}/${servers.length}）：`,
    ...items.map((item) => `- ${item.label}：${item.detail}`)
  ].join('\n')
  return { card, text }
}

function makeMessage(
  partial: Omit<OlaAIButlerMessage, 'id' | 'sessionKind' | 'createdAt'>
): OlaAIButlerMessage {
  return {
    id: `butler-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    sessionKind: SYSTEM_BUTLER_SESSION_KIND,
    createdAt: Date.now(),
    ...partial
  }
}

function appendMessage(
  messages: OlaAIButlerMessage[],
  next: OlaAIButlerMessage
): OlaAIButlerMessage[] {
  const combined = [...messages, next]
  return combined.length > MAX_PERSISTED_MESSAGES
    ? combined.slice(combined.length - MAX_PERSISTED_MESSAGES)
    : combined
}

export const useOlaAIButlerStore = create<OlaAIButlerState>()(
  persist(
    (set, get) => ({
      isOpen: false,
      activeTab: 'chat',
      sessionKind: SYSTEM_BUTLER_SESSION_KIND,
      messages: [],
      hardware: null,
      models: [],
      cloudModels: [],
      skills: [],
      status: null,
      runtimeConfig: null,
      recentLogs: [],
      debugResult: null,
      downloadProgress: null,
      mcpServers: [],
      pendingConfirmation: null,
      activeDraftId: null,
      isBusy: false,
      error: null,
      listenersInitialized: false,

      setOpen: (open) => set({ isOpen: open }),
      toggleOpen: () => set((state) => ({ isOpen: !state.isOpen })),
      setActiveTab: (tab) => set({ activeTab: tab }),
      clearError: () => set({ error: null }),
      clearMessages: () => set({ messages: [], pendingConfirmation: null, activeDraftId: null }),
      startNewConversation: () =>
        set((state) => {
          const last = state.messages[state.messages.length - 1]
          if (!last || last.kind === 'session-divider') {
            return { pendingConfirmation: null, activeDraftId: null }
          }
          return {
            pendingConfirmation: null,
            activeDraftId: null,
            messages: appendMessage(
              state.messages,
              makeMessage({
                role: 'system',
                kind: 'session-divider',
                text: '已开启新对话，下方消息不携带上方上下文',
                engine: 'system'
              })
            )
          }
        }),

      initListeners: () => {
        if (get().listenersInitialized) return
        set({ listenersInitialized: true })
        ipcClient.on(IPC.LOCAL_LLM_STATUS_CHANGED, (payload) => {
          if (payload && typeof payload === 'object') {
            const snapshot = payload as LocalLlmStatusSnapshot
            set({
              status: snapshot,
              downloadProgress: snapshot.download ?? get().downloadProgress
            })
          }
        })
        ipcClient.on(IPC.LOCAL_LLM_DOWNLOAD_PROGRESS, (payload) => {
          if (payload && typeof payload === 'object') {
            set({ downloadProgress: payload as LocalModelDownloadProgress })
          }
        })
        ipcClient.on(IPC.LOCAL_LLM_INFER_STREAM, (payload) => {
          if (!payload || typeof payload !== 'object') return
          const ev = payload as ButlerInferStreamEvent
          if (!ev.requestId) return
          set((state) => {
            const idx = state.messages.findIndex((m) => m.streamRequestId === ev.requestId)
            if (idx === -1) return state
            const nextMessages = [...state.messages]
            const prev = nextMessages[idx]
            if (ev.phase === 'skill') {
              nextMessages[idx] = {
                ...prev,
                ...(ev.skillIds?.length ? { matchedSkillIds: ev.skillIds } : {})
              }
            } else if (ev.phase === 'tool') {
              const resolvedName = ev.toolName ?? prev.toolName
              const resolvedLabel =
                ev.toolLabel ??
                (resolvedName ? (BUTLER_TOOL_SCHEMAS[resolvedName]?.label ?? resolvedName) : prev.toolLabel)
              nextMessages[idx] = {
                ...prev,
                ...(resolvedName ? { toolName: resolvedName } : {}),
                ...(resolvedLabel ? { toolLabel: resolvedLabel } : {}),
                ...(ev.toolStatus ? { activeToolStatus: ev.toolStatus } : {}),
                ...(ev.toolStatus === 'done' ? { toolExecuted: true } : {}),
                ...(ev.latencyMs !== undefined ? { latencyMs: ev.latencyMs } : {})
              }
            } else if (ev.phase === 'token' && ev.textDelta) {
              nextMessages[idx] = {
                ...prev,
                text: prev.text + ev.textDelta,
                streaming: true
              }
            } else if (ev.phase === 'done') {
              nextMessages[idx] = {
                ...prev,
                streaming: false,
                ...(ev.latencyMs !== undefined ? { latencyMs: ev.latencyMs } : {})
              }
            }
            return { messages: nextMessages }
          })
        })
      },

      refreshAll: async () => {
        try {
          const [hardware, models, cloudModels, status, runtimeConfig, skills] = await Promise.all([
            ipcClient.invoke(IPC.LOCAL_LLM_PROBE_HARDWARE) as Promise<HardwareProbeResult>,
            ipcClient.invoke(IPC.LOCAL_LLM_LIST_MODELS) as Promise<LocalModelListItem[]>,
            ipcClient
              .invoke(IPC.LOCAL_LLM_LIST_CLOUD_MODELS)
              .catch(() => []) as Promise<ButlerCloudModelOption[]>,
            ipcClient.invoke(IPC.LOCAL_LLM_STATUS) as Promise<LocalLlmStatusSnapshot>,
            ipcClient
              .invoke(IPC.LOCAL_LLM_GET_CONFIG)
              .catch(() => null) as Promise<LocalLlmRuntimeConfig | null>,
            ipcClient
              .invoke(IPC.LOCAL_LLM_LIST_SKILLS)
              .catch(() => []) as Promise<ButlerSkillDefinition[]>
          ])
          set({
            hardware,
            models,
            cloudModels: Array.isArray(cloudModels) ? cloudModels : [],
            status,
            ...(runtimeConfig ? { runtimeConfig } : {}),
            skills: Array.isArray(skills) ? skills : [],
            downloadProgress: status.download,
            error: null
          })
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      loadCloudModels: async () => {
        try {
          const cloudModels = (await ipcClient.invoke(
            IPC.LOCAL_LLM_LIST_CLOUD_MODELS
          )) as ButlerCloudModelOption[]
          const normalized = Array.isArray(cloudModels) ? cloudModels : []
          set({ cloudModels: normalized })
          return normalized
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
          return get().cloudModels
        }
      },

      toggleCloudModel: async (providerId, modelId) => {
        const current = get().runtimeConfig?.enabledCloudModels ?? []
        const exists = current.some(
          (item) => item.providerId === providerId && item.modelId === modelId
        )
        const nextEnabled = exists
          ? current.filter((item) => !(item.providerId === providerId && item.modelId === modelId))
          : [...current, { providerId, modelId }]
        const activeModel = get().runtimeConfig?.activeButlerModel
        const shouldClearActive =
          exists &&
          activeModel?.kind === 'cloud' &&
          activeModel.providerId === providerId &&
          activeModel.modelId === modelId
        await get().updateRuntimeConfig(
          {
            enabledCloudModels: nextEnabled,
            ...(shouldClearActive ? { activeButlerModel: null } : {})
          },
          { restartIfRunning: false }
        )
      },

      selectButlerModel: async (target) => {
        await get().updateRuntimeConfig(
          { activeButlerModel: target },
          { restartIfRunning: false }
        )
        if (target.kind === 'local') {
          await get().switchModel(target.modelId, true)
        }
      },

      loadSkills: async () => {
        try {
          const skills = (await ipcClient.invoke(
            IPC.LOCAL_LLM_LIST_SKILLS
          )) as ButlerSkillDefinition[]
          const normalized = Array.isArray(skills) ? skills : []
          set({ skills: normalized })
          return normalized
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
          return get().skills
        }
      },

      toggleSkill: async (skillId, enabled) => {
        try {
          const skills = (await ipcClient.invoke(IPC.LOCAL_LLM_TOGGLE_SKILL, {
            skillId,
            enabled
          })) as ButlerSkillDefinition[]
          if (Array.isArray(skills)) {
            set({ skills })
          }
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      reloadSkills: async () => {
        try {
          const skills = (await ipcClient.invoke(
            IPC.LOCAL_LLM_RELOAD_SKILLS
          )) as ButlerSkillDefinition[]
          const normalized = Array.isArray(skills) ? skills : []
          set({ skills: normalized })
          return normalized
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
          return get().skills
        }
      },

      openSkillsDir: async () => {
        try {
          await ipcClient.invoke(IPC.LOCAL_LLM_OPEN_SKILLS_DIR)
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      probeHardware: async () => {
        try {
          const hardware = (await ipcClient.invoke(
            IPC.LOCAL_LLM_PROBE_HARDWARE
          )) as HardwareProbeResult
          set({ hardware, error: null })
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      downloadModel: async (modelId) => {
        set({ error: null })
        try {
          await ipcClient.invoke(IPC.LOCAL_LLM_DOWNLOAD, modelId)
          await get().refreshAll()
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      cancelDownload: async () => {
        try {
          await ipcClient.invoke(IPC.LOCAL_LLM_CANCEL)
          await get().refreshAll()
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      switchModel: async (modelId, startEngine = true) => {
        set({ isBusy: true, error: null })
        try {
          const status = (await ipcClient.invoke(IPC.LOCAL_LLM_SWITCH, {
            modelId,
            startEngine
          })) as LocalLlmStatusSnapshot
          const models = (await ipcClient.invoke(IPC.LOCAL_LLM_LIST_MODELS)) as LocalModelListItem[]
          set({ status, models, isBusy: false })
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
        }
      },

      importGguf: async (options) => {
        set({ isBusy: true, error: null })
        try {
          const result = (await ipcClient.invoke(IPC.LOCAL_LLM_IMPORT_GGUF, options)) as {
            canceled?: boolean
          }
          if (!result?.canceled) {
            await get().refreshAll()
          }
          set({ isBusy: false })
          return !result?.canceled
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
          return false
        }
      },

      bindRemoteEndpoint: async (input) => {
        set({ isBusy: true, error: null })
        try {
          const status = (await ipcClient.invoke(
            IPC.LOCAL_LLM_BIND_REMOTE,
            input
          )) as LocalLlmStatusSnapshot
          set({ status, isBusy: false })
          return true
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
          return false
        }
      },

      clearRemoteEndpoint: async () => {
        set({ isBusy: true, error: null })
        try {
          const status = (await ipcClient.invoke(
            IPC.LOCAL_LLM_CLEAR_REMOTE
          )) as LocalLlmStatusSnapshot
          set({ status, isBusy: false })
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
        }
      },

      bindHubManifest: async (manifest, options) => {
        set({ isBusy: true, error: null })
        try {
          await ipcClient.invoke(IPC.LOCAL_LLM_BIND_HUB_MANIFEST, {
            manifest,
            startEngine: options?.startEngine === true
          })
          await get().refreshAll()
          set({ isBusy: false })
          return true
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
          return false
        }
      },

      deleteModel: async (modelId) => {
        set({ error: null })
        try {
          await ipcClient.invoke(IPC.LOCAL_LLM_DELETE, modelId)
          await get().refreshAll()
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      stopEngine: async () => {
        try {
          const status = (await ipcClient.invoke(IPC.LOCAL_LLM_STOP)) as LocalLlmStatusSnapshot
          set({ status, error: null })
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      loadRuntimeConfig: async () => {
        try {
          const config = (await ipcClient.invoke(
            IPC.LOCAL_LLM_GET_CONFIG
          )) as LocalLlmRuntimeConfig
          set({ runtimeConfig: config, error: null })
          return config
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
          return null
        }
      },

      updateRuntimeConfig: async (patch, options) => {
        set({ isBusy: true, error: null })
        try {
          const res = (await ipcClient.invoke(IPC.LOCAL_LLM_UPDATE_CONFIG, {
            patch,
            restartIfRunning: options?.restartIfRunning === true
          })) as {
            config: LocalLlmRuntimeConfig
            status: LocalLlmStatusSnapshot
          }
          set({ runtimeConfig: res.config, status: res.status, isBusy: false })
          return true
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
          return false
        }
      },

      refreshLogs: async (limit = 200) => {
        try {
          const res = (await ipcClient.invoke(IPC.LOCAL_LLM_GET_LOGS, { limit })) as {
            logs?: string[]
          }
          const logs = Array.isArray(res?.logs) ? res.logs : []
          set({ recentLogs: logs })
          return logs
        } catch {
          return get().recentLogs
        }
      },

      runDebugInfer: async (input) => {
        set({ isBusy: true, error: null })
        try {
          const result = (await ipcClient.invoke(IPC.LOCAL_LLM_DEBUG_INFER, {
            ...input,
            dryRun: input.dryRun !== false
          })) as DebugInferResult
          set({ debugResult: result, isBusy: false })
          return result
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
          return null
        }
      },

      refreshMcpStatus: async () => {
        try {
          const raw = (await ipcClient.invoke(IPC.MCP_LIST)) as Array<{
            id?: string
            name?: string
            enabled?: boolean
          }>
          const statusMap = (await ipcClient.invoke(IPC.MCP_STATUS).catch(() => ({}))) as Record<
            string,
            { status?: string; error?: string } | string
          >
          const servers: OlaAIMcpSummary[] = Array.isArray(raw)
            ? raw.map((item) => {
                const id = String(item.id ?? '')
                const rawStatus = statusMap?.[id]
                const status =
                  typeof rawStatus === 'string'
                    ? rawStatus
                    : (rawStatus?.status ?? (item.enabled ? 'disconnected' : 'disabled'))
                return {
                  id,
                  name: String(item.name ?? id),
                  status,
                  error: typeof rawStatus === 'object' ? rawStatus?.error : undefined
                }
              })
            : []
          set({ mcpServers: servers })
          return servers
        } catch {
          return get().mcpServers
        }
      },

      sendPrompt: async (rawText) => {
        const text = rawText.trim()
        if (!text) return
        const userMsg = makeMessage({ role: 'user', text, engine: 'system' })
        set((state) => ({
          messages: appendMessage(state.messages, userMsg),
          error: null
        }))

        const riskReason = detectHighRiskButlerIntent(text)
        if (riskReason) {
          const confirmation: OlaAIPendingConfirmation = {
            id: `confirm-${Date.now()}`,
            kind: 'high_risk_action',
            title: `Safety Gate: ${riskReason}`,
            summary: `This request involves ${riskReason}. Explicit confirmation is required before proceeding.`,
            payloadText: text,
            createdAt: Date.now()
          }
          set((state) => ({
            pendingConfirmation: confirmation,
            messages: appendMessage(
              state.messages,
              makeMessage({
                role: 'assistant',
                text: `Blocked by Safety Gate (${riskReason}). Please review and confirm in the approval card below.`,
                engine: 'system',
                riskReason
              })
            )
          }))
          return
        }

        set({ isBusy: true })
        const requestId = `butler-req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
        // Build redacted multi-turn history ONLY from messages after the latest session divider.
        const priorMessages = get().messages.slice(0, -1)
        let lastDividerIdx = -1
        for (let i = priorMessages.length - 1; i >= 0; i -= 1) {
          if (priorMessages[i].kind === 'session-divider') {
            lastDividerIdx = i
            break
          }
        }
        const activeSegment = lastDividerIdx >= 0 ? priorMessages.slice(lastDividerIdx + 1) : priorMessages
        const history: ButlerHistoryMessage[] = activeSegment
          .filter(
            (m) =>
              !m.streaming &&
              (m.role === 'user' || m.role === 'assistant') &&
              m.text.trim().length > 0
          )
          .slice(-20)
          .map((m) => ({
            role: m.role as 'user' | 'assistant',
            content: redactBriefingSecrets(m.text.slice(0, 400))
          }))
        const activeDraftId = get().activeDraftId ?? undefined
        const activeButlerModel = get().runtimeConfig?.activeButlerModel
        const cloudTarget =
          activeButlerModel?.kind === 'cloud' &&
          activeButlerModel.providerId &&
          activeButlerModel.modelId
            ? { providerId: activeButlerModel.providerId, modelId: activeButlerModel.modelId }
            : undefined
        const activeModelLabel = cloudTarget
          ? (activeButlerModel?.label ?? cloudTarget.modelId)
          : (get().status?.activeModelDisplayName ?? get().status?.activeModelId ?? undefined)

        const placeholderMsg = makeMessage({
          role: 'assistant',
          text: '',
          engine: cloudTarget ? 'cloud' : 'local',
          ...(activeModelLabel ? { modelLabel: activeModelLabel } : {}),
          streamRequestId: requestId,
          streaming: true
        })
        set((state) => ({
          messages: appendMessage(state.messages, placeholderMsg)
        }))

        const finalizePlaceholder = (
          patch: Partial<OlaAIButlerMessage>,
          extraState?: Partial<OlaAIButlerState>
        ): void => {
          set((state) => {
            const exists = state.messages.some((m) => m.id === placeholderMsg.id)
            const nextMessages = exists
              ? state.messages.map((m) =>
                  m.id === placeholderMsg.id
                    ? {
                        ...m,
                        ...patch,
                        streaming: false,
                        streamRequestId: undefined
                      }
                    : m
                )
              : appendMessage(
                  state.messages,
                  makeMessage({
                    role: 'assistant',
                    text: patch.text ?? '',
                    engine: patch.engine ?? (cloudTarget ? 'cloud' : 'local'),
                    ...patch,
                    streaming: false,
                    streamRequestId: undefined
                  })
                )
            return {
              ...extraState,
              messages: nextMessages
            }
          })
        }

        const removePlaceholder = (): void => {
          set((state) => ({
            messages: state.messages.filter((m) => m.id !== placeholderMsg.id)
          }))
        }

        try {
          // Always ask Main first: it executes read-only workspace requests itself and runs either
          // the user-selected cloud model or the local llama-server engine through the Skill pipeline.
          const localResult = (await ipcClient.invoke(IPC.LOCAL_LLM_INFER, {
            prompt: text,
            requestId,
            ...(history.length > 0 ? { history } : {}),
            ...(activeDraftId ? { activeDraftId } : {}),
            ...(cloudTarget ? { cloudTarget } : {})
          })) as LocalInferIpcResult

          const resolvedToolName = localResult.toolName ?? localResult.decision.toolName
          const traceFields: Partial<OlaAIButlerMessage> = {
            ...(localResult.matchedSkillIds?.length
              ? { matchedSkillIds: localResult.matchedSkillIds }
              : {}),
            ...(resolvedToolName
              ? {
                  toolName: resolvedToolName,
                  toolLabel: BUTLER_TOOL_SCHEMAS[resolvedToolName]?.label ?? resolvedToolName
                }
              : {}),
            ...(localResult.toolExecuted !== undefined
              ? { toolExecuted: localResult.toolExecuted }
              : {}),
            ...(localResult.toolExecuted ? { activeToolStatus: 'done' as const } : {}),
            ...(activeModelLabel ? { modelLabel: activeModelLabel } : {}),
            latencyMs: localResult.latencyMs
          }

          if (localResult.decision.outcome === 'ask_user') {
            const reason =
              typeof localResult.decision.toolArgs?.reason === 'string'
                ? localResult.decision.toolArgs.reason
                : 'local_safety_gate'
            finalizePlaceholder(
              {
                ...traceFields,
                text:
                  localResult.text ||
                  `Local model requested confirmation (${reason}). Please approve or deny below.`,
                engine: localResult.engine,
                riskReason: reason,
                routingReason: localResult.decision.reason
              },
              {
                pendingConfirmation: {
                  id: `confirm-local-${Date.now()}`,
                  kind: 'high_risk_action',
                  title: `Safety Gate: ${reason}`,
                  summary: 'Local model requested explicit human confirmation before executing.',
                  payloadText: text,
                  createdAt: Date.now()
                }
              }
            )
            return
          }

          if (localResult.strictLocalBlocked) {
            finalizePlaceholder({
              ...traceFields,
              text: sanitizeButlerDisplayText(
                localResult.text ||
                  '严格本地模式已开启，未向云端发送任何数据。请前往「模型管理」启动本地模型，或手动点击「本次使用云端」。'
              ),
              engine: 'local',
              routingReason: localResult.decision.reason,
              strictLocalBlocked: true
            })
            return
          }

          if (localResult.decision.outcome === 'acted') {
            finalizePlaceholder(
              {
                ...traceFields,
                text: sanitizeButlerDisplayText(
                  localResult.text || `已匹配工具：${localResult.decision.toolName ?? 'direct'}`
                ),
                engine: localResult.engine,
                routingReason: localResult.decision.reason,
                ...(localResult.pendingAction
                  ? {
                      pendingAction: localResult.pendingAction,
                      pendingActionStatus: 'pending' as const
                    }
                  : {}),
                ...(localResult.configDraft ? { configDraft: localResult.configDraft } : {})
              },
              localResult.configDraft
                ? {
                    activeDraftId:
                      localResult.configDraft.status === 'saved' ||
                      localResult.configDraft.status === 'cancelled'
                        ? null
                        : localResult.configDraft.draftId
                  }
                : undefined
            )
            return
          }

          // When a specific cloud model was explicitly selected and failed, surface its error directly.
          if (cloudTarget) {
            finalizePlaceholder({
              ...traceFields,
              text: sanitizeButlerDisplayText(
                localResult.text || '云端模型调用失败，请检查模型服务商配置或网络连接。'
              ),
              engine: 'cloud',
              routingReason: localResult.decision.reason
            })
            return
          }

          // Router escalated (`unknown` for ordinary Q&A, low confidence, invalid JSON, timeout).
          // Prefer the direct local answer computed by Main while the local engine is running.
          if (localResult.localAnswer?.trim()) {
            finalizePlaceholder({
              ...traceFields,
              text: sanitizeButlerDisplayText(localResult.localAnswer ?? ''),
              engine: 'local',
              routingReason: localResult.decision.reason
            })
            return
          }

          // Falling back to cloud: remove the local streaming placeholder first.
          removePlaceholder()

          // No local answer -> real cloud call. If the local engine could not run at all, refresh
          // its status so the reply can explain a missing llama-server binary or a stopped engine.
          const localUnavailable = localResult.decision.reason === 'local_model_not_running'
          let engineStatus = get().status
          if (localUnavailable) {
            try {
              engineStatus = (await ipcClient.invoke(
                IPC.LOCAL_LLM_STATUS
              )) as LocalLlmStatusSnapshot
              set({ status: engineStatus })
            } catch {
              // Keep the cached status.
            }
          }
          const binaryMissing = Boolean(
            localUnavailable &&
              engineStatus &&
              !engineStatus.binaryAvailable &&
              engineStatus.endpointSource !== 'remote'
          )
          const localHint = !localUnavailable
            ? ''
            : binaryMissing
              ? '未检测到本地推理内核 llama-server，本地模型无法启动。'
              : engineStatus?.activeModelId
                ? '本地模型引擎当前未运行，且无法自动启动。'
                : '本地模型尚未安装或启用。'

          // No local answer -> real cloud call.
          const cloudResult = (await ipcClient.invoke(IPC.LOCAL_LLM_CLOUD_ESCALATE, {
            prompt: text
          })) as CloudEscalateIpcResult
          if (cloudResult.ok && cloudResult.text) {
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: sanitizeButlerDisplayText(cloudResult.text ?? ''),
                  engine: 'cloud',
                  escalated: true,
                  routingReason: localResult.decision.reason,
                  latencyMs: cloudResult.latencyMs
                })
              )
            }))
          } else {
            const errMsg = cloudResult.error ?? '云端分析调用失败。'
            const isUnconfigured = isCloudUnconfiguredError(errMsg)
            set({
              error: isUnconfigured ? null : describeCloudFailure(errMsg)
            })
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: isUnconfigured
                    ? localHint
                      ? localHint + '同时也未检测到可用云端模型，请按下方提示完成配置。'
                      : '本地模型未能直接回答，且未检测到可用云端模型。请前往「设置 → AI 服务商」添加或登录 Ola 账号。'
                    : (localHint || '本地模型未能直接回答，') +
                      `转为云端后调用失败：${describeCloudFailure(errMsg)}`,
                  engine: 'cloud',
                  escalated: true,
                  routingReason: binaryMissing
                    ? 'local_binary_missing'
                    : isUnconfigured
                      ? 'cloud_provider_unconfigured'
                      : localResult.decision.reason,
                  ...(binaryMissing
                    ? { card: buildLocalEngineMissingBinaryCard() }
                    : isUnconfigured
                      ? { card: buildCloudUnconfiguredCard() }
                      : {})
                })
              )
            }))
          }
          return
        } catch (err) {
          removePlaceholder()
          const message = err instanceof Error ? err.message : String(err)
          set({ error: message })
        } finally {
          set({ isBusy: false })
        }
      },

      escalateMessageToCloud: async (messageId) => {
        const target = get().messages.find((m) => m.id === messageId)
        if (!target) return
        set({ isBusy: true, error: null })
        try {
          const safePrompt = redactBriefingSecrets(target.text)
          const cloudResult = (await ipcClient.invoke(IPC.LOCAL_LLM_CLOUD_ESCALATE, {
            prompt: safePrompt
          })) as CloudEscalateIpcResult
          if (cloudResult.ok && cloudResult.text) {
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: sanitizeButlerDisplayText(cloudResult.text ?? ''),
                  engine: 'cloud',
                  escalated: true,
                  routingReason: 'manual_escalation'
                })
              )
            }))
          } else {
            const errMsg = cloudResult.error ?? '云端分析调用失败。'
            const isUnconfigured = isCloudUnconfiguredError(errMsg)
            set({ error: isUnconfigured ? null : describeCloudFailure(errMsg) })
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: isUnconfigured
                    ? '未检测到可用云端模型，请前往「设置 → AI 服务商」添加或登录 Ola 账号。'
                    : describeCloudFailure(errMsg),
                  engine: 'cloud',
                  escalated: true,
                  routingReason: isUnconfigured
                    ? 'cloud_provider_unconfigured'
                    : 'manual_escalation',
                  ...(isUnconfigured ? { card: buildCloudUnconfiguredCard() } : {})
                })
              )
            }))
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          set({ error: message })
        } finally {
          set({ isBusy: false })
        }
      },

      runPlaybook: async (playbookId) => {
        const commandLabels: Record<SystemButlerPlaybookId, string> = {
          'onboarding-check': '系统环境体检',
          'mcp-diagnostics': 'MCP 连接诊断',
          'daily-briefing': '生成今日简报'
        }
        set((state) => ({
          isBusy: true,
          error: null,
          messages: appendMessage(
            state.messages,
            makeMessage({
              role: 'user',
              text: commandLabels[playbookId] ?? playbookId,
              engine: 'system',
              playbookId
            })
          )
        }))
        try {
          if (playbookId === 'onboarding-check') {
            await get().refreshAll()
            const servers = await get().refreshMcpStatus()
            const { card, text } = buildEnvironmentCheckCard(get().hardware, get().status, servers)
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text,
                  engine: 'system',
                  playbookId,
                  card
                })
              )
            }))
            return
          }

          if (playbookId === 'mcp-diagnostics') {
            const servers = await get().refreshMcpStatus()
            const { card, text } = buildMcpDiagnosticsCard(servers)
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text,
                  engine: 'system',
                  playbookId,
                  card
                })
              )
            }))
            return
          }

          if (playbookId === 'daily-briefing') {
            await get().refreshAll()
            const servers = await get().refreshMcpStatus()
            const st = get().status
            const channels = (await ipcClient.invoke(IPC.PLUGIN_LIST).catch(() => [])) as Array<{
              id?: string
              name?: string
              enabled?: boolean
            }>
            const enabledChannels = Array.isArray(channels)
              ? channels.filter((c) => c.enabled && c.id)
              : []
            const connectedMcp = servers.filter((s) => s.status === 'connected').length
            const dateStr = new Date().toISOString().slice(0, 10)
            const rawDraft = [
              `今日系统简报（${dateStr}）`,
              `- MCP 扩展连接：${servers.length === 0 ? '未配置' : `已连接 ${connectedMcp}/${servers.length}`}`,
              `- 本地推理引擎：${st?.engineState === 'running' ? '运行中' : '未启动'}${st?.activeModelId ? `（${st.activeModelId}）` : ''}`,
              `- 外部推送渠道：${enabledChannels.length > 0 ? `已启用 ${enabledChannels.length} 个渠道` : '暂未连接外部渠道，简报已保存在当前对话'}`,
              '- 关注事项：检查待办任务、运行诊断与定时自动化任务状态。'
            ].join('\n')
            const safeDraft = redactBriefingSecrets(rawDraft)
            const briefingCard: OlaAIButlerCard = {
              kind: 'daily-briefing',
              title: `今日系统简报（${dateStr}）`,
              summary:
                enabledChannels.length > 0
                  ? '已完成脱敏汇总，可在下方确认后推送到外部消息渠道'
                  : '已完成脱敏汇总并保存在当前对话中',
              items: [
                {
                  id: 'briefing-mcp',
                  label: 'MCP 扩展连接',
                  detail:
                    servers.length === 0
                      ? '尚未配置 MCP 扩展服务'
                      : `已连接 ${connectedMcp}/${servers.length} 个服务`,
                  status: servers.length > 0 && connectedMcp === servers.length ? 'ok' : 'warn',
                  ...(servers.length === 0 || connectedMcp < servers.length
                    ? { action: { label: '配置 MCP', kind: 'open-mcp-settings' as const } }
                    : {})
                },
                {
                  id: 'briefing-engine',
                  label: '本地推理引擎',
                  detail:
                    st?.engineState === 'running'
                      ? `运行中 · ${st.activeModelId ?? '默认模型'}`
                      : `未启动${st?.activeModelId ? `（${st.activeModelId}）` : ''}`,
                  status: st?.engineState === 'running' ? 'ok' : 'warn',
                  ...(st?.engineState !== 'running'
                    ? { action: { label: '模型管理', kind: 'open-models' as const } }
                    : {})
                },
                {
                  id: 'briefing-channel',
                  label: '外部推送渠道',
                  detail:
                    enabledChannels.length > 0
                      ? `已启用 ${enabledChannels.map((c) => c.name || c.id).join('、')}`
                      : '当前未启用外部消息渠道，无需外发推送',
                  status: enabledChannels.length > 0 ? 'ok' : 'warn'
                }
              ]
            }
            set((state) => ({
              pendingConfirmation:
                enabledChannels.length > 0
                  ? {
                      id: `briefing-${Date.now()}`,
                      kind: 'briefing_send',
                      title: '确认推送今日简报',
                      summary: `敏感信息已自动脱敏。确认后将推送至已启用的外部渠道（${enabledChannels[0].name || enabledChannels[0].id}）。`,
                      payloadText: safeDraft,
                      channelId: enabledChannels[0].id,
                      createdAt: Date.now()
                    }
                  : null,
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: safeDraft,
                  engine: 'system',
                  playbookId,
                  card: briefingCard
                })
              )
            }))
          }
        } finally {
          set({ isBusy: false })
        }
      },

      scheduleDailyBriefingCron: async (cronExpr = '0 18 * * *') => {
        set({ isBusy: true, error: null })
        try {
          await ipcClient.invoke(IPC.CRON_ADD, {
            name: 'Ola-AI Daily Briefing',
            schedule: { kind: 'cron', expr: cronExpr },
            prompt:
              'Run daily-briefing playbook, redact secrets, and request ask_user confirmation before sending to channels.',
            deliveryMode: 'desktop'
          })
          set((state) => ({
            messages: appendMessage(
              state.messages,
              makeMessage({
                role: 'assistant',
                text: `已创建每日简报定时任务（${cronExpr}），外发推送前仍需人工确认。`,
                engine: 'system',
                playbookId: 'daily-briefing'
              })
            )
          }))
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        } finally {
          set({ isBusy: false })
        }
      },

      confirmPendingAction: async (approved) => {
        const pending = get().pendingConfirmation
        if (!pending) return
        set({ pendingConfirmation: null })

        if (!approved) {
          set((state) => ({
            messages: appendMessage(
              state.messages,
              makeMessage({
                role: 'assistant',
                text: `已取消：${pending.title}`,
                engine: 'system'
              })
            )
          }))
          return
        }

        if (pending.kind === 'briefing_send') {
          try {
            const channels = (await ipcClient.invoke(IPC.PLUGIN_LIST).catch(() => [])) as Array<{
              id?: string
              name?: string
              enabled?: boolean
            }>
            const target = Array.isArray(channels)
              ? channels.find((c) => c.enabled && c.id)
              : undefined
            if (target?.id) {
              await ipcClient.invoke(IPC.PLUGIN_EXEC, {
                pluginId: target.id,
                action: 'send_message',
                text: pending.payloadText
              })
            }
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: target?.id
                    ? `已确认并将今日简报推送至渠道「${target.name || target.id}」。`
                    : '当前未连接已启用的外部消息渠道，今日简报已保存在当前对话中。',
                  engine: 'system',
                  playbookId: 'daily-briefing'
                })
              )
            }))
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err)
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: `推送今日简报失败（${errMsg}），简报内容已保留在当前对话中。`,
                  engine: 'system',
                  playbookId: 'daily-briefing'
                })
              )
            }))
          }
          return
        }

        set((state) => ({
          messages: appendMessage(
            state.messages,
            makeMessage({
              role: 'assistant',
              text: `已确认操作：「${pending.payloadText}」。`,
              engine: 'system'
            })
          )
        }))
      },

      confirmButlerToolAction: async (messageId, actionId) => {
        set({ isBusy: true, error: null })
        try {
          const result = (await ipcClient.invoke(IPC.LOCAL_LLM_CONFIRM_ACTION, {
            actionId
          })) as ButlerActionConfirmResult
          set((state) => ({
            isBusy: false,
            messages: state.messages.map((msg) =>
              msg.id === messageId
                ? {
                    ...msg,
                    pendingActionStatus: result.ok ? 'confirmed' : 'rejected',
                    pendingActionResultText: result.text,
                    ...(result.ok && result.undoPatch
                      ? { pendingActionUndoPatch: result.undoPatch }
                      : {})
                  }
                : msg
            )
          }))
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
        }
      },

      rejectButlerToolAction: async (messageId, actionId) => {
        set({ isBusy: true, error: null })
        try {
          const result = (await ipcClient.invoke(IPC.LOCAL_LLM_REJECT_ACTION, {
            actionId
          })) as ButlerActionConfirmResult
          set((state) => ({
            isBusy: false,
            messages: state.messages.map((msg) =>
              msg.id === messageId
                ? {
                    ...msg,
                    pendingActionStatus: 'rejected',
                    pendingActionResultText: result.text
                  }
                : msg
            )
          }))
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err), isBusy: false })
        }
      },

      undoButlerSettingsPatch: async (messageId, undoPatch) => {
        try {
          useSettingsStore.getState().updateSettings(undoPatch as never)
          if (typeof undoPatch.language === 'string' && i18n.language !== undoPatch.language) {
            await i18n.changeLanguage(undoPatch.language)
          }
          set((state) => ({
            messages: state.messages.map((msg) =>
              msg.id === messageId
                ? {
                    ...msg,
                    pendingActionStatus: 'undone',
                    pendingActionUndoPatch: undefined,
                    pendingActionResultText: '已撤销，配置已恢复至变更前状态。'
                  }
                : msg
            )
          }))
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) })
        }
      },

      updateMessageConfigDraft: (messageId, nextDraft) => {
        set((state) => ({
          messages: state.messages.map((msg) =>
            msg.id === messageId ? { ...msg, configDraft: nextDraft } : msg
          )
        }))
      },

      clearActiveDraftId: (draftId) => {
        set((state) =>
          !draftId || state.activeDraftId === draftId ? { activeDraftId: null } : state
        )
      },

      popOutDetachedWindow: () => {
        try {
          const url = new URL(window.location.href)
          url.searchParams.set('appView', 'ola-ai')
          window.open(url.toString(), 'ola-ai-butler', 'width=460,height=720')
        } catch {
          // ignore if popup blocked
        }
      }
    }),
    {
      name: OLA_AI_BUTLER_STORAGE_KEY,
      partialize: (state) => ({
        sessionKind: state.sessionKind,
        messages: state.messages.filter((m) => !m.streaming).slice(-MAX_PERSISTED_MESSAGES)
      })
    }
  )
)
