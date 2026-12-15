import * as React from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { fileToImageAttachment, type ImageAttachment } from '@renderer/lib/image-attachments'
import { createSelectFileToken } from '@renderer/lib/select-file-tags'
import { ensureSelectedFile, type SelectedFileItem } from '@renderer/lib/select-file-editor'
import { getDroppedLocalPaths } from '@renderer/lib/drag-folder'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import type { FileAwareEditorHandle } from '../FileAwareEditor'
import {
  INTERNAL_FILE_DRAG_MIME,
  createImageAttachmentId,
  getImageMediaTypeForPath
} from './input-area-helpers'

export function useInputAreaAttachments({
  inputDraftHydrated,
  composerMountedRef,
  composerScopeRef,
  editorRef,
  selectedFilesRef,
  editorSelection,
  workingFolder,
  openFilePreview,
  getPastedImageFiles,
  replaceSelectionWithText,
  setAttachedImages,
  setPreviewImage,
  setPendingImageReads,
  setHighlightedFileId
}: {
  inputDraftHydrated: boolean
  composerMountedRef: React.RefObject<boolean>
  composerScopeRef: React.RefObject<{ scope: string; generation: number }>
  editorRef: React.RefObject<FileAwareEditorHandle | null>
  selectedFilesRef: React.RefObject<SelectedFileItem[]>
  editorSelection: { start: number; end: number }
  workingFolder?: string
  openFilePreview: (filePath: string) => void
  getPastedImageFiles: (clipboardData: DataTransfer | null | undefined) => File[]
  replaceSelectionWithText: (
    replacement: string,
    selection?: { start: number; end: number },
    cursorOffset?: number,
    nextSelectedFiles?: SelectedFileItem[]
  ) => void
  setAttachedImages: React.Dispatch<React.SetStateAction<ImageAttachment[]>>
  setPreviewImage: React.Dispatch<React.SetStateAction<ImageAttachment | null>>
  setPendingImageReads: React.Dispatch<React.SetStateAction<number>>
  setHighlightedFileId: React.Dispatch<React.SetStateAction<string | null>>
}) {
  const { t } = useTranslation('chat')
  const [dragging, setDragging] = React.useState(false)

  const addImages = React.useCallback(
    async (files: File[]) => {
      if (files.length === 0 || !inputDraftHydrated) return
      const originScope = composerScopeRef.current

      setPendingImageReads((prev) => prev + files.length)
      try {
        const results = await Promise.all(files.map(fileToImageAttachment))
        const valid = results.filter(Boolean) as ImageAttachment[]
        if (valid.length === 0) return

        const stillInScope = composerMountedRef.current && composerScopeRef.current === originScope
        if (stillInScope) {
          setAttachedImages((prev) => [...prev, ...valid])
          return
        }
        console.warn('[InputDrafts] discarded attachment read after composer scope changed')
      } finally {
        setPendingImageReads((prev) => Math.max(0, prev - files.length))
      }
    },
    [
      composerMountedRef,
      composerScopeRef,
      inputDraftHydrated,
      setAttachedImages,
      setPendingImageReads
    ]
  )

  const removeImage = React.useCallback(
    (id: string) => {
      setAttachedImages((prev) => prev.filter((img) => img.id !== id))
      setPreviewImage((current) => (current?.id === id ? null : current))
    },
    [setAttachedImages, setPreviewImage]
  )

  const readImagePathAsAttachment = React.useCallback(
    async (filePath: string): Promise<ImageAttachment | null> => {
      const mediaType = getImageMediaTypeForPath(filePath)
      if (!mediaType) return null

      const result = (await ipcClient.invoke(IPC.FS_READ_FILE_BINARY, { path: filePath })) as {
        data?: string
        error?: string
      }
      if (result.error || !result.data) {
        console.warn('[InputArea] Failed to read selected image:', result.error ?? filePath)
        return null
      }

      return {
        id: createImageAttachmentId(),
        dataUrl: `data:${mediaType};base64,${result.data}`,
        mediaType
      }
    },
    []
  )

  const addFilesToEditor = React.useCallback(
    (filePaths: string[], selection?: { start: number; end: number }) => {
      const nextSelection = selection ??
        editorRef.current?.getSelectionOffsets() ?? {
          start: editorSelection.start,
          end: editorSelection.end
        }
      const filesToInsert: SelectedFileItem[] = []
      let mergedFiles = selectedFilesRef.current

      for (const filePath of filePaths) {
        const ensured = ensureSelectedFile(mergedFiles, filePath, workingFolder)
        mergedFiles = ensured.files
        if (ensured.file) {
          filesToInsert.push(ensured.file)
        }
      }

      if (filesToInsert.length === 0) return

      const replacement = filesToInsert
        .map((file) => createSelectFileToken(file.sendPath))
        .filter(Boolean)
        .join('\n')

      replaceSelectionWithText(replacement, nextSelection, 0, mergedFiles)
    },
    [
      editorRef,
      editorSelection.end,
      editorSelection.start,
      replaceSelectionWithText,
      selectedFilesRef,
      workingFolder
    ]
  )

  const handleAttachMedia = React.useCallback(async (): Promise<void> => {
    if (!inputDraftHydrated) return
    const originScope = composerScopeRef.current
    const stillInScope = (): boolean =>
      composerMountedRef.current && composerScopeRef.current === originScope
    try {
      const result = (await ipcClient.invoke(IPC.FS_SELECT_FILE, {
        multiSelections: true,
        filters: [
          {
            name: t('input.mediaFilter'),
            extensions: [
              'png',
              'jpg',
              'jpeg',
              'gif',
              'webp',
              'md',
              'txt',
              'docx',
              'pdf',
              'html',
              'csv',
              'json',
              'xml',
              'yaml',
              'yml',
              'ts',
              'js',
              'tsx',
              'jsx'
            ]
          },
          { name: t('input.allFilesFilter'), extensions: ['*'] }
        ]
      })) as { canceled?: boolean; path?: string; paths?: string[] }

      if (!stillInScope()) return
      const paths = Array.from(
        new Set(
          (Array.isArray(result.paths) && result.paths.length > 0
            ? result.paths
            : result.path
              ? [result.path]
              : []
          ).filter((filePath): filePath is string => Boolean(filePath))
        )
      )
      if (result.canceled || paths.length === 0) return

      const imagePaths = paths.filter((filePath) => Boolean(getImageMediaTypeForPath(filePath)))
      const filePaths = paths.filter((filePath) => !imagePaths.includes(filePath))
      const imageFallbackPaths: string[] = []

      if (imagePaths.length > 0) {
        setPendingImageReads((prev) => prev + imagePaths.length)
        try {
          const images = await Promise.all(
            imagePaths.map(async (filePath) => {
              const attachment = await readImagePathAsAttachment(filePath)
              if (!attachment) imageFallbackPaths.push(filePath)
              return attachment
            })
          )
          if (!stillInScope()) return
          const validImages = images.filter((image): image is ImageAttachment => Boolean(image))
          if (validImages.length > 0) {
            setAttachedImages((prev) => [...prev, ...validImages])
          }
        } finally {
          setPendingImageReads((prev) => Math.max(0, prev - imagePaths.length))
        }
      }

      const pathsForFileReferences = [...filePaths, ...imageFallbackPaths]
      if (pathsForFileReferences.length > 0) {
        addFilesToEditor(pathsForFileReferences)
      }
    } catch (error) {
      console.error('[InputArea] Failed to attach media:', error)
      toast.error(t('input.attachMediaFailed'))
    }
  }, [
    addFilesToEditor,
    composerMountedRef,
    composerScopeRef,
    inputDraftHydrated,
    readImagePathAsAttachment,
    setAttachedImages,
    setPendingImageReads,
    t
  ])

  const handlePreviewFile = React.useCallback(
    (fileId: string) => {
      const file = selectedFilesRef.current.find((item) => item.id === fileId)
      if (file) {
        openFilePreview(file.previewPath)
      }
    },
    [openFilePreview, selectedFilesRef]
  )

  const handleLocateFileReference = React.useCallback(
    (fileId: string) => {
      setHighlightedFileId(fileId)
      editorRef.current?.scrollToReference(fileId)
      editorRef.current?.focus()
    },
    [editorRef, setHighlightedFileId]
  )

  const handlePaste = React.useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>): void => {
      const imageFiles = getPastedImageFiles(e.clipboardData)

      if (imageFiles.length > 0) {
        e.preventDefault()
        void addImages(imageFiles)
        return
      }

      const plainText = e.clipboardData.getData('text/plain')
      if (!plainText) return

      e.preventDefault()
      const selection = editorRef.current?.getSelectionOffsets() ?? editorSelection
      replaceSelectionWithText(plainText, selection)
    },
    [addImages, editorRef, editorSelection, getPastedImageFiles, replaceSelectionWithText]
  )

  const getDraggedFilePaths = React.useCallback((dataTransfer: DataTransfer | null): string[] => {
    if (!dataTransfer) return []
    const payload = dataTransfer.getData(INTERNAL_FILE_DRAG_MIME)
    if (!payload) return []

    try {
      const parsed = JSON.parse(payload)
      if (!Array.isArray(parsed)) return []
      return parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
    } catch {
      return []
    }
  }, [])

  const handleDropFiles = React.useCallback(
    (dataTransfer: DataTransfer | null) => {
      if (!dataTransfer || dataTransfer.files.length === 0) return
      const paths = getDroppedLocalPaths(dataTransfer)
      const fallbackPaths = Array.from(dataTransfer.files)
        .map((f) => (f as File & { path?: string }).path)
        .filter((filePath): filePath is string => Boolean(filePath))
      const uniquePaths = Array.from(new Set([...paths, ...fallbackPaths]))

      if (uniquePaths.length > 0) {
        addFilesToEditor(uniquePaths)
      }
    },
    [addFilesToEditor]
  )

  const handleDragOver = React.useCallback((e: React.DragEvent<HTMLDivElement>): void => {
    const transfer = e.dataTransfer
    const types = Array.from(transfer?.types ?? [])
    const canHandle = types.includes('Files') || types.includes(INTERNAL_FILE_DRAG_MIME)
    if (!canHandle) return
    e.preventDefault()
    if (transfer) {
      transfer.dropEffect = 'copy'
    }
    setDragging(true)
  }, [])

  const handleDragLeave = React.useCallback((e: React.DragEvent<HTMLDivElement>): void => {
    const nextTarget = e.relatedTarget as Node | null
    if (nextTarget && e.currentTarget.contains(nextTarget)) return
    setDragging(false)
  }, [])

  const handleDropWrapped = React.useCallback(
    (e: React.DragEvent<HTMLDivElement>): void => {
      const draggedPaths = getDraggedFilePaths(e.dataTransfer)
      const hasNativeFiles = (e.dataTransfer?.files?.length ?? 0) > 0
      if (draggedPaths.length === 0 && !hasNativeFiles) return
      e.preventDefault()
      setDragging(false)
      if (draggedPaths.length > 0) {
        addFilesToEditor(draggedPaths)
        return
      }
      handleDropFiles(e.dataTransfer ?? null)
    },
    [addFilesToEditor, getDraggedFilePaths, handleDropFiles]
  )

  return {
    dragging,
    addImages,
    removeImage,
    addFilesToEditor,
    handleAttachMedia,
    handlePreviewFile,
    handleLocateFileReference,
    handlePaste,
    handleDragOver,
    handleDragLeave,
    handleDropWrapped
  }
}
