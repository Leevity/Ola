import * as React from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@renderer/stores/ui-store'
import { hasInputDraftContent, type InputDraftValue } from '@renderer/stores/input-draft-store'
import { cloneImageAttachments, type ImageAttachment } from '@renderer/lib/image-attachments'
import { selectFileTextToPlainText } from '@renderer/lib/select-file-tags'
import { deserializeEditorState, type SelectedFileItem } from '@renderer/lib/select-file-editor'
import type { FileAwareEditorHandle } from '../FileAwareEditor'
import { isReferenceOnlyDocument } from './input-area-helpers'

export function useInputAreaDraftSync({
  activeDraftKey,
  inputDraftHydrated,
  persistedDraft,
  isHomeComposer,
  isStreaming,
  disabled,
  workingFolder,
  text,
  finalSerializedText,
  attachedImages,
  selectedSkill,
  selectedFiles,
  draftConversationMode,
  rootRef,
  editorRef,
  draftSaveTimerRef,
  draftReadyKeyRef,
  draftAppliedKeyRef,
  restoredDraftNoticeKeysRef,
  draftSnapshotsRef,
  pendingSendDraftsRef,
  hydratePersistedDraft,
  setPersistedDraft,
  removePersistedDraft,
  applyEditorStateFromSerializedText,
  replaceSelectionWithText,
  setAttachedImages,
  setPreviewImage,
  setSelectedSkill,
  setHighlightedFileId,
  setEditorSelection
}: {
  activeDraftKey: string | null
  inputDraftHydrated: boolean
  persistedDraft: InputDraftValue | null
  isHomeComposer: boolean
  isStreaming: boolean
  disabled: boolean
  workingFolder?: string
  text: string
  finalSerializedText: string
  attachedImages: ImageAttachment[]
  selectedSkill: string | null
  selectedFiles: SelectedFileItem[]
  draftConversationMode?: InputDraftValue['conversationMode']
  rootRef: React.RefObject<HTMLDivElement | null>
  editorRef: React.RefObject<FileAwareEditorHandle | null>
  draftSaveTimerRef: React.RefObject<ReturnType<typeof setTimeout> | undefined>
  draftReadyKeyRef: React.RefObject<string | null>
  draftAppliedKeyRef: React.RefObject<string | null>
  restoredDraftNoticeKeysRef: React.RefObject<Set<string>>
  draftSnapshotsRef: React.RefObject<Record<string, InputDraftValue>>
  pendingSendDraftsRef: React.RefObject<Map<string, object>>
  hydratePersistedDraft: (key: string) => Promise<void>
  setPersistedDraft: (key: string, draft: InputDraftValue) => Promise<void>
  removePersistedDraft: (key: string) => Promise<void>
  applyEditorStateFromSerializedText: (nextText: string, baseFiles?: SelectedFileItem[]) => void
  replaceSelectionWithText: (
    replacement: string,
    selection?: { start: number; end: number },
    cursorOffset?: number,
    nextSelectedFiles?: SelectedFileItem[]
  ) => void
  setAttachedImages: React.Dispatch<React.SetStateAction<ImageAttachment[]>>
  setPreviewImage: React.Dispatch<React.SetStateAction<ImageAttachment | null>>
  setSelectedSkill: React.Dispatch<React.SetStateAction<string | null>>
  setHighlightedFileId: React.Dispatch<React.SetStateAction<string | null>>
  setEditorSelection: React.Dispatch<React.SetStateAction<{ start: number; end: number }>>
}): void {
  const { t } = useTranslation('chat')

  React.useEffect(() => {
    if (!activeDraftKey) return
    void hydratePersistedDraft(activeDraftKey).catch((error) => {
      console.warn('[InputDrafts] hydrate failed:', error)
    })

    return () => {
      clearTimeout(draftSaveTimerRef.current)
      if (draftReadyKeyRef.current !== activeDraftKey) return
      const draft = draftSnapshotsRef.current[activeDraftKey]
      if (
        !draft ||
        (!hasInputDraftContent(draft) && pendingSendDraftsRef.current.has(activeDraftKey))
      ) {
        return
      }
      const operation = hasInputDraftContent(draft)
        ? setPersistedDraft(activeDraftKey, draft)
        : removePersistedDraft(activeDraftKey)
      void operation.catch((error) => {
        console.warn('[InputDrafts] flush before scope switch failed:', error)
      })
    }
  }, [
    activeDraftKey,
    draftReadyKeyRef,
    draftSaveTimerRef,
    draftSnapshotsRef,
    hydratePersistedDraft,
    pendingSendDraftsRef,
    removePersistedDraft,
    setPersistedDraft
  ])

  React.useEffect(() => {
    if (!inputDraftHydrated) return
    if (draftAppliedKeyRef.current === activeDraftKey) return

    clearTimeout(draftSaveTimerRef.current)
    const persistedText = persistedDraft?.text ?? ''
    const persistedSelectedFiles = persistedDraft?.selectedFiles ?? []
    const shouldResetHomeReferenceDraft =
      isHomeComposer &&
      !persistedDraft?.skill &&
      (persistedDraft?.images?.length ?? 0) === 0 &&
      isReferenceOnlyDocument(
        deserializeEditorState(persistedText, workingFolder, persistedSelectedFiles).document
      )

    draftReadyKeyRef.current = null
    draftAppliedKeyRef.current = activeDraftKey
    applyEditorStateFromSerializedText(
      shouldResetHomeReferenceDraft ? '' : persistedText,
      shouldResetHomeReferenceDraft ? [] : persistedSelectedFiles
    )
    setAttachedImages(persistedDraft?.images ? cloneImageAttachments(persistedDraft.images) : [])
    setPreviewImage(null)
    setSelectedSkill(persistedDraft?.skill ?? null)
    if (
      activeDraftKey &&
      persistedDraft &&
      hasInputDraftContent(persistedDraft) &&
      !shouldResetHomeReferenceDraft &&
      !restoredDraftNoticeKeysRef.current.has(activeDraftKey)
    ) {
      restoredDraftNoticeKeysRef.current.add(activeDraftKey)
      toast.info(t('input.draftRestored'))
    }
    setHighlightedFileId(null)
    setEditorSelection({ start: 0, end: 0 })

    const rafId = window.requestAnimationFrame(() => {
      draftReadyKeyRef.current = activeDraftKey
    })

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [
    activeDraftKey,
    applyEditorStateFromSerializedText,
    draftAppliedKeyRef,
    draftReadyKeyRef,
    draftSaveTimerRef,
    inputDraftHydrated,
    isHomeComposer,
    persistedDraft,
    restoredDraftNoticeKeysRef,
    setAttachedImages,
    setEditorSelection,
    setHighlightedFileId,
    setPreviewImage,
    setSelectedSkill,
    t,
    workingFolder
  ])

  React.useEffect(() => {
    if (isStreaming || disabled || !inputDraftHydrated) return

    const rafId = window.requestAnimationFrame(() => {
      if (activeDraftKey && draftReadyKeyRef.current !== activeDraftKey) return

      const activeElement = document.activeElement
      if (
        activeElement &&
        activeElement !== document.body &&
        !rootRef.current?.contains(activeElement)
      ) {
        return
      }

      editorRef.current?.focus()
    })

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [
    activeDraftKey,
    disabled,
    draftReadyKeyRef,
    editorRef,
    inputDraftHydrated,
    isStreaming,
    rootRef
  ])

  React.useEffect(() => {
    if (!activeDraftKey || !inputDraftHydrated) return
    if (draftReadyKeyRef.current !== activeDraftKey) return

    clearTimeout(draftSaveTimerRef.current)
    draftSaveTimerRef.current = setTimeout(() => {
      const nextDraft = {
        text: finalSerializedText,
        images: cloneImageAttachments(attachedImages),
        skill: selectedSkill,
        selectedFiles: selectedFiles.map((file) => ({ ...file })),
        ...(draftConversationMode && { conversationMode: draftConversationMode })
      }

      if (hasInputDraftContent(nextDraft)) {
        void setPersistedDraft(activeDraftKey, nextDraft).catch((error) => {
          console.warn('[InputDrafts] save failed:', error)
        })
        return
      }

      if (!pendingSendDraftsRef.current.has(activeDraftKey)) {
        void removePersistedDraft(activeDraftKey).catch((error) => {
          console.warn('[InputDrafts] delete failed:', error)
        })
      }
    }, 400)

    return () => clearTimeout(draftSaveTimerRef.current)
  }, [
    activeDraftKey,
    attachedImages,
    draftConversationMode,
    draftReadyKeyRef,
    draftSaveTimerRef,
    finalSerializedText,
    inputDraftHydrated,
    pendingSendDraftsRef,
    removePersistedDraft,
    selectedFiles,
    selectedSkill,
    setPersistedDraft
  ])

  const pendingInsert = useUIStore((s) => s.pendingInsertText)
  React.useEffect(() => {
    if (!pendingInsert || !inputDraftHydrated) return

    const selection = editorRef.current?.getSelectionOffsets() ?? {
      start: text.length,
      end: text.length
    }
    const pendingPlainText = selectFileTextToPlainText(pendingInsert)
    const needsPrefix =
      selection.start === selection.end &&
      selection.start > 0 &&
      text.trim().length > 0 &&
      !/\s$/.test(text.slice(0, selection.start)) &&
      pendingPlainText.length > 0 &&
      !/^\s/.test(pendingPlainText)

    replaceSelectionWithText(`${needsPrefix ? ' ' : ''}${pendingInsert}`, selection)
    useUIStore.getState().setPendingInsertText(null)
  }, [editorRef, inputDraftHydrated, pendingInsert, replaceSelectionWithText, text])
}
