import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  ChevronDown,
  Cloud,
  Cpu,
  MessageSquare,
  Settings2,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { cn } from '@renderer/lib/utils'
import { useOlaAIButlerStore } from '@renderer/stores/ola-ai-butler-store'
import { formatOlaAiError } from './format-error'
import { OlaAIChatPane } from './OlaAIChatPane'
import { OlaAIModelDrawer } from './OlaAIModelDrawer'
import { OlaAISkillsDrawer } from './OlaAISkillsDrawer'

interface OlaAIModalProps {
  standalone?: boolean
}

export function OlaAIModal({ standalone = false }: OlaAIModalProps = {}): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const isOpen = useOlaAIButlerStore((s) => s.isOpen)
  const activeTab = useOlaAIButlerStore((s) => s.activeTab)
  const skills = useOlaAIButlerStore((s) => s.skills)
  const models = useOlaAIButlerStore((s) => s.models)
  const cloudModels = useOlaAIButlerStore((s) => s.cloudModels)
  const status = useOlaAIButlerStore((s) => s.status)
  const runtimeConfig = useOlaAIButlerStore((s) => s.runtimeConfig)
  const error = useOlaAIButlerStore((s) => s.error)
  const isBusy = useOlaAIButlerStore((s) => s.isBusy)
  const setOpen = useOlaAIButlerStore((s) => s.setOpen)
  const toggleOpen = useOlaAIButlerStore((s) => s.toggleOpen)
  const setActiveTab = useOlaAIButlerStore((s) => s.setActiveTab)
  const clearError = useOlaAIButlerStore((s) => s.clearError)
  const initListeners = useOlaAIButlerStore((s) => s.initListeners)
  const refreshAll = useOlaAIButlerStore((s) => s.refreshAll)
  const selectButlerModel = useOlaAIButlerStore((s) => s.selectButlerModel)

  useEffect(() => {
    initListeners()
    if (standalone) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        toggleOpen()
        return
      }
      if (event.key === 'Escape' && useOlaAIButlerStore.getState().isOpen) {
        event.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [initListeners, setOpen, standalone, toggleOpen])

  useEffect(() => {
    if (standalone || isOpen) {
      void refreshAll()
    }
  }, [isOpen, refreshAll, standalone])

  useEffect(() => {
    if (!modelMenuOpen) return
    const handleClickOutside = (event: MouseEvent): void => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(event.target as Node)) {
        setModelMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [modelMenuOpen])

  if ((!standalone && !isOpen) || typeof document === 'undefined') return null

  const enabledSkillCount = skills.filter((skill) => skill.enabled).length
  const installedModels = models.filter((m) => m.installed)
  const enabledCloudRefs = runtimeConfig?.enabledCloudModels ?? []
  const checkedCloudModels = enabledCloudRefs
    .map((ref) =>
      cloudModels.find((cm) => cm.providerId === ref.providerId && cm.modelId === ref.modelId)
    )
    .filter((cm): cm is NonNullable<typeof cm> => Boolean(cm))
  const activeButlerModel = runtimeConfig?.activeButlerModel
  const isCloudSelected =
    activeButlerModel?.kind === 'cloud' &&
    Boolean(activeButlerModel.providerId) &&
    Boolean(activeButlerModel.modelId)
  const activeModelName = isCloudSelected
    ? activeButlerModel?.label || activeButlerModel?.modelId || '云端模型'
    : status?.activeModelDisplayName ||
      installedModels.find((m) => m.active)?.displayName ||
      status?.activeModelId ||
      t('olaAi.engine.unconfigured', { defaultValue: '未选择模型' })

  const statusDotClass = isCloudSelected
    ? 'bg-sky-500'
    : status?.engineState === 'running'
      ? 'bg-emerald-500'
      : status?.engineState === 'starting'
        ? 'bg-amber-500 animate-pulse'
        : status?.engineState === 'error'
          ? 'bg-rose-500'
          : 'bg-muted-foreground/50'

  const dialog = (
    <div
      role="dialog"
      aria-modal={!standalone}
      aria-label={t('olaAi.title', { defaultValue: 'Ola Core' })}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        'flex flex-col overflow-hidden bg-background text-foreground',
        standalone
          ? 'h-screen w-screen'
          : 'h-[min(700px,84vh)] w-[min(860px,90vw)] rounded-2xl border border-border/80 shadow-2xl'
      )}
    >
      <header className="border-b border-border/70 bg-muted/25">
        <div className="relative flex items-center justify-center px-4 pt-3 pb-2">
          <div className="flex items-center gap-2">
            <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <ShieldCheck className="size-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-foreground">
              {t('olaAi.title', { defaultValue: '小欧助理' })}
            </span>
          </div>

          {!standalone ? (
            <Button
              size="icon"
              variant="ghost"
              className="absolute right-3 top-2.5 size-7"
              onClick={() => setOpen(false)}
              title={t('olaAi.close', { defaultValue: '关闭' })}
            >
              <X className="size-3.5" />
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-2.5">
          <div className="relative" ref={modelMenuRef}>
            <button
              type="button"
              disabled={isBusy}
              data-testid="ola-ai-model-switcher"
              onClick={() => setModelMenuOpen((open) => !open)}
              className="inline-flex h-7 max-w-[280px] items-center gap-1.5 rounded-lg border border-border/80 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-muted/40 disabled:opacity-50"
              title={t('olaAi.engine.switchToModels', { defaultValue: '切换模型' })}
            >
              {isCloudSelected ? (
                <Cloud className="size-3.5 shrink-0 text-sky-500" />
              ) : (
                <span className={cn('size-2 shrink-0 rounded-full', statusDotClass)} />
              )}
              <span className="truncate">{activeModelName}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            </button>

            {modelMenuOpen ? (
              <div className="absolute left-0 top-full z-20 mt-1.5 w-72 rounded-xl border border-border bg-popover p-1.5 shadow-lg">
                <div className="max-h-72 space-y-2 overflow-y-auto">
                  <div>
                    <div className="flex items-center gap-1.5 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                      <Cpu className="size-3" />
                      <span>{t('olaAi.models.localGroup', { defaultValue: '本地模型' })}</span>
                    </div>
                    {installedModels.length > 0 ? (
                      <div className="space-y-0.5">
                        {installedModels.map((model) => {
                          const isCurrent =
                            !isCloudSelected && (model.active || model.id === status?.activeModelId)
                          return (
                            <button
                              key={model.id}
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setModelMenuOpen(false)
                                void selectButlerModel({
                                  kind: 'local',
                                  modelId: model.id,
                                  label: model.displayName
                                })
                              }}
                              className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted',
                                isCurrent
                                  ? 'bg-primary/5 font-medium text-foreground'
                                  : 'text-popover-foreground'
                              )}
                            >
                              <div className="min-w-0">
                                <div className="truncate">{model.displayName}</div>
                                <div className="truncate text-[10px] text-muted-foreground">
                                  {model.quant} · ctx {model.contextLength}
                                </div>
                              </div>
                              {isCurrent ? (
                                <Check className="size-3.5 shrink-0 text-primary" />
                              ) : null}
                            </button>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
                        {t('olaAi.models.noneInstalled', { defaultValue: '尚未安装本地模型' })}
                      </div>
                    )}
                  </div>

                  <div className="border-t border-border/60 pt-1.5">
                    <div className="flex items-center gap-1.5 px-2 py-1 text-[10px] font-medium text-muted-foreground">
                      <Cloud className="size-3 text-sky-500" />
                      <span>{t('olaAi.models.cloudGroup', { defaultValue: '云端模型' })}</span>
                    </div>
                    {checkedCloudModels.length > 0 ? (
                      <div className="space-y-0.5">
                        {checkedCloudModels.map((cm) => {
                          const isCurrent =
                            isCloudSelected &&
                            activeButlerModel?.providerId === cm.providerId &&
                            activeButlerModel?.modelId === cm.modelId
                          return (
                            <button
                              key={`${cm.providerId}::${cm.modelId}`}
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setModelMenuOpen(false)
                                void selectButlerModel({
                                  kind: 'cloud',
                                  providerId: cm.providerId,
                                  modelId: cm.modelId,
                                  label: `${cm.providerName} / ${cm.modelId}`
                                })
                              }}
                              className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted',
                                isCurrent
                                  ? 'bg-sky-500/10 font-medium text-foreground'
                                  : 'text-popover-foreground'
                              )}
                            >
                              <div className="min-w-0">
                                <div className="truncate">{cm.modelId}</div>
                                <div className="truncate text-[10px] text-muted-foreground">
                                  {cm.providerName} · {cm.protocol}
                                </div>
                              </div>
                              {isCurrent ? (
                                <Check className="size-3.5 shrink-0 text-sky-500" />
                              ) : null}
                            </button>
                          )
                        })}
                      </div>
                    ) : (
                      <div className="px-2 py-1.5 text-[11px] text-muted-foreground">
                        {t('olaAi.models.noneCloudChecked', {
                          defaultValue: '请在「模型管理」中勾选可用的云端模型'
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-1 border-t border-border/60 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setModelMenuOpen(false)
                      setActiveTab('models')
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Settings2 className="size-3.5 shrink-0" />
                    <span>
                      {t('olaAi.models.manageMore', {
                        defaultValue: '前往模型管理配置本地 / 云端模型…'
                      })}
                    </span>
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <div className="inline-flex items-center rounded-lg border border-border/70 bg-muted/60 p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
                activeTab === 'chat'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <MessageSquare className="size-3.5" />
              {t('olaAi.tabs.chat', { defaultValue: '智能对话' })}
            </button>
            <button
              type="button"
              data-testid="ola-ai-tab-skills"
              onClick={() => setActiveTab('skills')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
                activeTab === 'skills'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Sparkles className="size-3.5" />
              <span>{t('olaAi.tabs.skills', { defaultValue: '能力中心' })}</span>
              {skills.length > 0 ? (
                <span className="rounded-full bg-primary/10 px-1.5 py-0 text-[10px] font-semibold text-primary">
                  {enabledSkillCount}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('models')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors',
                activeTab === 'models'
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Cpu className="size-3.5" />
              {t('olaAi.tabs.models', { defaultValue: '模型管理' })}
            </button>
          </div>
        </div>
      </header>

      {error && activeTab !== 'models' ? (
        <div className="flex items-center justify-between gap-2 bg-destructive/10 px-4 py-1.5 text-xs text-destructive">
          <span className="truncate">{formatOlaAiError(error, t)}</span>
          <button type="button" onClick={clearError} className="shrink-0 hover:underline">
            {t('olaAi.dismiss', { defaultValue: 'Dismiss' })}
          </button>
        </div>
      ) : null}

      {activeTab === 'chat' ? (
        <OlaAIChatPane />
      ) : activeTab === 'skills' ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <OlaAISkillsDrawer />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <OlaAIModelDrawer />
        </div>
      )}
    </div>
  )

  if (standalone) return dialog

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={() => setOpen(false)}
    >
      {dialog}
    </div>,
    document.body
  )
}
