import { useEffect, useState } from 'react'
import { CheckCircle2, Eye, EyeOff, KeyRound, Loader2, Sparkles, XCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { cn } from '@renderer/lib/utils'
import { useProviderStore } from '@renderer/stores/provider-store'
import type {
  ButlerConfigDraft,
  ButlerConfigDraftTestResult
} from '../../../../shared/local-llm/butler-skill-contracts'

interface OlaAIProviderDraftCardProps {
  draft: ButlerConfigDraft
  onDraftUpdated: (nextDraft: ButlerConfigDraft) => void
  onDraftClosed: (draftId: string) => void
}

function getFieldValue(draft: ButlerConfigDraft, key: string): string {
  const field = draft.fields.find((f) => f.key === key)
  return typeof field?.value === 'string' ? field.value : ''
}

export function OlaAIProviderDraftCard({
  draft,
  onDraftUpdated,
  onDraftClosed
}: OlaAIProviderDraftCardProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [displayName, setDisplayName] = useState(() => getFieldValue(draft, 'displayName'))
  const [baseUrl, setBaseUrl] = useState(() => getFieldValue(draft, 'baseUrl'))
  const [modelId, setModelId] = useState(() => getFieldValue(draft, 'modelId'))
  // API key stays strictly in ephemeral component state and is wiped immediately on save/cancel.
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [setAsDefault, setSetAsDefault] = useState(draft.setAsDefault !== false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testResult, setTestResult] = useState<ButlerConfigDraftTestResult | null>(
    draft.testResult ?? null
  )
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    setDisplayName(getFieldValue(draft, 'displayName'))
    setBaseUrl(getFieldValue(draft, 'baseUrl'))
    setModelId(getFieldValue(draft, 'modelId'))
    if (draft.testResult) setTestResult(draft.testResult)
  }, [draft.draftId, draft.updatedAt])

  const apiKeyField = draft.fields.find((f) => f.key === 'apiKey')
  const modelField = draft.fields.find((f) => f.key === 'modelId')
  const requiresApiKey = draft.requiresApiKey !== false && !apiKeyField?.configured
  const isFinished = draft.status === 'saved' || draft.status === 'cancelled'
  const autoFilledCount = draft.fields.filter((f) => f.autoFilled).length
  const missingCount = draft.fields.filter((f) => {
    if (!f.required) return false
    if (f.key === 'apiKey') return requiresApiKey && !apiKey.trim()
    if (f.key === 'displayName') return !displayName.trim()
    if (f.key === 'baseUrl') return !baseUrl.trim()
    if (f.key === 'modelId') return !modelId.trim()
    return f.missing
  }).length

  const handleTest = async (): Promise<void> => {
    setTesting(true)
    setErrorMsg(null)
    try {
      const result = (await ipcClient.invoke(IPC.LOCAL_LLM_TEST_PROVIDER_DRAFT, {
        draftId: draft.draftId,
        presetId: draft.presetId,
        providerId: draft.existingProviderId,
        protocol: draft.protocol,
        displayName: displayName.trim(),
        baseUrl: baseUrl.trim(),
        modelId: modelId.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        requiresApiKey: draft.requiresApiKey
      })) as ButlerConfigDraftTestResult
      setTestResult(result)
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    setErrorMsg(null)
    try {
      const res = (await ipcClient.invoke(IPC.LOCAL_LLM_SAVE_PROVIDER_DRAFT, {
        draftId: draft.draftId,
        presetId: draft.presetId,
        providerId: draft.existingProviderId,
        protocol: draft.protocol,
        displayName: displayName.trim(),
        baseUrl: baseUrl.trim(),
        modelId: modelId.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        setAsDefault,
        requiresApiKey: draft.requiresApiKey
      })) as { ok: boolean; message: string; maskedKeyHint?: string }
      // Clear secret immediately after submission.
      setApiKey('')
      setShowKey(false)
      if (res?.ok) {
        await useProviderStore.persist.rehydrate()
        onDraftUpdated({
          ...draft,
          status: 'saved',
          updatedAt: Date.now(),
          testResult: { ok: true, message: res.message }
        })
        onDraftClosed(draft.draftId)
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleCancel = (): void => {
    setApiKey('')
    setShowKey(false)
    onDraftUpdated({
      ...draft,
      status: 'cancelled',
      updatedAt: Date.now()
    })
    onDraftClosed(draft.draftId)
  }

  const canSave =
    !isFinished &&
    !saving &&
    displayName.trim().length > 0 &&
    baseUrl.trim().length > 0 &&
    modelId.trim().length > 0 &&
    (!requiresApiKey || apiKey.trim().length > 0)

  return (
    <div
      data-testid={`butler-provider-draft-${draft.draftId}`}
      className="rounded-xl border border-primary/25 bg-card/90 p-4 text-xs shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-foreground">
          <Sparkles className="size-4 text-primary" />
          <span>{draft.title}</span>
        </div>
        <div className="flex items-center gap-1.5 text-[10px]">
          {draft.status === 'saved' ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="size-3" />
              {t('olaAi.providerDraft.saved', { defaultValue: '已保存并启用' })}
            </span>
          ) : draft.status === 'cancelled' ? (
            <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground">
              {t('olaAi.providerDraft.cancelled', { defaultValue: '已取消' })}
            </span>
          ) : (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary">
              {t('olaAi.providerDraft.summaryBadge', {
                autoFilled: autoFilledCount,
                missing: missingCount,
                defaultValue: `已预填 ${autoFilledCount} 项 · 待补全 ${missingCount} 项`
              })}
            </span>
          )}
        </div>
      </div>

      {isFinished ? (
        <p className="mt-2.5 text-[11px] text-muted-foreground">
          {draft.testResult?.message ||
            (draft.status === 'saved'
              ? t('olaAi.providerDraft.savedHint', {
                  defaultValue: '服务商配置已生效，可在主对话模型选择器中直接使用。'
                })
              : t('olaAi.providerDraft.cancelledHint', {
                  defaultValue: '本次服务商配置已取消，未做修改。'
                }))}
        </p>
      ) : (
        <div className="mt-3 space-y-2.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {t('olaAi.providerDraft.displayName', { defaultValue: '显示名称' })}
                {draft.fields.find((f) => f.key === 'displayName')?.autoFilled ? (
                  <span className="rounded bg-muted px-1 py-0 text-[9px]">
                    {t('olaAi.providerDraft.autoFilled', { defaultValue: '已预填' })}
                  </span>
                ) : null}
              </span>
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="h-8 text-xs"
                placeholder="DeepSeek"
              />
            </label>

            <label className="space-y-1">
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {t('olaAi.providerDraft.modelId', { defaultValue: '默认模型 ID' })}
                {modelField?.autoFilled ? (
                  <span className="rounded bg-muted px-1 py-0 text-[9px]">
                    {t('olaAi.providerDraft.autoFilled', { defaultValue: '已预填' })}
                  </span>
                ) : null}
              </span>
              <Input
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                className="h-8 font-mono text-xs"
                placeholder={modelField?.placeholder || 'deepseek-chat'}
              />
              {modelField?.options && modelField.options.length > 0 ? (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {modelField.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setModelId(opt)}
                      className={cn(
                        'rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors',
                        modelId === opt
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              ) : null}
            </label>
          </div>

          <label className="block space-y-1">
            <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              {t('olaAi.providerDraft.baseUrl', { defaultValue: '接口地址 (Base URL)' })}
              {draft.fields.find((f) => f.key === 'baseUrl')?.autoFilled ? (
                <span className="rounded bg-muted px-1 py-0 text-[9px]">
                  {t('olaAi.providerDraft.autoFilled', { defaultValue: '已预填' })}
                </span>
              ) : null}
            </span>
            <Input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="h-8 font-mono text-xs"
              placeholder="https://api.deepseek.com/v1"
            />
          </label>

          <label className="block space-y-1">
            <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <KeyRound className="size-3" />
              {t('olaAi.providerDraft.apiKey', { defaultValue: 'API Key' })}
              {requiresApiKey ? (
                <span className="rounded bg-amber-500/15 px-1 py-0 text-[9px] font-medium text-amber-700 dark:text-amber-300">
                  {t('olaAi.providerDraft.required', { defaultValue: '必填 · 加密直存' })}
                </span>
              ) : apiKeyField?.configured ? (
                <span className="rounded bg-emerald-500/15 px-1 py-0 text-[9px] font-medium text-emerald-700 dark:text-emerald-300">
                  {t('olaAi.providerDraft.configuredKeep', { defaultValue: '已配置（留空保持）' })}
                </span>
              ) : (
                <span className="rounded bg-muted px-1 py-0 text-[9px]">
                  {t('olaAi.providerDraft.optional', { defaultValue: '无需 API Key' })}
                </span>
              )}
            </span>
            <div className="relative">
              <Input
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                className={cn(
                  'h-8 pr-9 font-mono text-xs',
                  requiresApiKey &&
                    !apiKey.trim() &&
                    'border-amber-500/60 focus-visible:ring-amber-500/40'
                )}
                placeholder={apiKeyField?.placeholder || 'sk-...'}
              />
              <button
                type="button"
                aria-label={showKey ? 'Hide API Key' : 'Show API Key'}
                onClick={() => setShowKey((prev) => !prev)}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
              </button>
            </div>
            <p className="text-[10px] text-muted-foreground">
              {t('olaAi.providerDraft.securityNote', {
                defaultValue:
                  'API Key 仅通过安全通道直写主进程加密凭据库，绝不进入聊天记录或本地模型上下文。'
              })}
            </p>
          </label>

          <label className="flex items-center gap-2 pt-0.5 text-[11px] text-foreground">
            <input
              type="checkbox"
              checked={setAsDefault}
              onChange={(e) => setSetAsDefault(e.target.checked)}
              className="size-3.5 rounded border-border accent-primary"
            />
            <span>
              {t('olaAi.providerDraft.setAsDefault', {
                defaultValue: '保存后设为默认对话模型'
              })}
            </span>
          </label>

          {testResult ? (
            <div
              className={cn(
                'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px]',
                testResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              )}
            >
              {testResult.ok ? (
                <CheckCircle2 className="size-3.5 shrink-0" />
              ) : (
                <XCircle className="size-3.5 shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>
          ) : null}

          {errorMsg ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={testing || saving}
              className="h-7 text-[11px]"
              onClick={handleCancel}
            >
              {t('olaAi.providerDraft.cancel', { defaultValue: '取消' })}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={testing || saving || !baseUrl.trim()}
              className="h-7 text-[11px]"
              onClick={() => void handleTest()}
            >
              {testing ? <Loader2 className="mr-1 size-3 animate-spin" /> : null}
              {t('olaAi.providerDraft.test', { defaultValue: '测试连接' })}
            </Button>
            <Button
              size="sm"
              disabled={!canSave}
              className="h-7 text-[11px]"
              onClick={() => void handleSave()}
            >
              {saving ? <Loader2 className="mr-1 size-3 animate-spin" /> : null}
              {t('olaAi.providerDraft.save', { defaultValue: '保存并启用' })}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
