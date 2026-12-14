import * as React from 'react'
import { isImeCommitKey } from '@renderer/lib/keyboard-composition'
import { arbitrateComposerKey } from '@renderer/lib/recommendation/assist-policy'
import type { SelectedFileItem } from '@renderer/lib/select-file-editor'
import type { FileAwareEditorHandle } from '../FileAwareEditor'
import type { FileSearchItem, SlashSuggestionItem } from './input-area-helpers'

export function useInputAreaKeyDown({
  compositionEndedAtRef,
  editorRef,
  isOptimizing,
  fileMenuOpen,
  slashMenuOpen,
  hotFileHint,
  hintRef,
  fileSearchResults,
  selectedFileSearchIndex,
  setSelectedFileSearchIndex,
  filteredSlashSuggestions,
  selectedSlashIndex,
  setSelectedSlashIndex,
  activeFileMention,
  insertSelectedFile,
  applySlashSuggestion,
  dismissHint,
  acceptSuggestion,
  applyEditorStateFromSerializedText,
  selectedFiles,
  focusInputAtEnd,
  handleRecommendationSelectionChange,
  setEditorSelection,
  handleSend
}: {
  compositionEndedAtRef: React.RefObject<number>
  editorRef: React.RefObject<FileAwareEditorHandle | null>
  isOptimizing: boolean
  fileMenuOpen: boolean
  slashMenuOpen: boolean
  hotFileHint: {
    candidateRef: React.RefObject<unknown>
    dismiss: () => void
    acceptCurrentCandidate: () => boolean
  }
  hintRef: React.RefObject<unknown>
  fileSearchResults: FileSearchItem[]
  selectedFileSearchIndex: number
  setSelectedFileSearchIndex: React.Dispatch<React.SetStateAction<number>>
  filteredSlashSuggestions: SlashSuggestionItem[]
  selectedSlashIndex: number
  setSelectedSlashIndex: React.Dispatch<React.SetStateAction<number>>
  activeFileMention: { start: number; end: number; query: string } | null
  insertSelectedFile: (filePath: string) => void
  applySlashSuggestion: (item: SlashSuggestionItem) => void
  dismissHint: () => void
  acceptSuggestion: () => string | null
  applyEditorStateFromSerializedText: (nextText: string, baseFiles?: SelectedFileItem[]) => void
  selectedFiles: SelectedFileItem[]
  focusInputAtEnd: () => void
  handleRecommendationSelectionChange: () => void
  setEditorSelection: React.Dispatch<React.SetStateAction<{ start: number; end: number }>>
  handleSend: () => void
}) {
  return React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      const action = arbitrateComposerKey({
        isComposing: isImeCommitKey(e, compositionEndedAtRef.current),
        isOptimizing,
        fileMenuOpen,
        slashMenuOpen,
        hasHotFile: Boolean(hotFileHint.candidateRef.current),
        hasModelHint: Boolean(hintRef.current),
        key: e.key,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey
      })

      if (action === 'ime_or_busy') return

      if (action === 'file_menu') {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowDown') {
          e.preventDefault()
          setSelectedFileSearchIndex((prev) =>
            fileSearchResults.length === 0 ? 0 : (prev + 1) % fileSearchResults.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowUp') {
          e.preventDefault()
          setSelectedFileSearchIndex((prev) =>
            fileSearchResults.length === 0
              ? 0
              : (prev - 1 + fileSearchResults.length) % fileSearchResults.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'Tab' || e.key === 'Enter')) {
          const selectedFile = fileSearchResults[selectedFileSearchIndex]
          if (selectedFile) {
            e.preventDefault()
            insertSelectedFile(selectedFile.path)
            return
          }
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'Escape') {
          e.preventDefault()
          const nextCursor = activeFileMention?.start ?? 0
          editorRef.current?.focus()
          editorRef.current?.setSelectionOffsets(nextCursor, nextCursor)
          setEditorSelection({ start: nextCursor, end: nextCursor })
          handleRecommendationSelectionChange()
          return
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          handleSend()
        }
        return
      }

      if (action === 'slash_menu') {
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowDown') {
          e.preventDefault()
          setSelectedSlashIndex((prev) =>
            filteredSlashSuggestions.length === 0 ? 0 : (prev + 1) % filteredSlashSuggestions.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowUp') {
          e.preventDefault()
          setSelectedSlashIndex((prev) =>
            filteredSlashSuggestions.length === 0
              ? 0
              : (prev - 1 + filteredSlashSuggestions.length) % filteredSlashSuggestions.length
          )
          return
        }
        if (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'Tab' || e.key === 'Enter')) {
          const selectedSuggestion = filteredSlashSuggestions[selectedSlashIndex]
          if (selectedSuggestion) {
            e.preventDefault()
            applySlashSuggestion(selectedSuggestion)
            return
          }
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          handleSend()
        }
        return
      }

      if (action === 'dismiss_hint') {
        e.preventDefault()
        if (hotFileHint.candidateRef.current) {
          hotFileHint.dismiss()
        } else {
          dismissHint()
        }
        return
      }

      if (action === 'accept_file') {
        if (hotFileHint.acceptCurrentCandidate()) {
          e.preventDefault()
        }
        return
      }

      if (action === 'accept_model') {
        const acceptedSuggestion = acceptSuggestion()
        if (acceptedSuggestion) {
          e.preventDefault()
          applyEditorStateFromSerializedText(acceptedSuggestion, selectedFiles)
          requestAnimationFrame(() => {
            focusInputAtEnd()
            handleRecommendationSelectionChange()
          })
        }
        return
      }

      if (action === 'send') {
        e.preventDefault()
        handleSend()
      }
    },
    [
      compositionEndedAtRef,
      editorRef,
      isOptimizing,
      fileMenuOpen,
      slashMenuOpen,
      hotFileHint,
      hintRef,
      fileSearchResults,
      selectedFileSearchIndex,
      setSelectedFileSearchIndex,
      filteredSlashSuggestions,
      selectedSlashIndex,
      setSelectedSlashIndex,
      activeFileMention,
      insertSelectedFile,
      applySlashSuggestion,
      dismissHint,
      acceptSuggestion,
      applyEditorStateFromSerializedText,
      selectedFiles,
      focusInputAtEnd,
      handleRecommendationSelectionChange,
      setEditorSelection,
      handleSend
    ]
  )
}
