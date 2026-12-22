import * as React from 'react'
import { Bot, Command, FileCode2, FolderOpen, Puzzle, Sparkles, Terminal, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Spinner } from '@renderer/components/ui/spinner'
import { Dialog, DialogContent, DialogTitle } from '@renderer/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@renderer/components/ui/alert-dialog'
import { useSettingsStore } from '@renderer/stores/settings-store'
import type { ImageAttachment } from '@renderer/lib/image-attachments'
import type { MentionSuggestionItem, SlashSuggestionItem } from './input-area-helpers'

export function AttachedImagesStrip({
  images,
  imagePreviewRef,
  onPreviewImage,
  onRemoveImage
}: {
  images: ImageAttachment[]
  imagePreviewRef: React.RefObject<HTMLDivElement | null>
  onPreviewImage: (image: ImageAttachment) => void
  onRemoveImage: (id: string) => void
}): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  if (images.length === 0) return null

  return (
    <div ref={imagePreviewRef} className="shrink-0 flex gap-2 overflow-x-auto px-3 pt-3 pb-1">
      {images.map((img) => (
        <div key={img.id} className="relative group/img shrink-0">
          <button
            type="button"
            className="block cursor-zoom-in rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t('userMessage.imagePreview')}
            title={t('userMessage.imagePreview')}
            onClick={() => onPreviewImage(img)}
          >
            <img
              src={img.dataUrl}
              alt=""
              className="composer-image-thumb size-16 rounded-xl object-cover transition-transform group-hover/img:scale-[1.03]"
            />
          </button>
          <button
            type="button"
            className="absolute -top-1.5 -right-1.5 size-5 rounded-full bg-destructive text-destructive-foreground shadow-md opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center justify-center"
            aria-label={t('userMessage.removeImage')}
            title={t('userMessage.removeImage')}
            onClick={() => onRemoveImage(img.id)}
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
    </div>
  )
}

export function ImagePreviewDialog({
  previewImage,
  onClose
}: {
  previewImage: ImageAttachment | null
  onClose: () => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  return (
    <Dialog
      open={Boolean(previewImage)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] !w-fit !max-w-[min(96vw,1100px)] overflow-hidden p-2 sm:!max-w-[min(96vw,1100px)]">
        <DialogTitle className="sr-only">{t('userMessage.imagePreview')}</DialogTitle>
        {previewImage && (
          <div className="flex max-w-full items-center justify-center overflow-hidden">
            <img
              src={previewImage.dataUrl}
              alt={t('userMessage.imagePreview')}
              className="block h-auto max-h-[calc(90vh-1rem)] w-auto max-w-[min(92vw,1068px)] rounded object-contain"
            />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function FileMentionPopover({
  fileQuery,
  projectScoped,
  workingFolder,
  fileSearchLoading,
  agentsLoading,
  flatMentionItems,
  selectedFileSearchIndex,
  onSelectFolder,
  onSelectMention
}: {
  fileQuery: string
  projectScoped: boolean
  workingFolder?: string
  fileSearchLoading: boolean
  agentsLoading: boolean
  flatMentionItems: MentionSuggestionItem[]
  selectedFileSearchIndex: number
  onSelectFolder?: () => void
  onSelectMention: (item: MentionSuggestionItem) => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  const indexed = flatMentionItems.map((item, flatIndex) => ({ item, flatIndex }))
  const acpItems = indexed.filter((entry) => entry.item.kind === 'acp')
  const subagentItems = indexed.filter((entry) => entry.item.kind === 'subagent')
  const fileItems = indexed.filter((entry) => entry.item.kind === 'file')
  const isLoading = fileSearchLoading || agentsLoading
  const isEmpty = flatMentionItems.length === 0

  return (
    <div className="composer-flyout absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-[18px]">
      <div className="composer-flyout-header flex items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground">
        <Command className="size-3.5" />
        <span>{t('input.mentionSuggestions', { defaultValue: 'Agents & files' })}</span>
        <span className="composer-status-pill ml-auto rounded-full px-1.5 py-0.5 text-[10px]">
          @{fileQuery || ''}
        </span>
      </div>
      <div className="max-h-64 overflow-y-auto p-1.5">
        {isLoading && isEmpty ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>{t('input.loadingFiles', { defaultValue: 'Searching...' })}</span>
          </div>
        ) : isEmpty ? (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t('input.noMentionsFound', { defaultValue: 'No matching agents or files' })}
          </div>
        ) : (
          <div className="space-y-1.5">
            {acpItems.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t('input.mentionGroupAcp', { defaultValue: 'External ACP Agents' })}
                </div>
                {acpItems.map(({ item, flatIndex }) => {
                  if (item.kind !== 'acp') return null
                  const isSelected = flatIndex === selectedFileSearchIndex
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-file-suggestion-index={flatIndex}
                      className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        isSelected
                          ? 'bg-accent text-accent-foreground'
                          : 'hover:bg-muted/50 text-foreground'
                      }`}
                      onMouseDown={(event) => {
                        event.preventDefault()
                        onSelectMention(item)
                      }}
                      onClick={(event) => {
                        event.preventDefault()
                      }}
                    >
                      <Terminal className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-medium">{item.label}</span>
                          <span className="shrink-0 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                            {item.targetId}
                          </span>
                          {item.permissionMode && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {item.permissionMode}
                            </span>
                          )}
                        </div>
                        {item.description && (
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {item.description}
                          </div>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {subagentItems.length > 0 && (
              <div>
                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t('input.mentionGroupSubagents', { defaultValue: 'Internal SubAgents' })}
                </div>
                {subagentItems.map(({ item, flatIndex }) => {
                  if (item.kind !== 'subagent') return null
                  const isSelected = flatIndex === selectedFileSearchIndex
                  return (
                    <button
                      key={item.key}
                      type="button"
                      data-file-suggestion-index={flatIndex}
                      className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        isSelected
                          ? 'bg-accent text-accent-foreground'
                          : 'hover:bg-muted/50 text-foreground'
                      }`}
                      onMouseDown={(event) => {
                        event.preventDefault()
                        onSelectMention(item)
                      }}
                      onClick={(event) => {
                        event.preventDefault()
                      }}
                    >
                      <Bot className="mt-0.5 size-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{item.label}</div>
                        {item.description && (
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {item.description}
                          </div>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}

            {projectScoped && (
              <div>
                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  {t('input.mentionGroupFiles', { defaultValue: 'Project Files' })}
                </div>
                {!workingFolder ? (
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-amber-600 transition-colors hover:bg-amber-500/10 dark:text-amber-400"
                    onMouseDown={(event) => {
                      event.preventDefault()
                      onSelectFolder?.()
                    }}
                  >
                    <FolderOpen className="size-3.5 shrink-0" />
                    <span>
                      {t('input.noWorkingFolderSelected', {
                        defaultValue: 'Please select a working directory first'
                      })}
                    </span>
                  </button>
                ) : fileItems.length > 0 ? (
                  fileItems.map(({ item, flatIndex }) => {
                    if (item.kind !== 'file') return null
                    const isSelected = flatIndex === selectedFileSearchIndex
                    return (
                      <button
                        key={item.key}
                        type="button"
                        data-file-suggestion-index={flatIndex}
                        className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          isSelected
                            ? 'bg-accent text-accent-foreground'
                            : 'hover:bg-muted/50 text-foreground'
                        }`}
                        onMouseDown={(event) => {
                          event.preventDefault()
                          onSelectMention(item)
                        }}
                        onClick={(event) => {
                          event.preventDefault()
                        }}
                      >
                        <FileCode2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium">{item.name}</div>
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {item.path}
                          </div>
                        </div>
                      </button>
                    )
                  })
                ) : null}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function SlashSuggestionPopover({
  slashQuery,
  loading,
  suggestions,
  selectedIndex,
  onSelectSuggestion
}: {
  slashQuery: string | null
  loading: boolean
  suggestions: SlashSuggestionItem[]
  selectedIndex: number
  onSelectSuggestion: (item: SlashSuggestionItem) => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  return (
    <div className="composer-flyout absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-[18px]">
      <div className="composer-flyout-header flex items-center gap-2 px-3 py-2 text-[11px] text-muted-foreground">
        <Command className="size-3.5" />
        <span>
          {t('input.slashSuggestions', {
            defaultValue: 'Command, plugin & skill suggestions'
          })}
        </span>
        <span className="composer-status-pill ml-auto rounded-full px-1.5 py-0.5 text-[10px]">
          /{slashQuery ?? ''}
        </span>
      </div>
      <div className="max-h-64 overflow-y-auto p-1">
        {loading ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            <span>
              {t('input.loadingSlashSuggestions', {
                defaultValue: 'Loading commands, plugins, and skills...'
              })}
            </span>
          </div>
        ) : suggestions.length === 0 ? (
          <div className="px-2 py-3 text-xs text-muted-foreground">
            {t('input.noSlashSuggestionsFound', {
              defaultValue: 'No matching commands, plugins, or skills'
            })}
          </div>
        ) : (
          suggestions.map((item, index) => {
            const isSelected = index === selectedIndex
            return (
              <button
                key={item.key}
                type="button"
                data-slash-suggestion-index={index}
                className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                  isSelected
                    ? 'bg-accent text-accent-foreground'
                    : 'hover:bg-muted/50 text-foreground'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault()
                  onSelectSuggestion(item)
                }}
              >
                {item.kind === 'skill' ? (
                  <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
                ) : item.kind === 'plugin' ? (
                  <Puzzle className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Command className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <div className="min-w-0 flex flex-1 items-center gap-2 overflow-hidden">
                  <div className="max-w-[45%] shrink-0 truncate text-sm font-medium">
                    {item.kind === 'command' ? `/${item.name}` : (item.label ?? item.name)}
                  </div>
                  {item.summary && (
                    <div className="truncate text-[11px] text-muted-foreground">{item.summary}</div>
                  )}
                </div>
                <span className="composer-status-pill shrink-0 rounded-full px-1.5 py-0.5 text-[10px]">
                  {item.kind === 'command'
                    ? t('skills.commandsLabel')
                    : item.kind === 'plugin'
                      ? t('skills.pluginsLabel')
                      : t('skills.skillsLabel')}
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

export function FullAccessConfirmDialog({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const { t } = useTranslation('chat')

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('permission.mode.fullAccessConfirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('permission.mode.fullAccessConfirmDescription')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('action.cancel', { ns: 'common' })}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              const settings = useSettingsStore.getState()
              settings.updateSettings({
                autoApprove: true,
                permissionPolicy: { ...settings.permissionPolicy, enabled: true }
              })
            }}
          >
            {t('permission.mode.fullAccessConfirmAction')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
