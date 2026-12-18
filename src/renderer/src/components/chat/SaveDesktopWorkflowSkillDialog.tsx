import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Loader2, Plus, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  DESKTOP_WORKFLOW_FILENAME,
  isValidDesktopSkillName
} from '../../../../shared/desktop-workflow-skill'
import type { DesktopExecutionTrace } from './desktop-replay-trace'
import {
  type DesktopWorkflowDraft,
  buildDesktopWorkflowDraft,
  invokeDesktopWorkflowRefiner,
  rebuildDraftFromBlueprint
} from '@renderer/lib/desktop-workflow/crystallize-desktop-workflow'
import { useSkillsStore } from '@renderer/stores/skills-store'
import { useUIStore } from '@renderer/stores/ui-store'

interface SaveDesktopWorkflowSkillDialogProps {
  open: boolean
  onClose: () => void
  trace: DesktopExecutionTrace
  userPrompt?: string
  assistantSummary?: string
}

export function SaveDesktopWorkflowSkillDialog({
  open,
  onClose,
  trace,
  userPrompt,
  assistantSummary
}: SaveDesktopWorkflowSkillDialogProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const existingSkills = useSkillsStore((s) => s.skills)
  const createSkill = useSkillsStore((s) => s.createSkill)

  const initialDraft = useMemo(
    () => buildDesktopWorkflowDraft(trace, { userPrompt, assistantSummary }),
    [trace, userPrompt, assistantSummary]
  )

  const [draft, setDraft] = useState<DesktopWorkflowDraft>(initialDraft)
  const [name, setName] = useState(initialDraft.blueprint.name)
  const [description, setDescription] = useState(initialDraft.blueprint.description)
  const [showRawMd, setShowRawMd] = useState(false)
  const [customMd, setCustomMd] = useState<string | null>(null)
  const [overwrite, setOverwrite] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refining, setRefining] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setDraft(initialDraft)
    setName(initialDraft.blueprint.name)
    setDescription(initialDraft.blueprint.description)
    setCustomMd(null)
    setShowRawMd(false)
    setOverwrite(false)
    setRefining(false)
    setError(null)
  }, [open, initialDraft])

  if (!open) return null

  const nameValid = isValidDesktopSkillName(name)
  const nameExists = existingSkills.some((s) => s.name === name)
  const currentDraft = rebuildDraftFromBlueprint({
    ...draft.blueprint,
    name: nameValid ? name : draft.blueprint.name,
    description
  })
  const effectiveSkillMd = customMd ?? currentDraft.skillMd

  const handleAddParam = (): void => {
    const idx = draft.blueprint.parameters.length + 1
    setDraft((prev) => ({
      ...prev,
      blueprint: {
        ...prev.blueprint,
        parameters: [
          ...prev.blueprint.parameters,
          {
            key: `param_${idx}`,
            label: `参数 ${idx}`,
            example: '',
            description: ''
          }
        ]
      }
    }))
    setCustomMd(null)
  }

  const handleUpdateParam = (
    index: number,
    patch: Partial<{ key: string; label: string; example: string; description: string }>
  ): void => {
    setDraft((prev) => ({
      ...prev,
      blueprint: {
        ...prev.blueprint,
        parameters: prev.blueprint.parameters.map((param, idx) =>
          idx === index ? { ...param, ...patch } : param
        )
      }
    }))
    setCustomMd(null)
  }

  const handleRemoveParam = (index: number): void => {
    setDraft((prev) => ({
      ...prev,
      blueprint: {
        ...prev.blueprint,
        parameters: prev.blueprint.parameters.filter((_, idx) => idx !== index)
      }
    }))
    setCustomMd(null)
  }

  const handleAiRefine = async (): Promise<void> => {
    if (refining) return
    setRefining(true)
    setError(null)
    try {
      const result = await invokeDesktopWorkflowRefiner(currentDraft, trace, userPrompt)
      if (result.refined) {
        setDraft(result.draft)
        setName(result.draft.blueprint.name)
        setDescription(result.draft.blueprint.description)
        setCustomMd(null)
        toast.success(
          t('desktopReplay.aiRefineSuccess', {
            defaultValue: 'AI generalized the workflow steps and parameters'
          })
        )
      } else {
        toast.info(
          result.note ??
            t('desktopReplay.aiRefineFallback', {
              defaultValue: 'AI generalization unavailable; kept deterministic draft'
            })
        )
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('desktopReplay.aiRefineFailed', { defaultValue: 'AI generalization failed' })
      )
    } finally {
      setRefining(false)
    }
  }

  const handleSave = async (): Promise<void> => {
    if (!nameValid) {
      setError(
        t('desktopReplay.invalidSkillName', {
          defaultValue: 'Skill name must use lowercase letters, digits, and hyphens only.'
        })
      )
      return
    }
    if (nameExists && !overwrite) {
      setError(
        t('desktopReplay.skillExistsError', {
          defaultValue: 'A skill with this name already exists. Rename it or enable overwrite.'
        })
      )
      return
    }

    setSaving(true)
    setError(null)
    try {
      const res = await createSkill({
        name,
        content: effectiveSkillMd,
        extraFiles: {
          [DESKTOP_WORKFLOW_FILENAME]: currentDraft.workflowJson
        },
        overwrite
      })
      if (!res.success) {
        setError(res.error ?? 'Failed to save skill')
        return
      }
      toast.success(
        t('desktopReplay.saveSuccess', {
          name,
          defaultValue: 'Saved desktop workflow skill "{{name}}"'
        }),
        {
          action: {
            label: t('desktopReplay.openSkillsPage', { defaultValue: 'View Skills' }),
            onClick: () => {
              useUIStore.getState().openSkillsPage()
            }
          }
        }
      )
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border bg-background shadow-xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">
              {t('desktopReplay.saveDialogTitle', {
                defaultValue: 'Save as Reusable Desktop Workflow Skill'
              })}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-foreground">
                {t('desktopReplay.skillNameLabel', { defaultValue: 'Skill ID (slug)' })}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value.trim())
                  setCustomMd(null)
                  setError(null)
                }}
                className="w-full rounded-lg border bg-background px-3 py-1.5 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                placeholder="desktop-chrome-workflow"
              />
              {!nameValid && (
                <p className="mt-1 text-[11px] text-destructive">
                  {t('desktopReplay.invalidSkillName', {
                    defaultValue: 'Use lowercase letters, digits, and hyphens only (a-z0-9-).'
                  })}
                </p>
              )}
              {nameExists && (
                <label className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                  <input
                    type="checkbox"
                    checked={overwrite}
                    onChange={(e) => setOverwrite(e.target.checked)}
                  />
                  <span>
                    {t('desktopReplay.overwriteExisting', {
                      defaultValue: 'Skill already exists — overwrite existing skill'
                    })}
                  </span>
                </label>
              )}
            </div>

            <div>
              <label className="mb-1 block font-medium text-foreground">
                {t('desktopReplay.skillDescLabel', { defaultValue: 'Trigger Description' })}
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value)
                  setCustomMd(null)
                }}
                className="w-full rounded-lg border bg-background px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-medium text-foreground">
                {t('desktopReplay.parametersLabel', { defaultValue: 'Reusable Parameters' })}
              </span>
              <button
                type="button"
                onClick={handleAddParam}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] hover:bg-muted"
              >
                <Plus className="size-3" />
                {t('desktopReplay.addParam', { defaultValue: 'Add' })}
              </button>
            </div>
            {draft.blueprint.parameters.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">
                {t('desktopReplay.noParams', { defaultValue: 'No parameters extracted.' })}
              </p>
            ) : (
              <div className="space-y-1.5">
                {draft.blueprint.parameters.map((param, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/20 p-1.5 sm:flex-nowrap"
                  >
                    <input
                      type="text"
                      value={param.key}
                      onChange={(e) =>
                        handleUpdateParam(idx, {
                          key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '')
                        })
                      }
                      placeholder={t('desktopReplay.paramKeyPlaceholder', {
                        defaultValue: 'param_key'
                      })}
                      className="w-28 shrink-0 rounded border bg-background px-2 py-1 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <input
                      type="text"
                      value={param.example}
                      onChange={(e) => handleUpdateParam(idx, { example: e.target.value })}
                      placeholder={t('desktopReplay.paramExamplePlaceholder', {
                        defaultValue: 'Default / Example'
                      })}
                      className="w-32 shrink-0 rounded border bg-background px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <input
                      type="text"
                      value={param.description}
                      onChange={(e) => handleUpdateParam(idx, { description: e.target.value })}
                      placeholder={t('desktopReplay.paramDescPlaceholder', {
                        defaultValue: 'Parameter description'
                      })}
                      className="min-w-0 flex-1 rounded border bg-background px-2 py-1 text-[11px] focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveParam(idx)}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-medium text-foreground">
                {showRawMd
                  ? 'SKILL.md'
                  : t('desktopReplay.stepBlueprintLabel', {
                      count: currentDraft.blueprint.steps.length,
                      defaultValue: 'Step Blueprint ({{count}} steps)'
                    })}
              </span>
              <button
                type="button"
                onClick={() => setShowRawMd((v) => !v)}
                className="text-[11px] text-primary hover:underline"
              >
                {showRawMd
                  ? t('desktopReplay.viewBlueprint', { defaultValue: 'View Steps' })
                  : t('desktopReplay.viewSkillMd', { defaultValue: 'Edit SKILL.md' })}
              </button>
            </div>

            {showRawMd ? (
              <textarea
                value={effectiveSkillMd}
                onChange={(e) => setCustomMd(e.target.value)}
                rows={12}
                className="w-full rounded-lg border bg-muted/20 p-2.5 font-mono text-[11px] leading-relaxed focus:outline-none focus:ring-1 focus:ring-primary"
              />
            ) : (
              <ol className="max-h-48 space-y-1.5 overflow-y-auto rounded-lg border bg-muted/20 p-2.5">
                {currentDraft.blueprint.steps.map((step) => (
                  <li key={step.index} className="flex items-start gap-2 text-[11px]">
                    <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full bg-primary/10 font-mono text-[10px] text-primary">
                      {step.index}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">{step.intent}</span>
                      <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                        [{step.tool}]
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>

          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t px-5 py-3">
          <button
            type="button"
            disabled={refining || saving}
            onClick={() => void handleAiRefine()}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {refining ? (
              <Loader2 className="size-3.5 animate-spin text-primary" />
            ) : (
              <Wand2 className="size-3.5 text-primary" />
            )}
            {refining
              ? t('desktopReplay.aiRefining', { defaultValue: 'AI Generalizing...' })
              : t('desktopReplay.aiRefineButton', { defaultValue: 'AI Generalize' })}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border px-3 py-1.5 text-xs hover:bg-muted"
            >
              {t('desktopReplay.cancel', { defaultValue: 'Cancel' })}
            </button>
            <button
              type="button"
              disabled={saving || refining || !nameValid}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" />
              )}
              {t('desktopReplay.saveButton', { defaultValue: 'Save as Skill' })}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
