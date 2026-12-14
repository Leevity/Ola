import { useCallback, useEffect, useMemo, useState } from 'react'
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { Textarea } from '@renderer/components/ui/textarea'
import {
  PROMPT_TEMPLATE_MAX_BODY_CHARS,
  PROMPT_TEMPLATE_MAX_NAME_CHARS,
  PROMPT_TEMPLATE_MAX_PER_WORKSPACE,
  PROMPT_TEMPLATE_MAX_VARIABLES,
  type Template,
  deletePromptTemplate,
  extractTemplateVariables,
  listWorkspaceTemplates,
  renderTemplateBody,
  savePromptTemplate,
  subscribeWorkspacePromptTemplates,
  validateTemplateDraft
} from '@renderer/lib/prompt-templates'

interface SavePromptTemplateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  initialPlainText: string
}

export function SavePromptTemplateDialog({
  open,
  onOpenChange,
  workspaceId,
  initialPlainText
}: SavePromptTemplateDialogProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [name, setName] = useState('')
  const [body, setBody] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      setName('')
      setBody('')
      setErrorMsg(null)
      return
    }
    const trimmed = initialPlainText.trim()
    const firstLine = trimmed.split('\n')[0]?.trim() ?? ''
    setName(Array.from(firstLine).slice(0, 40).join(''))
    setBody(trimmed)
    setErrorMsg(null)
  }, [initialPlainText, open, workspaceId])

  const detectedVars = useMemo(() => extractTemplateVariables(body), [body])
  const bodyLength = useMemo(() => Array.from(body).length, [body])

  const handleSave = useCallback(() => {
    const res = savePromptTemplate({
      workspaceId,
      name,
      body
    })
    if (!res.ok) {
      if (res.reason === 'limit_reached') {
        setErrorMsg(
          t('promptTemplates.limitReached', {
            max: PROMPT_TEMPLATE_MAX_PER_WORKSPACE,
            defaultValue: 'Limit reached: up to {{max}} templates per workspace.'
          })
        )
      } else if (res.reason === 'body_too_long') {
        setErrorMsg(
          t('promptTemplates.bodyTooLong', {
            max: PROMPT_TEMPLATE_MAX_BODY_CHARS,
            defaultValue: 'Template body exceeds {{max}} characters.'
          })
        )
      } else if (res.reason === 'too_many_variables') {
        setErrorMsg(
          t('promptTemplates.tooManyVars', {
            max: PROMPT_TEMPLATE_MAX_VARIABLES,
            defaultValue: 'Up to {{max}} unique variables allowed.'
          })
        )
      } else if (res.reason === 'storage_error') {
        setErrorMsg(
          t('promptTemplates.storageFailed', {
            defaultValue: 'Local storage is full or unavailable. Template was not saved.'
          })
        )
      } else {
        setErrorMsg(
          t('promptTemplates.invalidDraft', {
            defaultValue: 'Provide a name (1–60 chars) and non-empty body.'
          })
        )
      }
      return
    }

    toast.success(
      t('promptTemplates.savedToast', { defaultValue: 'Saved prompt template locally' })
    )
    onOpenChange(false)
  }, [body, name, onOpenChange, t, workspaceId])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t('promptTemplates.saveTitle', { defaultValue: 'Save as prompt template' })}
          </DialogTitle>
          <DialogDescription>
            {t('promptTemplates.plaintextDisclosure', {
              defaultValue:
                'Saved as unencrypted plain text in local browser storage for this workspace only (excluded from sync). Remove any sensitive paths, keys, or personal data before saving.'
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-(--desk-ink)">
              {t('promptTemplates.nameLabel', { defaultValue: 'Template name' })}
            </label>
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setErrorMsg(null)
              }}
              maxLength={PROMPT_TEMPLATE_MAX_NAME_CHARS}
              placeholder={t('promptTemplates.namePlaceholder', {
                defaultValue: 'e.g. Daily standup summary'
              })}
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="font-medium text-(--desk-ink)">
                {t('promptTemplates.bodyLabel', {
                  defaultValue: 'Template text (wrap parameters like {{topic}})'
                })}
              </span>
              <span className="text-(--desk-muted)">
                {bodyLength}/{PROMPT_TEMPLATE_MAX_BODY_CHARS}
              </span>
            </div>
            <Textarea
              value={body}
              onChange={(e) => {
                setBody(e.target.value)
                setErrorMsg(null)
              }}
              rows={6}
              className="font-mono text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-(--desk-muted)">
            <span>
              {t('promptTemplates.variablesCount', {
                count: detectedVars.length,
                max: PROMPT_TEMPLATE_MAX_VARIABLES,
                defaultValue: 'Parameters ({{count}}/{{max}}):'
              })}
            </span>
            {detectedVars.length === 0 ? (
              <span>{t('promptTemplates.noVariables', { defaultValue: 'None' })}</span>
            ) : (
              detectedVars.map((varName) => (
                <code
                  key={varName}
                  className="rounded border border-(--desk-line) bg-(--desk-panel-muted) px-1.5 py-0.5 text-(--desk-ink)"
                >
                  {`{{${varName}}}`}
                </code>
              ))
            )}
          </div>

          {errorMsg ? <p className="text-xs text-(--desk-danger)">{errorMsg}</p> : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('action.cancel', { ns: 'common', defaultValue: 'Cancel' })}
          </Button>
          <Button type="button" onClick={handleSave}>
            {t('promptTemplates.saveLocal', { defaultValue: 'Save locally' })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface PromptTemplatesModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  hasExistingDraft: boolean
  onInsertTemplate: (renderedText: string, mode: 'replace' | 'append') => void
}

export function PromptTemplatesModal({
  open,
  onOpenChange,
  workspaceId,
  hasExistingDraft,
  onInsertTemplate
}: PromptTemplatesModalProps): React.JSX.Element {
  const { t } = useTranslation('layout')
  const [templates, setTemplates] = useState<Template[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | 'new' | null>(null)
  const [editName, setEditName] = useState('')
  const [editBody, setEditBody] = useState('')
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<number | undefined>(undefined)
  const [conflictTemplate, setConflictTemplate] = useState<Template | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [varValues, setVarValues] = useState<Map<string, string>>(() => new Map())

  const refreshList = useCallback(() => {
    const next = listWorkspaceTemplates(workspaceId)
    setTemplates(next)
    setSelectedId((prev) =>
      prev && next.some((item) => item.id === prev) ? prev : (next[0]?.id ?? null)
    )
  }, [workspaceId])

  useEffect(() => {
    if (!open) {
      setTemplates([])
      setSelectedId(null)
      setEditingId(null)
      setConflictTemplate(null)
      setEditError(null)
      setVarValues(new Map())
      return
    }
    refreshList()
    return subscribeWorkspacePromptTemplates(workspaceId, refreshList)
  }, [open, refreshList, workspaceId])

  const selectedTemplate = useMemo(
    () => templates.find((item) => item.id === selectedId) ?? null,
    [selectedId, templates]
  )

  const selectedVars = useMemo(
    () => (selectedTemplate ? extractTemplateVariables(selectedTemplate.body) : []),
    [selectedTemplate]
  )

  useEffect(() => {
    setVarValues(new Map())
  }, [selectedId])

  const renderedPreview = useMemo(() => {
    if (!selectedTemplate) return null
    return renderTemplateBody(selectedTemplate.body, varValues)
  }, [selectedTemplate, varValues])

  const beginCreate = useCallback(() => {
    setEditingId('new')
    setEditName('')
    setEditBody('')
    setExpectedUpdatedAt(undefined)
    setConflictTemplate(null)
    setEditError(null)
  }, [])

  const beginEdit = useCallback((tpl: Template) => {
    setEditingId(tpl.id)
    setEditName(tpl.name)
    setEditBody(tpl.body)
    setExpectedUpdatedAt(tpl.updatedAt)
    setConflictTemplate(null)
    setEditError(null)
  }, [])

  const handleSaveEdit = useCallback(
    (forceOverwrite = false) => {
      const validation = validateTemplateDraft({ name: editName, body: editBody })
      if (!validation.ok) {
        setEditError(
          t('promptTemplates.invalidDraft', {
            defaultValue: 'Provide a name (1–60 chars) and valid body (≤4000 chars, ≤12 params).'
          })
        )
        return
      }

      const res = savePromptTemplate({
        workspaceId,
        id: editingId === 'new' ? undefined : (editingId ?? undefined),
        name: editName,
        body: editBody,
        expectedUpdatedAt: forceOverwrite || editingId === 'new' ? undefined : expectedUpdatedAt
      })

      if (!res.ok) {
        if (res.reason === 'conflict' && res.current) {
          setConflictTemplate(res.current)
          setEditError(
            t('promptTemplates.overwriteConflict', {
              defaultValue:
                'This template was updated in another window. Reload latest or overwrite it.'
            })
          )
          return
        }
        if (res.reason === 'limit_reached') {
          setEditError(
            t('promptTemplates.limitReached', {
              max: PROMPT_TEMPLATE_MAX_PER_WORKSPACE,
              defaultValue: 'Limit reached: up to {{max}} templates per workspace.'
            })
          )
          return
        }
        setEditError(
          t('promptTemplates.storageFailed', {
            defaultValue: 'Local storage is full or unavailable. Template was not saved.'
          })
        )
        return
      }

      setEditingId(null)
      setConflictTemplate(null)
      setEditError(null)
      refreshList()
      setSelectedId(res.template.id)
    },
    [editBody, editName, editingId, expectedUpdatedAt, refreshList, t, workspaceId]
  )

  const handleDelete = useCallback(
    (id: string) => {
      const res = deletePromptTemplate(workspaceId, id)
      if (!res.ok) {
        toast.error(
          t('promptTemplates.storageFailed', {
            defaultValue: 'Could not update local templates.'
          })
        )
        return
      }
      if (editingId === id) {
        setEditingId(null)
      }
      refreshList()
    },
    [editingId, refreshList, t, workspaceId]
  )

  const handleInsert = useCallback(
    (mode: 'replace' | 'append') => {
      if (!renderedPreview || !renderedPreview.ok) return
      onInsertTemplate(renderedPreview.text, mode)
      onOpenChange(false)
    },
    [onInsertTemplate, onOpenChange, renderedPreview]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t('promptTemplates.modalTitle', { defaultValue: 'Prompt templates' })}
          </DialogTitle>
          <DialogDescription>
            {t('promptTemplates.plaintextDisclosure', {
              defaultValue:
                'Stored locally as unencrypted plain text per workspace. Inserted as plain draft text without sending or executing tools.'
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-[280px] grid-cols-1 gap-3 md:grid-cols-[220px_1fr]">
          <div className="flex flex-col gap-2 border-b border-(--desk-line) pb-3 md:border-r md:border-b-0 md:pr-3 md:pb-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full justify-start gap-1.5"
              onClick={beginCreate}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>{t('promptTemplates.newButton', { defaultValue: 'New template' })}</span>
            </Button>

            <div className="max-h-[260px] space-y-1 overflow-y-auto">
              {templates.length === 0 ? (
                <p className="px-1 py-4 text-center text-xs text-(--desk-muted)">
                  {t('promptTemplates.empty', {
                    defaultValue: 'No templates in this workspace yet.'
                  })}
                </p>
              ) : (
                templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className={`group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs ${
                      selectedId === tpl.id && !editingId
                        ? 'bg-(--desk-selected) text-(--desk-on-selected)'
                        : 'text-(--desk-ink) hover:bg-(--desk-hover)'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null)
                        setSelectedId(tpl.id)
                      }}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{tpl.name}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={t('promptTemplates.editAria', { defaultValue: 'Edit template' })}
                      onClick={() => beginEdit(tpl)}
                      className="rounded p-0.5 opacity-70 hover:opacity-100"
                    >
                      <Pencil className="size-3" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      aria-label={t('promptTemplates.deleteAria', {
                        defaultValue: 'Delete template'
                      })}
                      onClick={() => handleDelete(tpl.id)}
                      className="rounded p-0.5 opacity-70 hover:text-(--desk-danger) hover:opacity-100"
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-col justify-between gap-3">
            {editingId ? (
              <div className="space-y-3">
                <Input
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value)
                    setEditError(null)
                  }}
                  maxLength={PROMPT_TEMPLATE_MAX_NAME_CHARS}
                  placeholder={t('promptTemplates.namePlaceholder', {
                    defaultValue: 'Template name'
                  })}
                />
                <Textarea
                  value={editBody}
                  onChange={(e) => {
                    setEditBody(e.target.value)
                    setEditError(null)
                  }}
                  rows={6}
                  className="font-mono text-xs"
                  placeholder={t('promptTemplates.bodyPlaceholder', {
                    defaultValue: 'Write prompt text with {{variable}} placeholders…'
                  })}
                />
                {editError ? <p className="text-xs text-(--desk-danger)">{editError}</p> : null}
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {conflictTemplate ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => beginEdit(conflictTemplate)}
                      >
                        {t('promptTemplates.reloadLatest', { defaultValue: 'Reload latest' })}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => handleSaveEdit(true)}
                      >
                        {t('promptTemplates.overwriteMine', { defaultValue: 'Overwrite anyway' })}
                      </Button>
                    </>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setEditingId(null)
                      setConflictTemplate(null)
                      setEditError(null)
                    }}
                  >
                    {t('action.cancel', { ns: 'common', defaultValue: 'Cancel' })}
                  </Button>
                  <Button type="button" size="sm" onClick={() => handleSaveEdit(false)}>
                    {t('promptTemplates.saveLocal', { defaultValue: 'Save locally' })}
                  </Button>
                </div>
              </div>
            ) : selectedTemplate ? (
              <div className="space-y-3">
                {selectedVars.length > 0 ? (
                  <div className="space-y-2">
                    {selectedVars.map((varName) => (
                      <div key={varName} className="grid grid-cols-[120px_1fr] items-center gap-2">
                        <label className="truncate font-mono text-xs text-(--desk-ink)">
                          {`{{${varName}}}`}
                        </label>
                        <Input
                          value={varValues.get(varName) ?? ''}
                          onChange={(e) => {
                            const next = new Map(varValues)
                            next.set(varName, e.target.value)
                            setVarValues(next)
                          }}
                          placeholder={t('promptTemplates.varPlaceholder', {
                            name: varName,
                            defaultValue: 'Value for {{name}}'
                          })}
                          className="h-8 text-xs"
                        />
                      </div>
                    ))}
                  </div>
                ) : null}

                <div>
                  <div className="mb-1 text-[11px] font-medium text-(--desk-muted)">
                    {t('promptTemplates.previewLabel', { defaultValue: 'Preview' })}
                  </div>
                  <div className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md border border-(--desk-line) bg-(--desk-panel-muted) p-2.5 text-xs text-(--desk-ink)">
                    {renderedPreview?.ok ? renderedPreview.text : selectedTemplate.body}
                  </div>
                </div>

                {renderedPreview && !renderedPreview.ok ? (
                  <p className="text-xs text-(--desk-warning)">
                    {t('promptTemplates.fillAllVariables', {
                      defaultValue:
                        'Fill in all required parameters with valid text before inserting.'
                    })}
                  </p>
                ) : null}

                {hasExistingDraft ? (
                  <p className="text-xs text-(--desk-muted)">
                    {t('promptTemplates.draftConflictNotice', {
                      defaultValue:
                        'Your composer already has a draft. Templates can only be appended or canceled.'
                    })}
                  </p>
                ) : null}

                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                    {t('action.cancel', { ns: 'common', defaultValue: 'Cancel' })}
                  </Button>
                  {hasExistingDraft ? (
                    <Button
                      type="button"
                      disabled={!renderedPreview?.ok}
                      onClick={() => handleInsert('append')}
                    >
                      {t('promptTemplates.appendToDraft', { defaultValue: 'Append to draft' })}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      disabled={!renderedPreview?.ok}
                      onClick={() => handleInsert('replace')}
                    >
                      {t('promptTemplates.insertDraft', { defaultValue: 'Insert into composer' })}
                    </Button>
                  )}
                </DialogFooter>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-(--desk-muted)">
                {t('promptTemplates.selectOrCreate', {
                  defaultValue: 'Select a template or create a new one.'
                })}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
