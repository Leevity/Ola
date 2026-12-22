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
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import {
  redactBriefingSecrets,
  SYSTEM_BUTLER_SESSION_KIND,
  type HardwareProbeResult,
  type LocalLlmHubBindManifest,
  type LocalLlmStatusSnapshot,
  type LocalModelDownloadProgress,
  type LocalModelListItem,
  type LocalRoutingDecision,
  type SystemButlerPlaybookId
} from '../../../shared/local-llm/contracts'
import { detectHighRiskButlerIntent } from '../../../shared/local-llm/system-butler'

const MAX_PERSISTED_MESSAGES = 100
export const OLA_AI_BUTLER_STORAGE_KEY = 'ola-ai-system-butler-session'

export interface OlaAIButlerMessage {
  id: string
  sessionKind: typeof SYSTEM_BUTLER_SESSION_KIND
  role: 'user' | 'assistant' | 'system'
  text: string
  engine: 'local' | 'cloud' | 'system'
  createdAt: number
  playbookId?: SystemButlerPlaybookId
  riskReason?: string | null
  escalated?: boolean
  routingReason?: string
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
  activeTab: 'chat' | 'models'
  sessionKind: typeof SYSTEM_BUTLER_SESSION_KIND
  messages: OlaAIButlerMessage[]
  hardware: HardwareProbeResult | null
  models: LocalModelListItem[]
  status: LocalLlmStatusSnapshot | null
  downloadProgress: LocalModelDownloadProgress | null
  mcpServers: OlaAIMcpSummary[]
  pendingConfirmation: OlaAIPendingConfirmation | null
  isBusy: boolean
  error: string | null
  listenersInitialized: boolean

  setOpen: (open: boolean) => void
  toggleOpen: () => void
  setActiveTab: (tab: 'chat' | 'models') => void
  clearError: () => void
  clearMessages: () => void
  initListeners: () => void
  refreshAll: () => Promise<void>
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
  refreshMcpStatus: () => Promise<OlaAIMcpSummary[]>
  sendPrompt: (text: string) => Promise<void>
  escalateMessageToCloud: (messageId: string) => Promise<void>
  runPlaybook: (playbookId: SystemButlerPlaybookId) => Promise<void>
  scheduleDailyBriefingCron: (cronExpr?: string) => Promise<void>
  confirmPendingAction: (approved: boolean) => Promise<void>
  popOutDetachedWindow: () => void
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
      status: null,
      downloadProgress: null,
      mcpServers: [],
      pendingConfirmation: null,
      isBusy: false,
      error: null,
      listenersInitialized: false,

      setOpen: (open) => set({ isOpen: open }),
      toggleOpen: () => set((state) => ({ isOpen: !state.isOpen })),
      setActiveTab: (tab) => set({ activeTab: tab }),
      clearError: () => set({ error: null }),
      clearMessages: () => set({ messages: [], pendingConfirmation: null }),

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
      },

      refreshAll: async () => {
        try {
          const [hardware, models, status] = await Promise.all([
            ipcClient.invoke(IPC.LOCAL_LLM_PROBE_HARDWARE) as Promise<HardwareProbeResult>,
            ipcClient.invoke(IPC.LOCAL_LLM_LIST_MODELS) as Promise<LocalModelListItem[]>,
            ipcClient.invoke(IPC.LOCAL_LLM_STATUS) as Promise<LocalLlmStatusSnapshot>
          ])
          set({ hardware, models, status, downloadProgress: status.download, error: null })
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
        try {
          const activeStatus = get().status
          if (activeStatus?.engineState === 'running') {
            const localResult = (await ipcClient.invoke(IPC.LOCAL_LLM_INFER, {
              prompt: text
            })) as LocalInferIpcResult

            if (localResult.decision.outcome === 'ask_user') {
              const reason =
                typeof localResult.decision.toolArgs?.reason === 'string'
                  ? localResult.decision.toolArgs.reason
                  : 'local_safety_gate'
              set((state) => ({
                pendingConfirmation: {
                  id: `confirm-local-${Date.now()}`,
                  kind: 'high_risk_action',
                  title: `Safety Gate: ${reason}`,
                  summary: 'Local model requested explicit human confirmation before executing.',
                  payloadText: text,
                  createdAt: Date.now()
                },
                messages: appendMessage(
                  state.messages,
                  makeMessage({
                    role: 'assistant',
                    text:
                      localResult.text ||
                      `Local model requested confirmation (${reason}). Please approve or deny below.`,
                    engine: 'local',
                    riskReason: reason,
                    routingReason: localResult.decision.reason
                  })
                )
              }))
              return
            }

            if (localResult.engine === 'local' && localResult.decision.outcome === 'acted') {
              set((state) => ({
                messages: appendMessage(
                  state.messages,
                  makeMessage({
                    role: 'assistant',
                    text:
                      localResult.text ||
                      `Matched local tool: ${localResult.decision.toolName ?? 'direct'}`,
                    engine: 'local',
                    routingReason: localResult.decision.reason
                  })
                )
              }))
              return
            }

            // Local model escalated (`unknown`, low confidence, invalid JSON, timeout) -> real cloud call.
            const cloudResult = (await ipcClient.invoke(IPC.LOCAL_LLM_CLOUD_ESCALATE, {
              prompt: text
            })) as CloudEscalateIpcResult
            if (cloudResult.ok && cloudResult.text) {
              set((state) => ({
                messages: appendMessage(
                  state.messages,
                  makeMessage({
                    role: 'assistant',
                    text: cloudResult.text ?? '',
                    engine: 'cloud',
                    escalated: true,
                    routingReason: localResult.decision.reason
                  })
                )
              }))
            } else {
              set({
                error: cloudResult.error ?? 'Cloud escalation failed.'
              })
              set((state) => ({
                messages: appendMessage(
                  state.messages,
                  makeMessage({
                    role: 'assistant',
                    text: `Local model escalated (${localResult.decision.reason}), but cloud call failed: ${cloudResult.error ?? 'unknown error'}`,
                    engine: 'cloud',
                    escalated: true,
                    routingReason: localResult.decision.reason
                  })
                )
              }))
            }
            return
          }

          // Local engine is not running -> route directly to configured cloud provider.
          const cloudResult = (await ipcClient.invoke(IPC.LOCAL_LLM_CLOUD_ESCALATE, {
            prompt: text
          })) as CloudEscalateIpcResult
          if (cloudResult.ok && cloudResult.text) {
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: cloudResult.text ?? '',
                  engine: 'cloud',
                  escalated: true,
                  routingReason: 'local_model_not_running'
                })
              )
            }))
          } else {
            const errMsg = cloudResult.error ?? 'No local or cloud model is currently available.'
            set({ error: errMsg })
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: errMsg,
                  engine: 'cloud',
                  escalated: true,
                  routingReason: 'local_model_not_running'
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
                  text: cloudResult.text ?? '',
                  engine: 'cloud',
                  escalated: true,
                  routingReason: 'manual_escalation'
                })
              )
            }))
          } else {
            const errMsg = cloudResult.error ?? 'Cloud escalation failed.'
            set({ error: errMsg })
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: errMsg,
                  engine: 'cloud',
                  escalated: true,
                  routingReason: 'manual_escalation'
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
        set({ isBusy: true, error: null })
        try {
          if (playbookId === 'onboarding-check') {
            await get().refreshAll()
            const servers = await get().refreshMcpStatus()
            const hw = get().hardware
            const st = get().status
            const report = [
              'Environment Check Report:',
              hw
                ? `- Hardware: ${hw.totalRamGB} GB RAM, ${hw.availableDiskGB} GB free disk -> Recommended: ${hw.recommendedTier.toUpperCase()} (${hw.recommendedModelId})`
                : '- Hardware: unavailable',
              st
                ? `- Local engine: ${st.engineState} (binary: ${st.binaryAvailable ? 'found' : 'not found'}, active model: ${st.activeModelId ?? 'none'})`
                : '- Local engine: unavailable',
              `- MCP integrations: ${servers.length} configured (${servers.filter((s) => s.status === 'connected').length} connected)`
            ].join('\n')
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({ role: 'assistant', text: report, engine: 'system', playbookId })
              )
            }))
            return
          }

          if (playbookId === 'mcp-diagnostics') {
            const servers = await get().refreshMcpStatus()
            const disconnected = servers.filter((s) => s.status !== 'connected')
            const lines =
              servers.length === 0
                ? ['MCP Diagnostics: No MCP servers configured yet.']
                : [
                    `MCP Diagnostics (${servers.length - disconnected.length}/${servers.length} connected):`,
                    ...servers.map(
                      (s) => `- ${s.name}: ${s.status}${s.error ? ` (${s.error})` : ''}`
                    )
                  ]
            set((state) => ({
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: lines.join('\n'),
                  engine: 'system',
                  playbookId
                })
              )
            }))
            return
          }

          if (playbookId === 'daily-briefing') {
            const servers = await get().refreshMcpStatus()
            const st = get().status
            const rawDraft = [
              `Daily Briefing (${new Date().toISOString().slice(0, 10)})`,
              `- Connected MCP apps: ${servers.filter((s) => s.status === 'connected').length}/${servers.length}`,
              `- Local LLM engine: ${st?.engineState ?? 'stopped'}${st?.activeModelId ? ` (${st.activeModelId})` : ''}`,
              '- Highlights: Review pending tasks, diagnostics, and scheduled automations.'
            ].join('\n')
            const safeDraft = redactBriefingSecrets(rawDraft)
            set((state) => ({
              pendingConfirmation: {
                id: `briefing-${Date.now()}`,
                kind: 'briefing_send',
                title: 'Confirm Daily Briefing Delivery',
                summary:
                  'Secrets have been redacted. Approve to send via configured messaging channels.',
                payloadText: safeDraft,
                createdAt: Date.now()
              },
              messages: appendMessage(
                state.messages,
                makeMessage({
                  role: 'assistant',
                  text: `${safeDraft}\n\n[Waiting for explicit ask_user confirmation before sending.]`,
                  engine: st?.engineState === 'running' ? 'local' : 'system',
                  playbookId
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
                text: `Scheduled daily briefing task (${cronExpr}). Delivery will always require manual confirmation.`,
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
                text: `Cancelled: ${pending.title}`,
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
                    ? `Approved and dispatched daily briefing to channel ${target.id}.`
                    : 'Approved. No active external channel is connected yet; briefing remains saved in this dialog.',
                  engine: 'system',
                  playbookId: 'daily-briefing'
                })
              )
            }))
          } catch (err) {
            set({ error: err instanceof Error ? err.message : String(err) })
          }
          return
        }

        set((state) => ({
          messages: appendMessage(
            state.messages,
            makeMessage({
              role: 'assistant',
              text: `User confirmed action: "${pending.payloadText}". Ready to execute via host-authorized tools.`,
              engine: 'system'
            })
          )
        }))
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
        messages: state.messages.slice(-MAX_PERSISTED_MESSAGES)
      })
    }
  )
)
