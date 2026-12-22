import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useSkillsStore } from '@renderer/stores/skills-store'
import { resolvePluginsForProject, useAppPluginStore } from '@renderer/stores/app-plugin-store'
import { useShallow } from 'zustand/react/shallow'
import { listCommands, type CommandCatalogItem } from '@renderer/lib/commands/command-loader'
import { useHotFileHint } from '@renderer/lib/recommendation/use-hot-file-hint'
import { APP_PLUGIN_DESCRIPTORS, type AppPluginId } from '@renderer/lib/app-plugin/types'
import {
  createSelectAgentTag,
  createSelectFileToken,
  getSelectFileMentionQuery,
  type SelectAgentTargetKind
} from '@renderer/lib/select-file-tags'
import {
  createPluginReferenceNode,
  createTextReplacementNode,
  ensureSelectedFile,
  replaceEditorRange,
  type EditorDocumentNode,
  type SelectedFileItem
} from '@renderer/lib/select-file-editor'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { resolveAvailableExternalAcpAgents } from '../../../../../shared/acp/config'
import type { FileAwareEditorHandle } from '../FileAwareEditor'
import {
  BUILTIN_SLASH_COMMANDS,
  MAX_SLASH_COMMAND_RESULTS,
  getAppPluginPromptContent,
  getSlashCommandQuery,
  scoreSlashCommand,
  type AppPluginPromptItem,
  type FileSearchItem,
  type MentionSuggestionItem,
  type SlashSuggestionItem
} from './input-area-helpers'

export function useInputAreaSlashAndFiles({
  rootRef,
  editorRef,
  documentRef,
  selectedFilesRef,
  text,
  editorSelection,
  selectedFiles,
  activeWorkspaceId,
  activeProjectId,
  workingFolder,
  projectScoped,
  disabled,
  isOptimizing,
  setSelectedSkill,
  setDocumentNodes,
  setSelectedFiles,
  applyEditorStateFromSerializedText,
  focusInputAtEnd,
  replaceSelectionWithText
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  editorRef: React.RefObject<FileAwareEditorHandle | null>
  documentRef: React.RefObject<EditorDocumentNode[]>
  selectedFilesRef: React.RefObject<SelectedFileItem[]>
  text: string
  editorSelection: { start: number; end: number }
  selectedFiles: SelectedFileItem[]
  activeWorkspaceId: string
  activeProjectId: string | null | undefined
  workingFolder?: string
  projectScoped: boolean
  disabled: boolean
  isOptimizing: boolean
  setSelectedSkill: React.Dispatch<React.SetStateAction<string | null>>
  setDocumentNodes: React.Dispatch<React.SetStateAction<EditorDocumentNode[]>>
  setSelectedFiles: React.Dispatch<React.SetStateAction<SelectedFileItem[]>>
  applyEditorStateFromSerializedText: (nextText: string, baseFiles?: SelectedFileItem[]) => void
  focusInputAtEnd: () => void
  replaceSelectionWithText: (
    replacement: string,
    selection?: { start: number; end: number },
    cursorOffset?: number,
    nextSelectedFiles?: SelectedFileItem[]
  ) => void
}) {
  const { t } = useTranslation('chat')
  const [slashCommands, setSlashCommands] = React.useState<CommandCatalogItem[]>([])
  const [slashCommandsLoading, setSlashCommandsLoading] = React.useState(false)
  const [selectedSlashIndex, setSelectedSlashIndex] = React.useState(0)
  const [fileSearchResults, setFileSearchResults] = React.useState<FileSearchItem[]>([])
  const [fileSearchLoading, setFileSearchLoading] = React.useState(false)
  const [selectedFileSearchIndex, setSelectedFileSearchIndex] = React.useState(0)
  const [acpAgents, setAcpAgents] = React.useState<
    Array<{ id: string; name: string; permissionMode?: string; description?: string }>
  >([])
  const [subAgents, setSubAgents] = React.useState<Array<{ name: string; description?: string }>>(
    []
  )
  const [agentsLoading, setAgentsLoading] = React.useState(false)

  const { installedSkills, skillsLoading, loadSkills } = useSkillsStore(
    useShallow((s) => ({
      installedSkills: s.skills,
      skillsLoading: s.loading,
      loadSkills: s.loadSkills
    }))
  )
  const pluginsByProject = useAppPluginStore((s) => s.pluginsByProject)

  const activeFileMention = React.useMemo(() => {
    if (editorSelection.start === editorSelection.end) {
      const selectionMention = getSelectFileMentionQuery(text, editorSelection.end)
      if (selectionMention) return selectionMention
    }
    return getSelectFileMentionQuery(text, text.length)
  }, [editorSelection.end, editorSelection.start, text])

  const fileQuery = activeFileMention?.query.trim() ?? ''
  const fileMenuOpen = Boolean(activeFileMention)
  const slashQuery = React.useMemo(() => getSlashCommandQuery(text), [text])

  const availableAppPlugins = React.useMemo<AppPluginPromptItem[]>(() => {
    const projectPlugins = resolvePluginsForProject(pluginsByProject, activeProjectId)

    return APP_PLUGIN_DESCRIPTORS.filter((descriptor) => !descriptor.hidden)
      .map((descriptor) => {
        const plugin = projectPlugins.find((item) => item.id === descriptor.id)
        if (!plugin?.enabled) return null

        return {
          id: descriptor.id,
          title: t(`plugin.items.${descriptor.id}.title`, {
            ns: 'settings',
            defaultValue: descriptor.id
          }),
          description: t(`plugin.items.${descriptor.id}.description`, {
            ns: 'settings',
            defaultValue: ''
          })
        }
      })
      .filter((item): item is AppPluginPromptItem => item !== null)
  }, [activeProjectId, pluginsByProject, t])

  const filteredSlashSuggestions = React.useMemo(() => {
    const query = slashQuery ?? ''
    const suggestionsByIdentity = new Map<string, SlashSuggestionItem>()

    for (const command of [...BUILTIN_SLASH_COMMANDS, ...slashCommands]) {
      suggestionsByIdentity.set(`command:${command.name.toLowerCase()}`, {
        key: `command:${command.name}`,
        name: command.name,
        summary: command.summary,
        kind: 'command'
      })
    }

    for (const plugin of availableAppPlugins) {
      suggestionsByIdentity.set(`plugin:${plugin.id}`, {
        key: `plugin:${plugin.id}`,
        name: plugin.id,
        label: plugin.title,
        summary: plugin.description,
        kind: 'plugin',
        pluginId: plugin.id
      })
    }

    const appPluginIds = new Set(
      APP_PLUGIN_DESCRIPTORS.filter((descriptor) => !descriptor.hidden).map(
        (descriptor) => descriptor.id
      )
    )
    for (const skill of installedSkills) {
      if (appPluginIds.has(skill.name as AppPluginId)) continue
      suggestionsByIdentity.set(`skill:${skill.name.toLowerCase()}`, {
        key: `skill:${skill.name}`,
        name: skill.name,
        summary: skill.description,
        kind: 'skill'
      })
    }

    return [...suggestionsByIdentity.values()]
      .map((item) => ({ item, score: scoreSlashCommand(item.name, query) }))
      .filter((item) => Number.isFinite(item.score))
      .sort((left, right) => {
        if (left.score !== right.score) return left.score - right.score
        if (left.item.kind !== right.item.kind) {
          const order = { command: 0, plugin: 1, skill: 2 }
          return order[left.item.kind] - order[right.item.kind]
        }
        return left.item.name.localeCompare(right.item.name, undefined, {
          sensitivity: 'base'
        })
      })
      .slice(0, MAX_SLASH_COMMAND_RESULTS)
      .map((item) => item.item)
  }, [availableAppPlugins, installedSkills, slashCommands, slashQuery])

  const slashMenuOpen = slashQuery !== null
  const slashSuggestionsLoading = slashCommandsLoading || skillsLoading

  React.useEffect(() => {
    if (!slashMenuOpen) {
      setSelectedSlashIndex(0)
      setSlashCommandsLoading(false)
      return
    }

    let cancelled = false
    setSlashCommandsLoading(true)

    void Promise.all([listCommands(), loadSkills()])
      .then(([commands]) => {
        if (cancelled) return
        setSlashCommands(commands)
      })
      .finally(() => {
        if (cancelled) return
        setSlashCommandsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [loadSkills, slashMenuOpen])

  React.useEffect(() => {
    setSelectedSlashIndex(0)
  }, [slashQuery])

  React.useEffect(() => {
    setSelectedFileSearchIndex(0)
  }, [fileQuery])

  React.useEffect(() => {
    if (!fileMenuOpen || fileSearchResults.length === 0) return
    const frame = requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-file-suggestion-index="${selectedFileSearchIndex}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [fileMenuOpen, fileSearchResults.length, rootRef, selectedFileSearchIndex])

  React.useEffect(() => {
    if (!slashMenuOpen || filteredSlashSuggestions.length === 0) return
    const frame = requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-slash-suggestion-index="${selectedSlashIndex}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [filteredSlashSuggestions.length, rootRef, selectedSlashIndex, slashMenuOpen])

  React.useEffect(() => {
    if (!fileMenuOpen) {
      setAgentsLoading(false)
      return
    }
    let cancelled = false
    setAgentsLoading(true)
    void Promise.all([
      ipcClient.invoke(IPC.ACP_CATALOG_LIST).catch(() => null),
      ipcClient.invoke('agents:list').catch(() => null)
    ])
      .then(([catalogPayload, subAgentsPayload]) => {
        if (cancelled) return
        const { externalAgents: nextAcp } = resolveAvailableExternalAcpAgents(catalogPayload)
        const nextSubAgents = Array.isArray(subAgentsPayload)
          ? (subAgentsPayload as Array<{ name?: unknown; description?: unknown }>)
              .filter(
                (item): item is { name: string; description?: string } =>
                  typeof item?.name === 'string'
              )
              .map((item) => ({
                name: item.name,
                ...(typeof item.description === 'string' ? { description: item.description } : {})
              }))
          : []
        setAcpAgents(nextAcp)
        setSubAgents(nextSubAgents)
      })
      .finally(() => {
        if (!cancelled) setAgentsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [fileMenuOpen])

  React.useEffect(() => {
    if (!fileMenuOpen || !projectScoped || !workingFolder) {
      setFileSearchResults([])
      setFileSearchLoading(false)
      return
    }

    let cancelled = false
    setFileSearchLoading(true)

    const timer = window.setTimeout(() => {
      void ipcClient
        .invoke('fs:search-files', {
          path: workingFolder,
          query: fileQuery,
          limit: 20
        })
        .then((result) => {
          if (cancelled) return
          if (Array.isArray(result)) {
            setFileSearchResults(result as FileSearchItem[])
            return
          }
          setFileSearchResults([])
        })
        .finally(() => {
          if (cancelled) return
          setFileSearchLoading(false)
        })
    }, 120)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [fileMenuOpen, fileQuery, workingFolder])

  const recordHotFileRef = React.useRef<(filePath: string) => void>(() => undefined)

  const insertSelectedFile = React.useCallback(
    (filePath: string) => {
      setSelectedSkill(null)

      const { files: nextFiles, file } = ensureSelectedFile(
        selectedFilesRef.current,
        filePath,
        workingFolder
      )
      if (!file) return

      recordHotFileRef.current(file.sendPath)

      const mention = activeFileMention ?? {
        start: editorSelection.start,
        end: editorSelection.end
      }
      const suffix =
        text.slice(mention.end).startsWith(' ') ||
        text.slice(mention.end).startsWith('\n') ||
        mention.end >= text.length
          ? ''
          : ' '

      replaceSelectionWithText(
        `${createSelectFileToken(file.sendPath)}${suffix}`,
        mention,
        0,
        nextFiles
      )
    },
    [
      activeFileMention,
      editorSelection.end,
      editorSelection.start,
      replaceSelectionWithText,
      selectedFilesRef,
      setSelectedSkill,
      text,
      workingFolder
    ]
  )

  const hotFileHint = useHotFileHint({
    projectScoped,
    workspaceId: activeWorkspaceId,
    workingFolder,
    text,
    selection: editorSelection,
    disabled: disabled || isOptimizing,
    fileMenuOpen,
    slashMenuOpen,
    hasActiveFileMention: Boolean(activeFileMention),
    onAcceptValidatedFile: React.useCallback(
      (matchedPath: string, range: { start: number; end: number }) => {
        const { files: nextFiles, file } = ensureSelectedFile(
          selectedFilesRef.current,
          matchedPath,
          workingFolder
        )
        if (!file) return
        recordHotFileRef.current(file.sendPath)
        replaceSelectionWithText(`${createSelectFileToken(file.sendPath)} `, range, 0, nextFiles)
      },
      [replaceSelectionWithText, selectedFilesRef, workingFolder]
    )
  })
  recordHotFileRef.current = hotFileHint.recordSelectedFile

  const insertSlashCommand = React.useCallback(
    (commandName: string) => {
      setSelectedSkill(null)
      applyEditorStateFromSerializedText(`/${commandName} `, selectedFiles)
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [applyEditorStateFromSerializedText, focusInputAtEnd, selectedFiles, setSelectedSkill]
  )

  const selectSlashSkill = React.useCallback(
    (skillName: string) => {
      setSelectedSkill(skillName)
      applyEditorStateFromSerializedText('')
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [applyEditorStateFromSerializedText, focusInputAtEnd, setSelectedSkill]
  )

  const insertPluginPrompt = React.useCallback(
    (pluginId: AppPluginId, replaceAll = false) => {
      setSelectedSkill(null)
      const plugin = availableAppPlugins.find((item) => item.id === pluginId)
      const label = plugin?.title ?? pluginId
      const pluginNode = createPluginReferenceNode(
        pluginId,
        label,
        getAppPluginPromptContent(pluginId)
      )
      const pluginDocument: EditorDocumentNode[] = [pluginNode, createTextReplacementNode('\n')]

      if (replaceAll) {
        setDocumentNodes(pluginDocument)
        setSelectedFiles([])
        requestAnimationFrame(() => {
          focusInputAtEnd()
        })
        return
      }

      if (
        documentRef.current.some((node) => node.type === 'plugin' && node.pluginId === pluginId)
      ) {
        requestAnimationFrame(() => {
          focusInputAtEnd()
        })
        return
      }

      const selection = editorRef.current?.getSelectionOffsets() ?? editorSelection
      const nextDocument = replaceEditorRange(
        documentRef.current,
        selectedFilesRef.current,
        selection.start,
        selection.end,
        pluginDocument
      )
      const referencedFileIds = new Set(
        nextDocument
          .filter(
            (node): node is Extract<EditorDocumentNode, { type: 'file' }> => node.type === 'file'
          )
          .map((node) => node.fileId)
      )

      setDocumentNodes(nextDocument)
      setSelectedFiles((currentFiles) =>
        currentFiles.filter((file) => referencedFileIds.has(file.id))
      )
      requestAnimationFrame(() => {
        focusInputAtEnd()
      })
    },
    [
      availableAppPlugins,
      documentRef,
      editorRef,
      editorSelection,
      focusInputAtEnd,
      selectedFilesRef,
      setDocumentNodes,
      setSelectedFiles,
      setSelectedSkill
    ]
  )

  const applySlashSuggestion = React.useCallback(
    (item: SlashSuggestionItem) => {
      if (item.kind === 'skill') {
        selectSlashSkill(item.name)
        return
      }
      if (item.kind === 'plugin' && item.pluginId) {
        insertPluginPrompt(item.pluginId, true)
        return
      }
      insertSlashCommand(item.name)
    },
    [insertPluginPrompt, insertSlashCommand, selectSlashSkill]
  )

  const flatMentionItems = React.useMemo<MentionSuggestionItem[]>(() => {
    const q = fileQuery.toLowerCase()
    const matches = (...fields: Array<string | undefined>): boolean =>
      !q || fields.some((field) => field?.toLowerCase().includes(q))

    const items: MentionSuggestionItem[] = []
    for (const agent of acpAgents) {
      if (matches(agent.name, agent.id, agent.description)) {
        items.push({
          kind: 'acp',
          key: `acp:${agent.id}`,
          targetId: agent.id,
          label: agent.name,
          permissionMode: agent.permissionMode,
          description: agent.description
        })
      }
    }
    for (const sub of subAgents) {
      if (matches(sub.name, sub.description)) {
        items.push({
          kind: 'subagent',
          key: `subagent:${sub.name}`,
          targetId: sub.name,
          label: sub.name,
          description: sub.description
        })
      }
    }
    if (projectScoped && workingFolder) {
      for (const file of fileSearchResults) {
        items.push({
          kind: 'file',
          key: `file:${file.path}`,
          name: file.name,
          path: file.path
        })
      }
    }
    return items
  }, [acpAgents, fileQuery, fileSearchResults, projectScoped, subAgents, workingFolder])

  const insertSelectedAgent = React.useCallback(
    (targetKind: SelectAgentTargetKind, targetId: string, label: string) => {
      setSelectedSkill(null)
      const mention = activeFileMention ?? {
        start: editorSelection.start,
        end: editorSelection.end
      }
      const suffix =
        text.slice(mention.end).startsWith(' ') || text.slice(mention.end).startsWith('\n')
          ? ''
          : ' '
      const tag = createSelectAgentTag({ targetKind, targetId, label })
      if (!tag) return
      replaceSelectionWithText(`${tag}${suffix}`, mention, 0)
    },
    [
      activeFileMention,
      editorSelection.end,
      editorSelection.start,
      replaceSelectionWithText,
      setSelectedSkill,
      text
    ]
  )

  const applyMentionSuggestion = React.useCallback(
    (item: MentionSuggestionItem) => {
      if (item.kind === 'file') {
        insertSelectedFile(item.path)
        return
      }
      insertSelectedAgent(item.kind, item.targetId, item.label)
    },
    [insertSelectedAgent, insertSelectedFile]
  )

  return {
    activeFileMention,
    fileQuery,
    fileMenuOpen,
    fileSearchResults,
    fileSearchLoading,
    agentsLoading,
    flatMentionItems,
    selectedFileSearchIndex,
    setSelectedFileSearchIndex,
    slashQuery,
    slashMenuOpen,
    slashSuggestionsLoading,
    filteredSlashSuggestions,
    selectedSlashIndex,
    setSelectedSlashIndex,
    hotFileHint,
    insertSelectedFile,
    insertSelectedAgent,
    applyMentionSuggestion,
    insertSlashCommand,
    selectSlashSkill,
    insertPluginPrompt,
    applySlashSuggestion
  }
}
