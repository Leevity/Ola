import * as React from 'react'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import {
  extractTrailingFileToken,
  getHotFiles,
  matchesSearchResultPath,
  matchHotFile,
  recordHotFile,
  type HotFile,
  type TrailingFileToken
} from './hot-files'

interface FileSearchItemLike {
  path: string
}

export interface HotFileHintCandidate {
  token: TrailingFileToken
  file: HotFile
}

interface UseHotFileHintOptions {
  projectScoped: boolean
  workspaceId: string
  workingFolder?: string | null
  text: string
  selection: { start: number; end: number }
  disabled: boolean
  fileMenuOpen: boolean
  slashMenuOpen: boolean
  hasActiveFileMention: boolean
  onAcceptValidatedFile: (filePath: string, range: { start: number; end: number }) => void
}

export function useHotFileHint(options: UseHotFileHintOptions) {
  const {
    projectScoped,
    workspaceId,
    workingFolder,
    text,
    selection,
    disabled,
    fileMenuOpen,
    slashMenuOpen,
    hasActiveFileMention,
    onAcceptValidatedFile
  } = options

  const [focused, setFocused] = React.useState(false)
  const [composing, setComposing] = React.useState(false)
  const [suppressedText, setSuppressedText] = React.useState<string | null>(null)
  const [hotVersion, setHotVersion] = React.useState(0)

  const draftRevisionRef = React.useRef(0)
  const prevTextRef = React.useRef(text)
  if (prevTextRef.current !== text) {
    prevTextRef.current = text
    draftRevisionRef.current += 1
    if (suppressedText !== null) {
      setSuppressedText(null)
    }
  }

  const selectionRef = React.useRef(selection)
  selectionRef.current = selection

  const onAcceptRef = React.useRef(onAcceptValidatedFile)
  onAcceptRef.current = onAcceptValidatedFile

  const candidate = React.useMemo<HotFileHintCandidate | null>(() => {
    void hotVersion
    if (
      !projectScoped ||
      !workingFolder ||
      disabled ||
      !focused ||
      composing ||
      fileMenuOpen ||
      slashMenuOpen ||
      hasActiveFileMention
    ) {
      return null
    }
    if (suppressedText === text) return null
    const token = extractTrailingFileToken(text, selection.start, selection.end)
    if (!token) return null
    const files = getHotFiles(workspaceId, workingFolder)
    const matched = matchHotFile(token.token, files)
    return matched ? { token, file: matched } : null
  }, [
    composing,
    disabled,
    fileMenuOpen,
    focused,
    hasActiveFileMention,
    hotVersion,
    projectScoped,
    selection.end,
    selection.start,
    slashMenuOpen,
    suppressedText,
    text,
    workingFolder,
    workspaceId
  ])

  const candidateRef = React.useRef<HotFileHintCandidate | null>(candidate)
  candidateRef.current = candidate

  const recordSelectedFile = React.useCallback(
    (filePath: string) => {
      if (!projectScoped || !workingFolder) return
      const recorded = recordHotFile({ workspaceId, root: workingFolder, filePath })
      if (recorded) setHotVersion((v) => v + 1)
    },
    [projectScoped, workingFolder, workspaceId]
  )

  const dismiss = React.useCallback(() => {
    setSuppressedText(prevTextRef.current)
  }, [])

  const acceptCurrentCandidate = React.useCallback((): boolean => {
    const current = candidateRef.current
    if (!current || !workingFolder) return false

    const expectedRevision = draftRevisionRef.current
    const expectedSelection = { ...selectionRef.current }
    const range = { start: current.token.start, end: current.token.end }
    const targetRelativePath = current.file.relativePath
    const targetRoot = workingFolder

    void ipcClient
      .invoke('fs:search-files', {
        path: targetRoot,
        query: targetRelativePath,
        limit: 20
      })
      .then((result) => {
        if (!Array.isArray(result)) return
        if (draftRevisionRef.current !== expectedRevision) return
        if (
          selectionRef.current.start !== expectedSelection.start ||
          selectionRef.current.end !== expectedSelection.end
        ) {
          return
        }
        const paths = (result as FileSearchItemLike[])
          .map((item) => item?.path)
          .filter((value): value is string => typeof value === 'string')
        const matchedPath = matchesSearchResultPath(targetRelativePath, targetRoot, paths)
        if (!matchedPath) return
        onAcceptRef.current(matchedPath, range)
      })
      .catch(() => undefined)

    return true
  }, [workingFolder])

  return {
    candidate,
    candidateRef,
    recordSelectedFile,
    dismiss,
    acceptCurrentCandidate,
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false)
  }
}
