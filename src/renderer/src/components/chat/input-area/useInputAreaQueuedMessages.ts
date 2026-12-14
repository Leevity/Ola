import * as React from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import {
  ACCEPTED_IMAGE_TYPES,
  cloneImageAttachments,
  fileToImageAttachment,
  hasEditableDraftContent,
  type EditableUserMessageDraft,
  type ImageAttachment
} from '@renderer/lib/image-attachments'
import {
  clearPendingSessionMessages,
  dispatchNextQueuedMessageForSession,
  getPendingSessionMessages,
  hydratePendingSessionQueue,
  isPendingSessionDispatchPaused,
  promotePendingSessionMessageForImmediateDispatch,
  quotePendingSessionMessageIntoConversation,
  removePendingSessionMessage,
  subscribePendingSessionMessages,
  updatePendingSessionMessageDraft,
  type PendingSessionMessageItem
} from '@renderer/hooks/use-chat-actions'
import { areQueuedMessagesEqual, EMPTY_QUEUED_MESSAGES } from './input-area-helpers'

export function useInputAreaQueuedMessages({
  activeSessionId,
  targetSessionId,
  suppressPendingQueue,
  isStreaming,
  composerMountedRef,
  activeSessionIdRef,
  setPreviewImage
}: {
  activeSessionId: string | null | undefined
  targetSessionId: string | undefined
  suppressPendingQueue: boolean
  isStreaming: boolean
  composerMountedRef: React.RefObject<boolean>
  activeSessionIdRef: React.RefObject<string | null | undefined>
  setPreviewImage: React.Dispatch<React.SetStateAction<ImageAttachment | null>>
}) {
  const { t } = useTranslation('chat')
  const queuedMessagesSnapshotRef = React.useRef<PendingSessionMessageItem[]>(EMPTY_QUEUED_MESSAGES)

  const getQueuedMessagesSnapshot = React.useCallback(() => {
    if (suppressPendingQueue) return EMPTY_QUEUED_MESSAGES
    const next = activeSessionId
      ? getPendingSessionMessages(activeSessionId)
      : EMPTY_QUEUED_MESSAGES
    const prev = queuedMessagesSnapshotRef.current
    if (prev !== next && areQueuedMessagesEqual(prev, next)) {
      return prev
    }
    queuedMessagesSnapshotRef.current = next
    return next
  }, [activeSessionId, suppressPendingQueue])

  const queuedMessages = React.useSyncExternalStore(
    subscribePendingSessionMessages,
    getQueuedMessagesSnapshot,
    () => EMPTY_QUEUED_MESSAGES
  )

  React.useEffect(() => {
    if (activeSessionId && targetSessionId === activeSessionId) {
      void hydratePendingSessionQueue(activeSessionId)
    }
  }, [activeSessionId, targetSessionId])

  const isQueueDispatchPaused = React.useSyncExternalStore(
    subscribePendingSessionMessages,
    () =>
      !suppressPendingQueue && activeSessionId
        ? isPendingSessionDispatchPaused(activeSessionId)
        : false,
    () => false
  )

  const [editingQueueItemId, setEditingQueueItemId] = React.useState<string | null>(null)
  const [editingQueueText, setEditingQueueText] = React.useState('')
  const [editingQueueImages, setEditingQueueImages] = React.useState<ImageAttachment[]>([])
  const [queueClearConfirmOpen, setQueueClearConfirmOpen] = React.useState(false)

  const startEditQueuedMessage = React.useCallback((msg: PendingSessionMessageItem) => {
    setEditingQueueItemId(msg.id)
    setEditingQueueText(msg.text)
    setEditingQueueImages(cloneImageAttachments(msg.images))
  }, [])

  const cancelEditQueuedMessage = React.useCallback(() => {
    setEditingQueueItemId(null)
    setEditingQueueText('')
    setEditingQueueImages([])
  }, [])

  const removeQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      removePendingSessionMessage(activeSessionId, id)
      if (editingQueueItemId === id) {
        setEditingQueueItemId(null)
        setEditingQueueText('')
        setEditingQueueImages([])
      }
    },
    [activeSessionId, editingQueueItemId]
  )

  const addQueuedImages = React.useCallback(
    async (files: File[]) => {
      const originSessionId = activeSessionIdRef.current
      const results = await Promise.all(files.map(fileToImageAttachment))
      const valid = results.filter(Boolean) as ImageAttachment[]
      if (valid.length === 0) return
      if (!composerMountedRef.current || originSessionId !== activeSessionIdRef.current) return
      setEditingQueueImages((prev) => [...prev, ...valid])
    },
    [activeSessionIdRef, composerMountedRef]
  )

  const getPastedImageFiles = React.useCallback(
    (clipboardData: DataTransfer | null | undefined): File[] => {
      if (!clipboardData) return []
      return Array.from(clipboardData.items)
        .filter((item) => item.kind === 'file' && ACCEPTED_IMAGE_TYPES.includes(item.type))
        .map((item) => item.getAsFile())
        .filter(Boolean) as File[]
    },
    []
  )

  const removeQueuedImage = React.useCallback(
    (id: string) => {
      setEditingQueueImages((prev) => prev.filter((img) => img.id !== id))
      setPreviewImage((current) => (current?.id === id ? null : current))
    },
    [setPreviewImage]
  )

  const saveQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      const targetMessage = queuedMessages.find((msg) => msg.id === id)
      if (!targetMessage) return

      const nextDraft: EditableUserMessageDraft = {
        text: editingQueueText.trim(),
        images: cloneImageAttachments(editingQueueImages),
        command: targetMessage.command
      }

      if (!hasEditableDraftContent(nextDraft)) {
        removePendingSessionMessage(activeSessionId, id)
        setEditingQueueItemId(null)
        setEditingQueueText('')
        setEditingQueueImages([])
        return
      }

      updatePendingSessionMessageDraft(activeSessionId, id, nextDraft)
      setEditingQueueItemId(null)
      setEditingQueueText('')
      setEditingQueueImages([])
    },
    [activeSessionId, queuedMessages, editingQueueText, editingQueueImages]
  )

  const clearQueuedMessagesForActiveSession = React.useCallback(() => {
    if (!activeSessionId) return
    const cleared = clearPendingSessionMessages(activeSessionId)
    if (cleared === 0) return
    setQueueClearConfirmOpen(false)
    cancelEditQueuedMessage()
    toast.success(t('input.queueCleared', { defaultValue: 'Queued messages cleared' }))
  }, [activeSessionId, cancelEditQueuedMessage, t])

  const handleClearQueuedMessages = React.useCallback(() => {
    if (queuedMessages.length <= 1) {
      clearQueuedMessagesForActiveSession()
      return
    }
    setQueueClearConfirmOpen(true)
  }, [clearQueuedMessagesForActiveSession, queuedMessages.length])

  const resumeQueuedMessages = React.useCallback(() => {
    if (!activeSessionId) return
    dispatchNextQueuedMessageForSession(activeSessionId)
  }, [activeSessionId])

  const promoteQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      promotePendingSessionMessageForImmediateDispatch(activeSessionId, id)
    },
    [activeSessionId]
  )

  const quoteQueuedMessage = React.useCallback(
    (id: string) => {
      if (!activeSessionId) return
      const quoted = quotePendingSessionMessageIntoConversation(activeSessionId, id)
      if (!quoted) return
      if (editingQueueItemId === id) {
        setEditingQueueItemId(null)
        setEditingQueueText('')
        setEditingQueueImages([])
      }
      toast.success(t('input.queueQuoted', { defaultValue: 'Inserted into conversation' }))
    },
    [activeSessionId, editingQueueItemId, t]
  )

  const handleQueueEditPaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>): void => {
      const imageFiles = getPastedImageFiles(e.clipboardData)
      if (imageFiles.length === 0) return
      e.preventDefault()
      void addQueuedImages(imageFiles)
    },
    [addQueuedImages, getPastedImageFiles]
  )

  React.useEffect(() => {
    setEditingQueueItemId(null)
    setEditingQueueText('')
    setEditingQueueImages([])
    setQueueClearConfirmOpen(false)
  }, [activeSessionId])

  React.useEffect(() => {
    if (!editingQueueItemId) return
    if (queuedMessages.some((msg) => msg.id === editingQueueItemId)) return
    setEditingQueueItemId(null)
    setEditingQueueText('')
    setEditingQueueImages([])
  }, [queuedMessages, editingQueueItemId])

  React.useEffect(() => {
    if (!isStreaming) {
      cancelEditQueuedMessage()
    }
  }, [isStreaming, cancelEditQueuedMessage])

  React.useEffect(() => {
    if (queuedMessages.length > 0) return
    setQueueClearConfirmOpen(false)
  }, [queuedMessages.length])

  return {
    queuedMessages,
    isQueueDispatchPaused,
    editingQueueItemId,
    editingQueueText,
    setEditingQueueText,
    editingQueueImages,
    queueClearConfirmOpen,
    setQueueClearConfirmOpen,
    startEditQueuedMessage,
    cancelEditQueuedMessage,
    removeQueuedMessage,
    addQueuedImages,
    getPastedImageFiles,
    removeQueuedImage,
    saveQueuedMessage,
    clearQueuedMessagesForActiveSession,
    handleClearQueuedMessages,
    resumeQueuedMessages,
    promoteQueuedMessage,
    quoteQueuedMessage,
    handleQueueEditPaste
  }
}
