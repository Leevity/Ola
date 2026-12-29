import { useEffect, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Copy,
  Play,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Terminal
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import {
  DEFAULT_LOCAL_LLM_RUNTIME_CONFIG,
  type DebugInferMode,
  type LocalLlmRuntimeConfig
} from '../../../../shared/local-llm/contracts'

const IDLE_UNLOAD_MINUTES = [0, 5, 15, 30] as const

export function OlaAIModelDebugPanel(): React.JSX.Element {
  const { t } = useTranslation('layout')
  const runtimeConfig = useOlaAIButlerStore((s) => s.runtimeConfig)
  const recentLogs = useOlaAIButlerStore((s) => s.recentLogs)
  const debugResult = useOlaAIButlerStore((s) => s.debugResult)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const loadRuntimeConfig = useOlaAIButlerStore((s) => s.loadRuntimeConfig)
  const updateRuntimeConfig = useOlaAIButlerStore((s) => s.updateRuntimeConfig)
  const refreshLogs = useOlaAIButlerStore((s) => s.refreshLogs)
  const runDebugInfer = useOlaAIButlerStore((s) => s.runDebugInfer)

  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState<LocalLlmRuntimeConfig>({
    ...DEFAULT_LOCAL_LLM_RUNTIME_CONFIG
  })
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  const [debugPrompt, setDebugPrompt] = useState('')
  const [debugMode, setDebugMode] = useState<DebugInferMode>('auto')
  const [showPromptDetails, setShowPromptDetails] = useState(false)
  const [copiedLogs, setCopiedLogs] = useState(false)

  useEffect(() => {
    if (runtimeConfig) {
      setDraft({ ...runtimeConfig })
    }
  }, [runtimeConfig])

  useEffect(() => {
    if (!expanded) return
    if (!runtimeConfig) {
      void loadRuntimeConfig()
    }
    void refreshLogs(200)
  }, [expanded, loadRuntimeConfig, refreshLogs, runtimeConfig])

  const handleSaveConfig = async (restartIfRunning: boolean): Promise<void> => {
    setSavedNotice(null)
    const ok = await updateRuntimeConfig(draft, { restartIfRunning })
    if (ok) {
      setSavedNotice(
        restartIfRunning
          ? t('olaAi.debug.savedRestarted', { defaultValue: 'Saved & restarted engine' })
          : t('olaAi.debug.saved', { defaultValue: 'Saved' })
      )
    }
  }

  const handleDryRun = async (): Promise<void> => {
    const prompt = debugPrompt.trim()
    if (!prompt) return
    await runDebugInfer({
      prompt,
      mode: debugMode,
      dryRun: true,
      overrides: {
        temperature: draft.temperature,
        topP: draft.topP,
        maxTokens: draft.maxTokens
      }
    })
    void refreshLogs(200)
  }

  const handleCopyLogs = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(recentLogs.join('\n'))
      setCopiedLogs(true)
      setTimeout(() => setCopiedLogs(false), 1500)
    } catch {
      // Clipboard may be unavailable in test environments
    }
  }

  return (
    <div
      data-testid="ola-ai-model-debug-panel"
      className="mt-3 rounded-lg border border-border/70 bg-muted/20"
    >
      <button
        type="button"
        data-testid="ola-ai-debug-panel-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[11px] font-semibold text-foreground hover:bg-muted/40"
      >
        <span className="flex items-center gap-1.5">
          <SlidersHorizontal className="size-3.5 text-primary" />
          {t('olaAi.debug.title', { defaultValue: 'Advanced Config & Inference Debug' })}
        </span>
        {expanded ? (
          <ChevronDown className="size-3.5 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-3.5 text-muted-foreground" />
        )}
      </button>

      {expanded ? (
        <div className="space-y-3 border-t border-border/60 p-3 text-[11px]">
          <div className="space-y-2">
            <div className="font-medium text-foreground">
              {t('olaAi.debug.launchSection', { defaultValue: 'Startup & Isolation' })}
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <label className="flex items-center gap-1.5 text-foreground/90">
                <input
                  type="checkbox"
                  checked={draft.autoStartOnLaunch}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, autoStartOnLaunch: e.target.checked }))
                  }
                  className="size-3 accent-primary"
                />
                <span>
                  {t('olaAi.debug.autoStart', { defaultValue: 'Auto-start on App launch' })}
                </span>
              </label>
              <label className="flex items-center gap-1.5 text-foreground/90">
                <input
                  type="checkbox"
                  data-testid="ola-ai-strict-local-toggle"
                  checked={draft.strictLocalOnly}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, strictLocalOnly: e.target.checked }))
                  }
                  className="size-3 accent-primary"
                />
                <span>
                  {t('olaAi.debug.strictLocalOnly', {
                    defaultValue: 'Strict local-only (block cloud fallback)'
                  })}
                </span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.idleUnload', { defaultValue: 'Idle unload' })}
                </span>
                <select
                  value={draft.idleUnloadMs}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      idleUnloadMs: Number.parseInt(e.target.value, 10)
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                >
                  {IDLE_UNLOAD_MINUTES.map((mins) => (
                    <option key={mins} value={mins * 60 * 1000}>
                      {mins === 0
                        ? t('olaAi.debug.idleNever', { defaultValue: '常驻不卸载 (0)' })
                        : t('olaAi.debug.idleMinutes', {
                            count: mins,
                            defaultValue: `${mins} 分钟`
                          })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.ctxSize', { defaultValue: 'ctxSize (1024–32768)' })}
                </span>
                <input
                  type="number"
                  min={1024}
                  max={32768}
                  step={512}
                  value={draft.ctxSize}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      ctxSize: Number.parseInt(e.target.value, 10) || 4096
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.gpuLayers', { defaultValue: 'gpuLayers (-1=auto, 0=CPU)' })}
                </span>
                <input
                  type="number"
                  min={-1}
                  max={999}
                  value={draft.gpuLayers}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      gpuLayers: Number.parseInt(e.target.value, 10)
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.threads', { defaultValue: 'threads (0=auto)' })}
                </span>
                <input
                  type="number"
                  min={0}
                  max={128}
                  value={draft.threads}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      threads: Number.parseInt(e.target.value, 10) || 0
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </label>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.temperature', { defaultValue: 'temperature' })}
                </span>
                <input
                  type="number"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={draft.temperature}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      temperature: Number.parseFloat(e.target.value) || 0
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.topP', { defaultValue: 'topP' })}
                </span>
                <input
                  type="number"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  value={draft.topP}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      topP: Number.parseFloat(e.target.value) || 0.9
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </label>
              <label className="space-y-0.5">
                <span className="text-[10px] text-muted-foreground">
                  {t('olaAi.debug.maxTokens', { defaultValue: 'maxTokens' })}
                </span>
                <input
                  type="number"
                  min={64}
                  max={4096}
                  step={64}
                  value={draft.maxTokens}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      maxTokens: Number.parseInt(e.target.value, 10) || 512
                    }))
                  }
                  className="w-full rounded border border-border bg-background px-2 py-1 text-[11px]"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                {savedNotice ?? ''}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isBusy}
                  className="h-6 px-2 text-[11px]"
                  onClick={() => void handleSaveConfig(false)}
                >
                  <Save className="mr-1 size-3" />
                  {t('olaAi.debug.saveOnly', { defaultValue: 'Save' })}
                </Button>
                <Button
                  size="sm"
                  disabled={isBusy}
                  data-testid="ola-ai-save-restart-btn"
                  className="h-6 px-2.5 text-[11px]"
                  onClick={() => void handleSaveConfig(true)}
                >
                  <RefreshCw className="mr-1 size-3" />
                  {t('olaAi.debug.saveAndRestart', { defaultValue: 'Save & Restart Engine' })}
                </Button>
              </div>
            </div>
          </div>

          <div className="space-y-2 border-t border-border/60 pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">
                {t('olaAi.debug.dryRunSection', { defaultValue: 'Interactive Dry-Run' })}
              </span>
              <div className="inline-flex rounded border border-border/70 bg-background p-0.5 text-[10px]">
                {(['auto', 'skill', 'chat'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDebugMode(m)}
                    className={
                      debugMode === m
                        ? 'rounded bg-primary px-1.5 py-0.5 text-primary-foreground'
                        : 'px-1.5 py-0.5 text-muted-foreground hover:text-foreground'
                    }
                  >
                    {m === 'auto'
                      ? t('olaAi.debug.modeAuto', { defaultValue: 'Auto' })
                      : m === 'skill'
                        ? t('olaAi.debug.modeSkill', { defaultValue: 'Skill' })
                        : t('olaAi.debug.modeChat', { defaultValue: 'Chat' })}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={debugPrompt}
                onChange={(e) => setDebugPrompt(e.target.value)}
                placeholder={t('olaAi.debug.promptPlaceholder', {
                  defaultValue: 'Enter a test prompt (write tools are never executed in dry-run)…'
                })}
                className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-[11px]"
              />
              <Button
                size="sm"
                disabled={isBusy || !debugPrompt.trim()}
                data-testid="ola-ai-dry-run-btn"
                className="h-7 shrink-0 px-2.5 text-[11px]"
                onClick={() => void handleDryRun()}
              >
                <Play className="mr-1 size-3" />
                {t('olaAi.debug.dryRunBtn', { defaultValue: 'Dry-Run' })}
              </Button>
            </div>

            {debugResult ? (
              <div
                data-testid="ola-ai-debug-result"
                className="space-y-1.5 rounded border border-border/70 bg-background p-2 text-[10px]"
              >
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  <span>
                    {t('olaAi.debug.modelLabel', { defaultValue: 'Model' })}:{' '}
                    <strong className="text-foreground">
                      {debugResult.engineModelId ?? t('olaAi.debug.none', { defaultValue: 'none' })}
                    </strong>
                  </span>
                  <span>
                    {t('olaAi.debug.profileLabel', { defaultValue: 'Profile' })}:{' '}
                    <strong className="text-foreground">{debugResult.modelProfile ?? '-'}</strong>
                  </span>
                  <span>TTFT: {debugResult.ttftMs}ms</span>
                  <span>Total: {debugResult.totalMs}ms</span>
                  {debugResult.tokensPerSec !== null ? (
                    <span>{debugResult.tokensPerSec} tok/s</span>
                  ) : null}
                </div>

                {debugResult.error ? (
                  <div className="text-destructive">{debugResult.error}</div>
                ) : null}

                {debugResult.matchedSkills.length > 0 ? (
                  <div>
                    <span className="font-medium text-foreground">
                      {t('olaAi.debug.matchedSkills', { defaultValue: 'Matched Skills' })}:{' '}
                    </span>
                    {debugResult.matchedSkills.map((s) => `${s.id} (${s.score})`).join(', ')}
                  </div>
                ) : null}

                <div>
                  <div className="font-medium text-foreground">
                    {t('olaAi.debug.rawOutput', { defaultValue: 'Raw Model Output' })}
                  </div>
                  <pre className="mt-0.5 max-h-28 overflow-auto whitespace-pre-wrap rounded bg-muted/50 p-1.5 font-mono text-[10px]">
                    {debugResult.rawModelOutput ||
                      t('olaAi.debug.empty', { defaultValue: '(empty)' })}
                  </pre>
                </div>

                {debugResult.parsedToolCall ? (
                  <div>
                    <div className="font-medium text-foreground">
                      {t('olaAi.debug.parsedToolCall', {
                        defaultValue: 'Parsed Tool Call (Dry-Run)'
                      })}
                    </div>
                    <pre className="mt-0.5 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-muted/50 p-1.5 font-mono text-[10px]">
                      {JSON.stringify(debugResult.parsedToolCall, null, 2)}
                    </pre>
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={() => setShowPromptDetails((v) => !v)}
                  className="text-[10px] text-primary hover:underline"
                >
                  {showPromptDetails
                    ? t('olaAi.debug.hidePrompt', {
                        defaultValue: 'Hide assembled System Prompt'
                      })
                    : t('olaAi.debug.showPrompt', {
                        defaultValue: 'Show assembled System Prompt'
                      })}
                </button>
                {showPromptDetails ? (
                  <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded bg-muted/50 p-1.5 font-mono text-[10px]">
                    {debugResult.assembledSystemPrompt}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="space-y-1.5 border-t border-border/60 pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 font-medium text-foreground">
                <Terminal className="size-3 text-muted-foreground" />
                {t('olaAi.debug.logsTitle', { defaultValue: 'Engine Logs (Redacted)' })}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[10px]"
                  onClick={() => void refreshLogs(200)}
                >
                  <RefreshCw className="mr-1 size-3" />
                  {t('olaAi.debug.refreshLogs', { defaultValue: 'Refresh' })}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[10px]"
                  onClick={() => void handleCopyLogs()}
                >
                  <Copy className="mr-1 size-3" />
                  {copiedLogs
                    ? t('olaAi.debug.copied', { defaultValue: 'Copied' })
                    : t('olaAi.debug.copyLogs', { defaultValue: 'Copy' })}
                </Button>
              </div>
            </div>
            <pre
              data-testid="ola-ai-debug-logs"
              className="max-h-32 overflow-auto whitespace-pre-wrap rounded border border-border/60 bg-background p-2 font-mono text-[10px] text-muted-foreground"
            >
              {recentLogs.length > 0
                ? recentLogs.join('\n')
                : t('olaAi.debug.noLogs', { defaultValue: '(no llama-server logs yet)' })}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  )
}
