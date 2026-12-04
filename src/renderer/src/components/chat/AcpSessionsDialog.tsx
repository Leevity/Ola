import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  ChevronRight,
  Copy,
  FileCode2,
  FolderOpen,
  Plug,
  RefreshCw,
  Search,
  Send,
  Terminal,
  Wrench,
  X
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Markdown from 'react-markdown'
import { toast } from 'sonner'
import type { AgentCatalogEntry, AgentScanResult } from '../../../../shared/agent-catalog/contracts'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { isImeCommitKey } from '@renderer/lib/keyboard-composition'
import { useWorkspaceStore } from '@renderer/stores/workspace-store'
import { useChatStore } from '@renderer/stores/chat-store'
import { useAcpStore } from '@renderer/stores/acp-store'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import { Textarea } from '@renderer/components/ui/textarea'

interface CatalogResult {
  catalog: AgentCatalogEntry[]
  scan: AgentScanResult | null
  mcpServers: Array<{ id: string; name: string; enabled: boolean }>
}

const INSTALL_HINTS: Record<string, string> = {
  'claude-code': 'npm install -g @anthropic-ai/claude-code',
  codex: 'npm install -g @openai/codex',
  gemini: 'npm install -g @google/gemini-cli',
  opencode: 'npm install -g opencode-ai'
}

function ToolCategoryIcon({ category }: { category: string }): React.JSX.Element {
  if (category === 'shell') return <Terminal className="size-3.5 text-muted-foreground" />
  if (category === 'edit' || category === 'read') {
    return <FileCode2 className="size-3.5 text-muted-foreground" />
  }
  if (category === 'search') return <Search className="size-3.5 text-muted-foreground" />
  if (category === 'mcp') return <Plug className="size-3.5 text-muted-foreground" />
  return <Wrench className="size-3.5 text-muted-foreground" />
}

export function AcpSessionsDialog(): React.JSX.Element {
  const { t } = useTranslation()
  const open = useAcpStore((state) => state.dialogOpen)
  const setOpen = useAcpStore((state) => state.setDialogOpen)
  const activeSessionId = useAcpStore((state) => state.activeSessionId)
  const setActiveSessionId = useAcpStore((state) => state.setActiveSessionId)
  const prefillCwd = useAcpStore((state) => state.prefillCwd)
  const sessions = useAcpStore((state) => state.sessions)
  const registerSession = useAcpStore((state) => state.registerSession)

  const [catalog, setCatalog] = useState<CatalogResult | null>(null)
  const [agentId, setAgentId] = useState('')
  const [permissionMode, setPermissionMode] = useState<
    'standard' | 'approve-edits' | 'read-only' | 'full-access'
  >('standard')
  const [mcpServerIds, setMcpServerIds] = useState<string[]>([])
  const [cwd, setCwd] = useState('')
  const [resumeSessionId, setResumeSessionId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const streamEndRef = useRef<HTMLDivElement>(null)
  const appendUserMessage = useAcpStore((state) => state.appendUserMessage)

  const workspaceId = useWorkspaceStore((state) => state.activeWorkspaceId)
  const activeProjectId = useChatStore((state) => state.activeProjectId)
  const projects = useChatStore((state) => state.projects)
  const activeProjectFolder = useMemo(
    () => projects.find((project) => project.id === activeProjectId)?.workingFolder ?? '',
    [activeProjectId, projects]
  )

  const sessionList = useMemo(() => Object.values(sessions), [sessions])
  const activeSession = activeSessionId ? sessions[activeSessionId] : undefined
  const hasWaitingPermission = sessionList.some(
    (session) => session.status === 'waiting_permission'
  )
  const hasRunningSession = sessionList.some((session) => session.status === 'running')

  const availableAgents = useMemo(
    () =>
      catalog?.catalog.filter((entry) => {
        const scanEntry = catalog.scan?.entries[entry.id]
        return entry.acp && scanEntry?.found && scanEntry.acpAvailable !== false
      }) ?? [],
    [catalog]
  )
  const selectedAgent = useMemo(
    () => availableAgents.find((entry) => entry.id === agentId) ?? null,
    [agentId, availableAgents]
  )

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void ipcClient
      .invoke(IPC.ACP_CATALOG_LIST)
      .then((result) => {
        if (!cancelled) setCatalog(result as CatalogResult)
      })
      .catch(() => {
        if (!cancelled) setCatalog(null)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    if (prefillCwd) {
      setCwd(prefillCwd)
    } else if (activeProjectFolder) {
      setCwd((current) => current || activeProjectFolder)
    }
  }, [activeProjectFolder, open, prefillCwd])

  useEffect(() => {
    if (!agentId && availableAgents.length > 0) {
      setAgentId(availableAgents[0].id)
    }
  }, [agentId, availableAgents])

  useEffect(() => {
    if (!open || !activeSession) return
    streamEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [activeSession, open])

  const openDialog = (): void => {
    setOpen(true)
  }

  const refreshCatalog = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await ipcClient.invoke(IPC.ACP_CATALOG_RESCAN)
      setCatalog((await ipcClient.invoke(IPC.ACP_CATALOG_LIST)) as CatalogResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const chooseFolder = async (): Promise<void> => {
    const result = (await ipcClient.invoke(IPC.FS_SELECT_FOLDER, { defaultPath: cwd })) as {
      path?: string
    }
    if (result.path) setCwd(result.path)
  }

  const createSession = async (): Promise<void> => {
    if (!agentId || !cwd) return
    setBusy(true)
    setError('')
    try {
      const result = (await ipcClient.invoke(IPC.ACP_SESSION_CREATE, {
        workspaceId,
        ...(activeProjectId ? { projectId: activeProjectId } : {}),
        agentId,
        cwd,
        permissionMode,
        ...(resumeSessionId.trim() && selectedAgent?.capabilities.supportsResume
          ? { resumeSessionId: resumeSessionId.trim() }
          : {}),
        mcpServerIds
      })) as { sessionId: string }
      setResumeSessionId('')
      registerSession(result.sessionId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const sendPrompt = async (): Promise<void> => {
    const trimmed = prompt.trim()
    if (!activeSessionId || !trimmed) return
    setBusy(true)
    setError('')
    appendUserMessage(activeSessionId, trimmed)
    setPrompt('')
    try {
      await ipcClient.invoke(IPC.ACP_SESSION_PROMPT, {
        sessionId: activeSessionId,
        prompt: trimmed
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const respond = async (requestId: string, decision: string): Promise<void> => {
    if (!activeSessionId) return
    await ipcClient.invoke(IPC.ACP_PERMISSION_RESPOND, {
      sessionId: activeSessionId,
      requestId,
      decision
    })
  }

  return (
    <>
      <Button
        className="fixed bottom-5 right-5 z-40 size-11 rounded-full shadow-lg"
        size="icon"
        title={t('acp.open', { defaultValue: 'External agents' })}
        onClick={openDialog}
      >
        <Bot className="size-5" />
        {hasWaitingPermission ? (
          <span className="absolute top-0.5 right-0.5 size-2.5 rounded-full bg-amber-500 ring-2 ring-background" />
        ) : hasRunningSession ? (
          <span className="absolute top-0.5 right-0.5 size-2.5 rounded-full bg-emerald-500 ring-2 ring-background" />
        ) : null}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] gap-0 overflow-hidden p-0 sm:max-w-2xl">
          <DialogHeader className="border-b px-6 py-4">
            <div className="flex items-center justify-between gap-2 pr-6">
              <DialogTitle>
                {t('acp.title', { defaultValue: 'External agent session' })}
              </DialogTitle>
              {sessionList.length > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => setActiveSessionId('')}
                >
                  {t('acp.newSession', { defaultValue: 'New session' })}
                </Button>
              ) : null}
            </div>
            {sessionList.length > 1 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {sessionList.map((session) => (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => setActiveSessionId(session.id)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
                      session.id === activeSessionId
                        ? 'border-primary bg-primary/10 font-medium text-primary'
                        : 'border-border text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    <span className="font-mono">{session.id.slice(0, 6)}</span>
                    <span>· {session.status}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </DialogHeader>
          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
            {error && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm text-destructive"
              >
                {error}
              </div>
            )}
            {!activeSession ? (
              <div className="space-y-3">
                <label className="block text-sm">
                  <span className="flex items-center justify-between">
                    {t('acp.agent', { defaultValue: 'Agent' })}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void refreshCatalog()}
                    >
                      <RefreshCw className={`mr-1 size-3.5 ${busy ? 'animate-spin' : ''}`} />
                      {t('action.refresh', { defaultValue: 'Refresh agents' })}
                    </Button>
                  </span>
                  <select
                    className="mt-1 h-9 w-full rounded-md border bg-background px-2"
                    value={agentId}
                    onChange={(event) => setAgentId(event.target.value)}
                  >
                    <option value="">
                      {t('acp.selectAgent', { defaultValue: 'Select an installed ACP agent' })}
                    </option>
                    {availableAgents.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                  </select>
                </label>

                {catalog && availableAgents.length === 0 ? (
                  <div className="space-y-2 rounded-md border border-dashed p-3 text-xs">
                    <div className="font-medium text-foreground">
                      {t('acp.noAgentsFound', {
                        defaultValue: 'No supported ACP CLI detected locally. Install one to start:'
                      })}
                    </div>
                    <div className="space-y-1.5">
                      {catalog.catalog.slice(0, 4).map((entry) => {
                        const installCmd = INSTALL_HINTS[entry.id]
                        return (
                          <div
                            key={entry.id}
                            className="flex items-center justify-between gap-2 rounded bg-muted/50 px-2 py-1"
                          >
                            <span className="font-medium">{entry.name}</span>
                            {installCmd ? (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground hover:text-foreground"
                                onClick={() => {
                                  void navigator.clipboard.writeText(installCmd)
                                  toast.success(
                                    t('acp.installCopied', {
                                      defaultValue: 'Install command copied'
                                    })
                                  )
                                }}
                              >
                                <span className="truncate">{installCmd}</span>
                                <Copy className="size-3 shrink-0" />
                              </button>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : null}

                <label className="block text-sm">
                  <span>{t('acp.permissionMode', { defaultValue: 'Permission mode' })}</span>
                  <select
                    className="mt-1 h-9 w-full rounded-md border bg-background px-2"
                    value={permissionMode}
                    onChange={(event) =>
                      setPermissionMode(
                        event.target.value as
                          | 'standard'
                          | 'approve-edits'
                          | 'read-only'
                          | 'full-access'
                      )
                    }
                  >
                    <option value="standard">
                      {t('acp.modeStandard', { defaultValue: 'Standard (ask)' })}
                    </option>
                    <option value="approve-edits">
                      {t('acp.modeApproveEdits', { defaultValue: 'Approve edits' })}
                    </option>
                    <option value="read-only">
                      {t('acp.modeReadOnly', { defaultValue: 'Read-only (plan)' })}
                    </option>
                    <option value="full-access">
                      {t('acp.modeFullAccess', { defaultValue: 'Full access' })}
                    </option>
                  </select>
                </label>
                <div className="flex gap-2">
                  <Input
                    value={cwd}
                    readOnly
                    placeholder={t('acp.workspace', { defaultValue: 'Choose a workspace folder' })}
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => void chooseFolder()}
                    aria-label={t('acp.chooseFolder', { defaultValue: 'Choose folder' })}
                  >
                    <FolderOpen className="size-4" />
                  </Button>
                </div>
                {selectedAgent?.capabilities.supportsResume ? (
                  <label className="block text-sm">
                    <span>
                      {t('acp.resumeSessionId', { defaultValue: 'Resume session ID (optional)' })}
                    </span>
                    <Input
                      value={resumeSessionId}
                      onChange={(event) => setResumeSessionId(event.target.value)}
                      placeholder={t('acp.resumePlaceholder', {
                        defaultValue: 'Leave blank to start a fresh session'
                      })}
                      className="mt-1"
                    />
                  </label>
                ) : null}
                {!!catalog?.mcpServers.length && (
                  <fieldset className="space-y-2 rounded-md border p-3">
                    <legend className="px-1 text-sm">
                      {t('acp.mcpServers', { defaultValue: 'Connected MCP servers' })}
                    </legend>
                    {catalog.mcpServers.map((server) => (
                      <label key={server.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          disabled={!server.enabled}
                          checked={mcpServerIds.includes(server.id)}
                          onChange={(event) =>
                            setMcpServerIds((ids) =>
                              event.target.checked
                                ? [...ids, server.id]
                                : ids.filter((id) => id !== server.id)
                            )
                          }
                        />
                        <span>{server.name}</span>
                        {!server.enabled && (
                          <span className="text-xs text-muted-foreground">
                            {t('acp.disabled', { defaultValue: 'disabled' })}
                          </span>
                        )}
                      </label>
                    ))}
                  </fieldset>
                )}
                <Button disabled={!agentId || !cwd || busy} onClick={() => void createSession()}>
                  {t('acp.start', { defaultValue: 'Start session' })}
                </Button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2">
                    <Badge
                      variant={activeSession.status === 'hibernated' ? 'secondary' : 'outline'}
                      className="font-mono text-xs"
                    >
                      {activeSession.status === 'hibernated'
                        ? t('acp.hibernated', { defaultValue: 'Hibernated' })
                        : activeSession.status}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">
                      {activeSessionId.slice(0, 8)}
                    </span>
                    {activeSession.status === 'hibernated' ? (
                      <span className="text-xs text-muted-foreground">
                        {t('acp.hibernatedHint', {
                          defaultValue: 'Send a prompt to auto-resume'
                        })}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={activeSession.status !== 'running'}
                      onClick={() =>
                        void ipcClient.invoke(IPC.ACP_SESSION_CANCEL, {
                          sessionId: activeSessionId
                        })
                      }
                    >
                      {t('acp.cancel', { defaultValue: 'Cancel run' })}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => {
                        void ipcClient.invoke(IPC.ACP_SESSION_CLOSE, { sessionId: activeSessionId })
                        useAcpStore.getState().removeSession(activeSessionId)
                      }}
                      aria-label={t('acp.close', { defaultValue: 'Close session' })}
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                </div>
                <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-3">
                  {activeSession.items.map((item) => {
                    if (item.kind === 'tool') {
                      return (
                        <div
                          className="space-y-1 rounded-md border bg-muted/40 p-2 text-xs"
                          key={item.id}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-medium">
                              <ToolCategoryIcon category={item.category} />
                              <span>{item.name}</span>
                              <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                                {item.category}
                              </Badge>
                            </div>
                            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                              {item.status}
                            </Badge>
                          </div>
                          {item.paths.length > 0 ? (
                            <div className="truncate font-mono text-[11px] text-muted-foreground">
                              {item.paths.join(', ')}
                            </div>
                          ) : null}
                        </div>
                      )
                    }
                    if (item.kind === 'thought') {
                      return (
                        <details
                          key={item.id}
                          className="rounded-md border border-dashed bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground"
                        >
                          <summary className="flex cursor-pointer list-none items-center gap-1 font-medium">
                            <ChevronRight className="size-3.5" />
                            <span>{t('acp.thoughtLabel', { defaultValue: 'Reasoning' })}</span>
                          </summary>
                          <div className="mt-1.5 whitespace-pre-wrap">{item.text}</div>
                        </details>
                      )
                    }
                    if (item.kind === 'user') {
                      return (
                        <div key={item.id} className="flex justify-end">
                          <div className="max-w-[85%] rounded-xl bg-primary px-3 py-2 text-sm text-primary-foreground whitespace-pre-wrap">
                            {item.text}
                          </div>
                        </div>
                      )
                    }
                    return (
                      <div
                        className="prose prose-sm dark:prose-invert max-w-none break-words text-sm leading-relaxed"
                        key={item.id}
                      >
                        <Markdown>{item.text}</Markdown>
                      </div>
                    )
                  })}
                  {activeSession.pendingPermission && (
                    <div className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-3">
                      <div className="text-sm font-medium">
                        {activeSession.pendingPermission.title}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {activeSession.pendingPermission.toolName}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {activeSession.pendingPermission.options.map((option) => (
                          <Button
                            key={option.optionId}
                            size="sm"
                            variant={option.kind.startsWith('reject') ? 'outline' : 'default'}
                            onClick={() =>
                              void respond(activeSession.pendingPermission!.requestId, option.kind)
                            }
                          >
                            {option.label}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div ref={streamEndRef} />
                </div>
                <div className="flex items-end gap-2">
                  <Textarea
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey && !isImeCommitKey(event)) {
                        event.preventDefault()
                        if (prompt.trim() && !busy) void sendPrompt()
                      }
                    }}
                    placeholder={t('acp.prompt', {
                      defaultValue: 'Ask the external agent… (Enter to send)'
                    })}
                  />
                  <Button
                    size="icon"
                    disabled={!prompt.trim() || busy}
                    onClick={() => void sendPrompt()}
                    aria-label={t('acp.send', { defaultValue: 'Send prompt' })}
                  >
                    <Send className="size-4" />
                  </Button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
