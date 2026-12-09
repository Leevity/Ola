import * as React from 'react'
import {
  ArrowUpToLine,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Ellipsis,
  ImagePlus,
  Pencil,
  Send,
  Trash2,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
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
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import { Textarea } from '@renderer/components/ui/textarea'
import type { PendingSessionMessageItem } from '@renderer/hooks/use-chat-actions'
import type { ImageAttachment } from '@renderer/lib/image-attachments'
import { cn } from '@renderer/lib/utils'

interface PendingQueueProps {
  items: PendingSessionMessageItem[]
  isDispatchPaused: boolean
  isStreaming: boolean
  composerWidthClass: string
  editingQueueItemId: string | null
  editingQueueText: string
  editingQueueImages: ImageAttachment[]
  supportsVision: boolean
  clearConfirmOpen: boolean
  onClearConfirmOpenChange: (open: boolean) => void
  onStartEdit: (item: PendingSessionMessageItem) => void
  onChangeEditText: (text: string) => void
  onSaveEdit: (id: string) => void
  onCancelEdit: () => void
  onPasteEditImages: React.ClipboardEventHandler<HTMLTextAreaElement>
  onOpenAttachImages: () => void
  onPreviewImage: (image: ImageAttachment) => void
  onRemoveEditImage: (id: string) => void
  onPromote: (id: string) => void
  onQuote: (id: string) => void
  onRemove: (id: string) => void
  onResume: () => void
  onRequestClearAll: () => void
  onConfirmClearAll: () => void
  summarizeText: (text: string) => string
}

export function PendingQueue({
  items,
  isDispatchPaused,
  isStreaming,
  composerWidthClass,
  editingQueueItemId,
  editingQueueText,
  editingQueueImages,
  supportsVision,
  clearConfirmOpen,
  onClearConfirmOpenChange,
  onStartEdit,
  onChangeEditText,
  onSaveEdit,
  onCancelEdit,
  onPasteEditImages,
  onOpenAttachImages,
  onPreviewImage,
  onRemoveEditImage,
  onPromote,
  onQuote,
  onRemove,
  onResume,
  onRequestClearAll,
  onConfirmClearAll,
  summarizeText
}: PendingQueueProps): React.JSX.Element | null {
  const { t } = useTranslation('chat')
  const [collapsed, setCollapsed] = React.useState(false)

  if (items.length === 0) return null

  return (
    <>
      <div
        className={cn(
          composerWidthClass,
          'mb-2 overflow-hidden rounded-xl border border-border/60 bg-muted/20 shadow-xs backdrop-blur'
        )}
        data-testid="pending-queue"
        data-count={items.length}
      >
        <div className="flex h-8 items-center justify-between gap-2 border-b border-border/40 px-3">
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            {collapsed ? (
              <ChevronRight className="size-3.5 shrink-0" />
            ) : (
              <ChevronDown className="size-3.5 shrink-0" />
            )}
            <span>
              {t('input.queueHeader', {
                defaultValue: 'Queued ({{count}})',
                count: items.length
              })}
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1">
            {isDispatchPaused ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 rounded-md px-2 text-[11px] text-primary hover:bg-primary/10"
                onClick={onResume}
              >
                <Send className="mr-1 size-3" />
                {t('input.queueResume', { defaultValue: 'Resume' })}
              </Button>
            ) : null}
            {items.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 rounded-md px-2 text-[11px] text-muted-foreground hover:text-destructive"
                onClick={onRequestClearAll}
              >
                {t('action.clear', { ns: 'common' })}
              </Button>
            ) : null}
          </div>
        </div>

        {!collapsed ? (
          <div className="pending-session-queue-list max-h-40 overflow-y-auto py-0.5">
            {items.map((msg, index) => {
              const isEditing = editingQueueItemId === msg.id
              const summaryText = summarizeText(msg.text)
              const commandLabel = msg.command ? `/${msg.command.name}` : ''
              const fallbackText =
                summaryText ||
                commandLabel ||
                t('input.queueImageOnly', { defaultValue: '[Images only]' })
              const promoteLabel = t('input.queuePromote', { defaultValue: 'Steer' })
              const quoteLabel = t('input.queueQuote', { defaultValue: 'Quote' })
              const resumeLabel =
                msg.recoveryState === 'needs_review'
                  ? t('input.queueRetry', { defaultValue: 'Retry' })
                  : t('input.queueResume', { defaultValue: 'Resume' })

              return (
                <div
                  key={msg.id}
                  className={cn(
                    'border-b border-border/35 last:border-b-0',
                    isEditing ? 'px-3 py-2' : 'group flex h-9 items-center gap-2 px-3'
                  )}
                >
                  {isEditing ? (
                    <div className="w-full space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] font-medium text-muted-foreground">
                          {t('input.queueEditing', { defaultValue: 'Edit queued message' })}
                        </span>
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-md px-2 text-[10px] text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                            onClick={() => onSaveEdit(msg.id)}
                          >
                            {t('action.save', { ns: 'common' })}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-md px-2 text-[10px] text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                            onClick={onCancelEdit}
                          >
                            {t('action.cancel', { ns: 'common' })}
                          </Button>
                        </div>
                      </div>
                      {msg.command ? (
                        <div className="rounded-md border border-violet-500/20 bg-violet-500/5 px-2.5 py-1.5 text-[10px] font-medium text-violet-700 dark:text-violet-300">
                          /{msg.command.name}
                        </div>
                      ) : null}
                      <Textarea
                        value={editingQueueText}
                        onChange={(e) => onChangeEditText(e.target.value)}
                        onPaste={onPasteEditImages}
                        className="composer-aux-textarea min-h-[56px] max-h-36 resize-none text-xs"
                        rows={2}
                      />
                      {editingQueueImages.length > 0 ? (
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {editingQueueImages.map((img) => (
                            <div key={img.id} className="group/img relative shrink-0">
                              <button
                                type="button"
                                className="block cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                aria-label={t('userMessage.imagePreview')}
                                title={t('userMessage.imagePreview')}
                                onClick={() => onPreviewImage(img)}
                              >
                                <img
                                  src={img.dataUrl}
                                  alt=""
                                  className="composer-image-thumb size-12 rounded-lg object-cover transition-transform group-hover/img:scale-[1.03]"
                                />
                              </button>
                              <button
                                type="button"
                                className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full bg-destructive text-destructive-foreground opacity-0 shadow-sm transition-opacity group-hover/img:opacity-100"
                                aria-label={t('userMessage.removeImage')}
                                title={t('userMessage.removeImage')}
                                onClick={() => onRemoveEditImage(img.id)}
                              >
                                <X className="size-2.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      <div className="flex items-center justify-between gap-2">
                        {editingQueueImages.length > 0 ? (
                          <p className="text-[10px] text-muted-foreground">
                            {t('input.queueImageCount', {
                              defaultValue: '{{count}} images',
                              count: editingQueueImages.length
                            })}
                          </p>
                        ) : (
                          <span />
                        )}
                        {supportsVision ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-md px-2 text-[10px] text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                            onClick={onOpenAttachImages}
                          >
                            <ImagePlus className="size-3" />
                            {t('input.attachImages')}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <>
                      {msg.recoveryState === 'needs_review' ? (
                        <span className="shrink-0 rounded border border-amber-500/30 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                          {t('input.queueNeedsReview', { defaultValue: 'Check before retry' })}
                        </span>
                      ) : null}
                      <CornerDownRight className="size-3 shrink-0 text-muted-foreground/65" />
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left"
                        title={fallbackText}
                        onClick={() => onStartEdit(msg)}
                      >
                        <span className="block truncate text-xs leading-5 text-muted-foreground/90 group-hover:text-foreground">
                          {fallbackText}
                        </span>
                      </button>
                      {commandLabel && summaryText ? (
                        <span className="hidden shrink-0 rounded border border-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-700 sm:inline-flex dark:text-violet-300">
                          {commandLabel}
                        </span>
                      ) : null}
                      {msg.images.length > 0 ? (
                        <span className="hidden shrink-0 rounded border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground sm:inline-flex">
                          {t('input.queueImageCount', {
                            defaultValue: '{{count}} images',
                            count: msg.images.length
                          })}
                        </span>
                      ) : null}
                      <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground">
                        {isDispatchPaused && index === 0 ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-md px-2 text-[10px] text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                            onClick={onResume}
                            title={resumeLabel}
                            aria-label={resumeLabel}
                          >
                            <Send className="size-3" />
                            <span className="hidden sm:inline">{resumeLabel}</span>
                          </Button>
                        ) : null}
                        {isStreaming ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-md px-2 text-[10px] font-medium text-primary hover:bg-primary/10"
                            onClick={() => onPromote(msg.id)}
                            title={promoteLabel}
                            aria-label={promoteLabel}
                          >
                            <ArrowUpToLine className="size-3" />
                            <span className="hidden sm:inline">{promoteLabel}</span>
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 rounded-md text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                          onClick={() => onStartEdit(msg)}
                          title={t('action.edit', { ns: 'common', defaultValue: 'Edit' })}
                          aria-label={t('action.edit', { ns: 'common', defaultValue: 'Edit' })}
                        >
                          <Pencil className="size-3" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => onRemove(msg.id)}
                          title={t('action.delete', { ns: 'common' })}
                          aria-label={t('action.delete', { ns: 'common' })}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7 rounded-md text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                              title={t('action.more', { ns: 'common' })}
                              aria-label={t('action.more', { ns: 'common' })}
                            >
                              <Ellipsis className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="min-w-36">
                            {isDispatchPaused ? (
                              <DropdownMenuItem onSelect={onResume}>
                                <Send className="size-3.5" />
                                {resumeLabel}
                              </DropdownMenuItem>
                            ) : null}
                            {isStreaming ? (
                              <DropdownMenuItem onSelect={() => onPromote(msg.id)}>
                                <ArrowUpToLine className="size-3.5" />
                                {promoteLabel}
                              </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem onSelect={() => onQuote(msg.id)}>
                              <CornerDownRight className="size-3.5" />
                              {quoteLabel}
                            </DropdownMenuItem>
                            <DropdownMenuItem variant="destructive" onSelect={onRequestClearAll}>
                              <Trash2 className="size-3.5" />
                              {t('action.clear', { ns: 'common' })}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        ) : null}
      </div>

      <AlertDialog open={clearConfirmOpen} onOpenChange={onClearConfirmOpenChange}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('input.queueClearConfirmTitle', {
                defaultValue: 'Clear queued messages?'
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('input.queueClearConfirmDesc', {
                defaultValue: 'This will delete {{count}} pending messages in the current session.',
                count: items.length
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">{t('action.cancel', { ns: 'common' })}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" size="sm" onClick={onConfirmClearAll}>
              {t('action.clear', { ns: 'common' })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
