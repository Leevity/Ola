import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  Copy,
  Download,
  Folder,
  FolderOpen,
  FolderSync,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server
} from 'lucide-react'
import { toast } from 'sonner'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import { IPC } from '@renderer/lib/ipc/channels'
import { cn } from '@renderer/lib/utils'
import {
  useSshStore,
  type SshConnection,
  type SshGroup,
  type SshSession
} from '@renderer/stores/ssh-store'
import { confirm } from '@renderer/components/ui/confirm-dialog'
import { Button } from '@renderer/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@renderer/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { SshConnectionInspector } from './SshConnectionInspector'
import { SshGroupDialog } from './SshGroupDialog'
import { SshImportDialog } from './SshImportDialog'
import { SshKeychainWorkspace } from './SshKeychainWorkspace'
import { SshSftpWorkspace } from './SshSftpWorkspace'
import {
  SshKnownHostsWorkspace,
  SshLogsWorkspace,
  SshPortForwardingWorkspace,
  SshSnippetsWorkspace
} from './SshSupportWorkspaces'

interface SshConnectionListProps {
  onConnect: (connectionId: string) => void
}

type QuickConnectTarget = {
  username: string
  host: string
  port: number
  name: string
  command: string
}

const TEST_STATUS_TTL_MS = 15000

const HOST_GRID_COLS =
  'grid-cols-[44px_76px_minmax(130px,1fr)_minmax(140px,1.1fr)_minmax(110px,180px)_148px]'

function parseQuickConnect(rawValue: string): QuickConnectTarget | null {
  const value = rawValue.trim()
  if (!value) return null

  const command = value.replace(/\s+/g, ' ')
  const startsWithSsh = command.startsWith('ssh ')
  const tokens = startsWithSsh ? command.split(' ').slice(1) : command.split(' ')
  let port = 22
  let loginToken: string | null = null

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token) continue

    if (token === '-p') {
      const nextPort = Number.parseInt(tokens[index + 1] ?? '', 10)
      if (Number.isFinite(nextPort) && nextPort > 0) port = nextPort
      index += 1
      continue
    }

    if (token.startsWith('-p') && token.length > 2) {
      const inlinePort = Number.parseInt(token.slice(2), 10)
      if (Number.isFinite(inlinePort) && inlinePort > 0) port = inlinePort
      continue
    }

    if (token === '-l') {
      index += 1
      continue
    }

    if (token.startsWith('-')) continue
    loginToken = token
  }

  if (!loginToken && !startsWithSsh) loginToken = command
  if (!loginToken || !loginToken.includes('@')) return null

  const cleanedToken = loginToken.replace(/^ssh:\/\//, '').replace(/[;,]$/, '')
  const atIndex = cleanedToken.lastIndexOf('@')
  if (atIndex <= 0 || atIndex >= cleanedToken.length - 1) return null

  const username = cleanedToken.slice(0, atIndex)
  let host = cleanedToken.slice(atIndex + 1)
  const hostWithPort = host.match(/^([^:\s]+):(\d+)$/)
  if (hostWithPort) {
    host = hostWithPort[1]
    port = Number.parseInt(hostWithPort[2], 10) || port
  }

  if (!username || !host) return null

  return {
    username,
    host,
    port,
    name: host,
    command: `ssh ${username}@${host} -p ${port}`
  }
}

function getSessionForConnection(
  sessions: Record<string, SshSession>,
  connectionId: string
): SshSession | undefined {
  return Object.values(sessions).find(
    (item) =>
      item.connectionId === connectionId &&
      (item.status === 'connected' || item.status === 'connecting')
  )
}

function getGroupHostCount(connections: SshConnection[], groupId: string | null): number {
  return connections.filter((connection) => connection.groupId === groupId).length
}

type SshOsKind = 'ubuntu' | 'windows' | 'debian' | 'centos' | 'fedora' | 'macos' | 'linux'

const SSH_OS_META: Record<SshOsKind, { label: string; bg: string; fg: string }> = {
  ubuntu: { label: 'Ubuntu', bg: '#e95420', fg: '#fff7ed' },
  windows: { label: 'Windows', bg: '#0078d4', fg: '#eef7ff' },
  debian: { label: 'Debian', bg: '#a80030', fg: '#fff1f5' },
  centos: { label: 'CentOS', bg: '#6f42c1', fg: '#f5f0ff' },
  fedora: { label: 'Fedora', bg: '#294172', fg: '#edf5ff' },
  macos: { label: 'macOS', bg: '#3f3f46', fg: '#f4f4f5' },
  linux: { label: 'Linux', bg: 'var(--ssh-surface-strong)', fg: 'var(--ssh-muted)' }
}

function inferSshOsKind(connection: SshConnection): SshOsKind {
  const configured = (connection as SshConnection & { osType?: string | null }).osType
  const text = [
    configured,
    connection.name,
    connection.host,
    connection.username,
    connection.defaultDirectory,
    connection.startupCommand
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()

  if (/\b(win|windows|rdp)\b/.test(text)) return 'windows'
  if (text.includes('ubuntu')) return 'ubuntu'
  if (text.includes('debian')) return 'debian'
  if (text.includes('centos') || text.includes('rocky') || text.includes('almalinux'))
    return 'centos'
  if (text.includes('fedora')) return 'fedora'
  if (text.includes('macos') || text.includes('darwin')) return 'macos'
  return 'linux'
}

function SshOsBadge({ kind }: { kind: SshOsKind }): React.JSX.Element {
  const meta = SSH_OS_META[kind]

  return (
    <div
      className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--ssh-border)]"
      style={{ backgroundColor: meta.bg, color: meta.fg }}
      title={meta.label}
      aria-label={meta.label}
    >
      {kind === 'windows' ? (
        <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
          <path
            fill="currentColor"
            d="M3 5.4 10.8 4v7.4H3V5.4Zm8.8-1.6L21 2.2v9.2h-9.2V3.8ZM3 12.6h7.8V20L3 18.6v-6Zm8.8 0H21v9.2l-9.2-1.6v-7.6Z"
          />
        </svg>
      ) : kind === 'ubuntu' ? (
        <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
          <circle cx="12" cy="12" r="4.1" fill="none" stroke="currentColor" strokeWidth="2.2" />
          <circle cx="18.3" cy="7.2" r="2.2" fill="currentColor" />
          <circle cx="18.3" cy="16.8" r="2.2" fill="currentColor" />
          <circle cx="6.4" cy="12" r="2.2" fill="currentColor" />
          <path
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2"
            d="m15.3 9.5 1.5-1.1M15.3 14.5l1.5 1.1M8.1 12H6.4"
          />
        </svg>
      ) : kind === 'macos' ? (
        <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
          <path
            fill="currentColor"
            d="M16.8 2.8c.1 1.2-.4 2.3-1.1 3.1-.8.9-2 1.5-3.1 1.4-.1-1.1.4-2.3 1.1-3.1.8-.9 2.1-1.5 3.1-1.4Zm3.5 14.6c-.5 1.1-.8 1.6-1.5 2.6-1 1.4-2.4 3.1-4.1 3.1-1.5 0-1.9-1-3.9-1s-2.4 1-3.9 1c-1.7 0-3-1.5-4-2.9-2.7-3.9-3-8.5-1.3-11 1.2-1.8 3.1-2.8 4.9-2.8 1.8 0 2.9 1 4.3 1 1.4 0 2.3-1 4.4-1 1.6 0 3.3.9 4.5 2.3-3.9 2.1-3.3 7.7.6 8.7Z"
          />
        </svg>
      ) : kind === 'linux' ? (
        <Server className="size-4" />
      ) : (
        <span className="text-[10px] font-bold uppercase leading-none">
          {meta.label.slice(0, 2)}
        </span>
      )}
    </div>
  )
}

function HostRow({
  connection,
  group,
  session,
  isSelected,
  isTesting,
  testOk,
  onSelect,
  onEdit,
  onConnect,
  onTest
}: {
  connection: SshConnection
  group: SshGroup | undefined
  session: SshSession | undefined
  isSelected: boolean
  isTesting: boolean
  testOk: boolean | undefined
  onSelect: () => void
  onEdit: () => void
  onConnect: () => void
  onTest: () => void
}): React.JSX.Element {
  const { t } = useTranslation('ssh')
  const statusTone =
    session?.status === 'connected'
      ? 'text-[var(--ssh-success)]'
      : session?.status === 'connecting' || isTesting
        ? 'text-[var(--ssh-warning)]'
        : testOk === false
          ? 'text-[var(--ssh-danger)]'
          : testOk === true
            ? 'text-[var(--ssh-success)]'
            : 'text-[var(--ssh-muted)]'
  const statusText =
    session?.status === 'connected'
      ? t('list.online')
      : session?.status === 'connecting'
        ? t('connecting')
        : isTesting
          ? t('testing')
          : testOk === false
            ? t('list.unreachable')
            : testOk === true
              ? t('list.reachable')
              : t('list.offline')
  const osKind = inferSshOsKind(connection)
  const openActionLabel = t('list.open', { defaultValue: 'Open' })
  const badges = [
    group?.name ?? null,
    t(`migration.auth.${connection.authType}`),
    connection.port !== 22
      ? t('list.portBadge', { defaultValue: 'Port {{port}}', port: connection.port })
      : null,
    connection.keepAliveInterval && connection.keepAliveInterval !== 60
      ? t('list.keepAliveBadge', {
          defaultValue: '{{seconds}}s keepalive',
          seconds: connection.keepAliveInterval
        })
      : null,
    connection.proxyJump?.trim() ? t('workspace.jumpHost') : null
  ].filter(Boolean) as string[]

  return (
    <div
      className={cn(
        'grid items-center gap-2 border-b border-[var(--ssh-border)] bg-[var(--ssh-surface)] px-4 py-3 text-[13px] text-[var(--ssh-text)] transition-colors hover:bg-[var(--ssh-canvas-subtle)]',
        HOST_GRID_COLS,
        isSelected && 'bg-[var(--ssh-accent-soft)]/50'
      )}
    >
      <button type="button" className="flex items-center" onClick={onSelect}>
        <SshOsBadge kind={osKind} />
      </button>

      <button type="button" className="flex items-center" onClick={onSelect}>
        <span className={cn('inline-flex items-center gap-1.5 text-xs', statusTone)}>
          <span className="size-2 rounded-full bg-current" />
          <span className="truncate">{statusText}</span>
        </span>
      </button>

      <button type="button" className="truncate text-left font-medium" onClick={onSelect}>
        {connection.name}
      </button>

      <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-[var(--ssh-muted)]">
        <span className="truncate">{connection.host}</span>
        <button
          type="button"
          className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-accent-soft)] hover:text-[var(--ssh-text)]"
          onClick={() => {
            void navigator.clipboard.writeText(connection.host)
          }}
          title="Copy host"
        >
          <Copy className="size-3" />
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {badges.map((badge) => (
          <span
            key={badge}
            className="rounded-md border border-[var(--ssh-border)] bg-[var(--ssh-canvas-subtle)] px-2 py-0.5 text-[11px] text-[var(--ssh-muted)]"
          >
            {badge}
          </span>
        ))}
      </div>

      <div
        className="flex items-center justify-end gap-1.5 whitespace-nowrap"
        onClick={(event) => event.stopPropagation()}
      >
        <Button
          size="sm"
          className="h-8 rounded-lg bg-[var(--ssh-accent)] px-3 text-xs font-medium text-[var(--ssh-accent-contrast)] shadow-none hover:opacity-90"
          onClick={onConnect}
          title={session?.status === 'connected' ? t('openTerminal') : t('connect')}
        >
          {session?.status === 'connected' ? openActionLabel : t('connect')}
        </Button>
        <button
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--ssh-border)] bg-[var(--ssh-surface)] text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]"
          onClick={onEdit}
          title={t('editConnection')}
          aria-label={t('editConnection')}
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          type="button"
          className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--ssh-border)] bg-[var(--ssh-surface)] text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]"
          onClick={onTest}
          title={t('testConnection')}
          aria-label={t('testConnection')}
        >
          {isTesting ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Activity className="size-3.5" />
          )}
        </button>
      </div>
    </div>
  )
}

function GroupRail({
  groups,
  connections,
  selectedGroupId,
  collapsed,
  onSelectGroup,
  onCreateGroup
}: {
  groups: SshGroup[]
  connections: SshConnection[]
  selectedGroupId: string | null
  collapsed: boolean
  onSelectGroup: (groupId: string | null) => void
  onCreateGroup: () => void
}): React.JSX.Element {
  const { t } = useTranslation('ssh')
  const ungroupedCount = getGroupHostCount(connections, null)
  const showUngrouped = ungroupedCount > 0

  const treeItemClass = (active: boolean): string =>
    cn(
      'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
      active
        ? 'bg-[var(--ssh-accent-soft)] font-medium text-[var(--ssh-text)]'
        : 'text-[var(--ssh-muted)] hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]'
    )

  return (
    <aside
      className={cn(
        'shrink-0 border-r border-[var(--ssh-border)] bg-[var(--ssh-canvas)] transition-all',
        collapsed ? 'w-14' : 'w-[220px]'
      )}
    >
      <div className="h-full overflow-y-auto px-2 py-3">
        {collapsed ? (
          <div className="flex flex-col items-center gap-2 pt-1 text-[var(--ssh-muted)]">
            <button
              type="button"
              onClick={() => onSelectGroup(null)}
              className={cn(
                'inline-flex size-8 items-center justify-center rounded-lg transition-colors',
                selectedGroupId === null
                  ? 'bg-[var(--ssh-accent-soft)] text-[var(--ssh-text)]'
                  : 'hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]'
              )}
              title={t('workspace.allVaults')}
            >
              <Folder className="size-4" />
            </button>
            {groups.slice(0, 4).map((group) => (
              <button
                key={group.id}
                type="button"
                onClick={() => onSelectGroup(group.id)}
                className={cn(
                  'inline-flex size-8 items-center justify-center rounded-lg transition-colors',
                  selectedGroupId === group.id
                    ? 'bg-[var(--ssh-accent-soft)] text-[var(--ssh-text)]'
                    : 'hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]'
                )}
                title={group.name}
              >
                <FolderOpen className="size-4" />
              </button>
            ))}
          </div>
        ) : (
          <div className="space-y-1">
            <div className="mb-1 flex items-center justify-between px-2.5 text-xs font-medium text-[var(--ssh-muted)]">
              <span>{t('workspace.groupRailTitle')}</span>
              <button
                type="button"
                onClick={onCreateGroup}
                className="rounded-md p-1 text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]"
                title={t('newGroup')}
              >
                <Plus className="size-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => onSelectGroup(null)}
              className={treeItemClass(selectedGroupId === null)}
            >
              <Folder className="size-4 shrink-0" />
              <span className="truncate">{t('workspace.allVaults')}</span>
              <span className="ml-auto text-xs opacity-70">{connections.length}</span>
            </button>

            <div className="ml-3 space-y-0.5 border-l border-[var(--ssh-border)] pl-2.5">
              {groups.length === 0 ? (
                <div className="px-2 py-2 text-xs leading-5 text-[var(--ssh-muted)]">
                  {t('workspace.emptyGroupsDesc', {
                    defaultValue: 'No groups yet. Create one to organize your hosts.'
                  })}
                </div>
              ) : null}

              {groups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => onSelectGroup(group.id)}
                  className={treeItemClass(selectedGroupId === group.id)}
                >
                  <FolderOpen className="size-4 shrink-0" />
                  <span className="truncate">{group.name}</span>
                  <span className="ml-auto text-xs opacity-70">
                    {getGroupHostCount(connections, group.id)}
                  </span>
                </button>
              ))}

              {showUngrouped ? (
                <button
                  type="button"
                  onClick={() => onSelectGroup('__ungrouped__')}
                  className={treeItemClass(selectedGroupId === '__ungrouped__')}
                >
                  <Server className="size-4 shrink-0" />
                  <span className="truncate">{t('ungrouped')}</span>
                  <span className="ml-auto text-xs opacity-70">{ungroupedCount}</span>
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}

function HostsWorkspace({
  onConnect
}: {
  onConnect: (connectionId: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('ssh')
  const groups = useSshStore((state) => state.groups)
  const connections = useSshStore((state) => state.connections)
  const sessions = useSshStore((state) => state.sessions)
  const loadAll = useSshStore((state) => state.loadAll)
  const detailConnectionId = useSshStore((state) => state.detailConnectionId)
  const setDetailConnectionId = useSshStore((state) => state.setDetailConnectionId)
  const inspectorMode = useSshStore((state) => state.inspectorMode)
  const setInspectorMode = useSshStore((state) => state.setInspectorMode)

  const [searchQuery, setSearchQuery] = useState('')
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null)
  const [draftKey, setDraftKey] = useState(0)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [testStatus, setTestStatus] = useState<Record<string, { ok: boolean; at: number }>>({})
  const [groupDialogOpen, setGroupDialogOpen] = useState(false)
  const [editingGroup, setEditingGroup] = useState<SshGroup | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [inspectorDialogOpen, setInspectorDialogOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const hostListRef = useRef<HTMLDivElement>(null)

  const quickConnectTarget = useMemo(() => parseQuickConnect(searchQuery), [searchQuery])

  const visibleConnections = useMemo(() => {
    const normalized = searchQuery.trim().toLowerCase()
    return connections.filter((connection) => {
      if (selectedGroupId === '__ungrouped__' && connection.groupId !== null) return false
      if (
        selectedGroupId !== null &&
        selectedGroupId !== '__ungrouped__' &&
        connection.groupId !== selectedGroupId
      ) {
        return false
      }
      if (!normalized || quickConnectTarget) return true
      return (
        connection.name.toLowerCase().includes(normalized) ||
        connection.host.toLowerCase().includes(normalized) ||
        connection.username.toLowerCase().includes(normalized)
      )
    })
  }, [connections, quickConnectTarget, searchQuery, selectedGroupId])
  const hostVirtualizer = useVirtualizer({
    count: visibleConnections.length,
    getScrollElement: () => hostListRef.current,
    estimateSize: () => 62,
    overscan: 8,
    getItemKey: (index) => visibleConnections[index]?.id ?? index
  })

  const selectedConnection =
    inspectorMode === 'edit' && detailConnectionId
      ? (connections.find((connection) => connection.id === detailConnectionId) ?? null)
      : null

  const selectedSession = selectedConnection
    ? getSessionForConnection(sessions, selectedConnection.id)
    : undefined

  const onlineCount = useMemo(
    () =>
      connections.filter((connection) => getSessionForConnection(sessions, connection.id)).length,
    [connections, sessions]
  )

  const activeVaultLabel =
    selectedGroupId == null
      ? t('workspace.allVaults', { defaultValue: 'All hosts' })
      : selectedGroupId === '__ungrouped__'
        ? t('ungrouped')
        : (groups.find((group) => group.id === selectedGroupId)?.name ??
          t('workspace.allVaults', { defaultValue: 'All hosts' }))

  useEffect(() => {
    if (connections.length === 0) {
      setInspectorMode('create')
      setDetailConnectionId(null)
      return
    }

    if (inspectorMode === 'create') return

    const selectedStillVisible = visibleConnections.some(
      (connection) => connection.id === detailConnectionId
    )
    if (selectedStillVisible) return

    const nextConnection =
      visibleConnections[0] ??
      (selectedGroupId === null && !searchQuery.trim() ? (connections[0] ?? null) : null)
    setDetailConnectionId(nextConnection?.id ?? null)
  }, [
    connections,
    detailConnectionId,
    inspectorMode,
    searchQuery,
    selectedGroupId,
    setDetailConnectionId,
    setInspectorMode,
    visibleConnections
  ])

  const startCreateConnection = useCallback(() => {
    setInspectorMode('create')
    setDetailConnectionId(null)
    setDraftKey((current) => current + 1)
    setInspectorDialogOpen(true)
  }, [setDetailConnectionId, setInspectorMode])

  const handleSelectConnection = useCallback(
    (connectionId: string) => {
      setInspectorMode('edit')
      setDetailConnectionId(connectionId)
    },
    [setDetailConnectionId, setInspectorMode]
  )

  const handleEditConnection = useCallback(
    (connectionId: string) => {
      setInspectorMode('edit')
      setDetailConnectionId(connectionId)
      setInspectorDialogOpen(true)
    },
    [setDetailConnectionId, setInspectorMode]
  )

  const handleTest = useCallback(
    async (connectionId: string) => {
      setTestingId(connectionId)
      try {
        const result = await useSshStore.getState().testConnection(connectionId)
        setTestStatus((current) => ({
          ...current,
          [connectionId]: { ok: result.success, at: Date.now() }
        }))
        if (result.success) {
          toast.success(t('connectionSuccess'))
        } else {
          toast.error(`${t('connectionFailed')}: ${result.error}`)
        }
      } finally {
        setTestingId(null)
      }
    },
    [t]
  )

  const handleDeleteConnection = useCallback(
    async (connection: SshConnection) => {
      const ok = await confirm({
        title: t('deleteConnection'),
        description: t('confirmDelete')
      })
      if (!ok) return

      await useSshStore.getState().deleteConnection(connection.id)
      toast.success(t('deleted'))
      setInspectorDialogOpen(false)

      const remaining = useSshStore.getState().connections
      if (remaining.length === 0) {
        startCreateConnection()
        return
      }

      const nextConnection =
        visibleConnections.find((item) => item.id !== connection.id) ??
        remaining.find((item) => item.id !== connection.id) ??
        remaining[0]

      if (nextConnection) {
        setInspectorMode('edit')
        setDetailConnectionId(nextConnection.id)
      }
    },
    [setDetailConnectionId, setInspectorMode, startCreateConnection, t, visibleConnections]
  )

  const handleExportAll = useCallback(async (): Promise<void> => {
    if (connections.length === 0) {
      toast.error(t('migration.noSelection'))
      return
    }

    const ok = await confirm({
      title: t('migration.exportSensitiveTitle'),
      description: t('migration.exportSensitiveDesc')
    })
    if (!ok) return

    const date = new Date().toISOString().slice(0, 10)
    const filePick = await ipcClient.invoke(IPC.FS_SELECT_SAVE_FILE, {
      defaultPath: `ola-ssh-all-${date}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (!filePick || typeof filePick !== 'object' || !('path' in filePick) || !filePick.path) {
      return
    }

    const result = (await ipcClient.invoke(IPC.SSH_EXPORT, {
      filePath: filePick.path
    })) as { success?: boolean; error?: string }

    if (result.error) {
      toast.error(result.error)
      return
    }

    toast.success(t('migration.exportSuccess'))
  }, [connections.length, t])

  const handleQuickConnect = useCallback(async (): Promise<void> => {
    if (!quickConnectTarget) return

    const existing = connections.find(
      (connection) =>
        connection.host === quickConnectTarget.host &&
        connection.username === quickConnectTarget.username &&
        connection.port === quickConnectTarget.port
    )

    if (existing) {
      setInspectorMode('edit')
      setDetailConnectionId(existing.id)
      onConnect(existing.id)
      return
    }

    try {
      const id = await useSshStore.getState().createConnection({
        name: quickConnectTarget.name,
        host: quickConnectTarget.host,
        port: quickConnectTarget.port,
        username: quickConnectTarget.username,
        authType: 'agent',
        groupId:
          selectedGroupId && selectedGroupId !== '__ungrouped__' ? selectedGroupId : undefined,
        keepAliveInterval: 60
      })
      toast.success(t('saved'))
      setInspectorMode('edit')
      setDetailConnectionId(id)
      setSearchQuery('')
      onConnect(id)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    }
  }, [
    connections,
    onConnect,
    quickConnectTarget,
    selectedGroupId,
    setDetailConnectionId,
    setInspectorMode,
    t
  ])

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || !quickConnectTarget) return
    event.preventDefault()
    void handleQuickConnect()
  }

  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--ssh-canvas)] text-[var(--ssh-text)]">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--ssh-border)] bg-[var(--ssh-surface)] px-3">
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-lg text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]"
            onClick={() => setSidebarCollapsed((current) => !current)}
            title={t('workspace.collapse', { defaultValue: 'Collapse' })}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="size-4" />
            ) : (
              <PanelLeftClose className="size-4" />
            )}
          </button>
          <button
            type="button"
            className="inline-flex size-8 items-center justify-center rounded-lg border border-[var(--ssh-border)] text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]"
            onClick={() => void loadAll()}
            title={t('list.refresh')}
          >
            <RefreshCw className="size-3.5" />
          </button>
          <Button
            size="sm"
            className="h-8 rounded-lg bg-[var(--ssh-accent)] px-3 text-xs font-medium text-[var(--ssh-accent-contrast)] shadow-none hover:opacity-90"
            onClick={startCreateConnection}
          >
            <Plus className="size-3.5" />
            {t('newConnection')}
          </Button>

          <div className="relative ml-2 min-w-[200px] max-w-[460px] flex-1">
            <Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-[var(--ssh-muted)]" />
            <input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder={t('workspace.searchOrConnect', {
                defaultValue: 'Search hosts or enter ssh user@host'
              })}
              className="h-8 w-full rounded-lg border border-[var(--ssh-border)] bg-[var(--ssh-canvas-subtle)] pl-9 pr-3 text-xs text-[var(--ssh-text)] outline-none placeholder:text-[var(--ssh-muted)] focus:border-[var(--ssh-accent)]"
            />
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="ml-auto inline-flex size-8 items-center justify-center rounded-lg border border-[var(--ssh-border)] text-[var(--ssh-muted)] transition-colors hover:bg-[var(--ssh-canvas-subtle)] hover:text-[var(--ssh-text)]"
                title={t('workspace.moreTools', { defaultValue: 'More tools' })}
              >
                <MoreHorizontal className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem
                onSelect={() => {
                  setEditingGroup(null)
                  setGroupDialogOpen(true)
                }}
              >
                <Folder className="size-4" />
                {t('workspace.newGroup', { defaultValue: 'New group' })}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setImportOpen(true)}>
                <FolderSync className="size-4" />
                {t('migration.importTitle', { defaultValue: 'Import connections' })}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleExportAll()}>
                <Download className="size-4" />
                {t('migration.exportTitle', { defaultValue: 'Export connections' })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <GroupRail
            groups={groups}
            connections={connections}
            selectedGroupId={selectedGroupId}
            collapsed={sidebarCollapsed}
            onSelectGroup={(groupId) => setSelectedGroupId(groupId)}
            onCreateGroup={() => {
              setEditingGroup(null)
              setGroupDialogOpen(true)
            }}
          />

          <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--ssh-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--ssh-border)] px-4 py-3">
              <div>
                <div className="text-sm font-semibold text-[var(--ssh-text)]">
                  {activeVaultLabel}
                </div>
                <div className="mt-0.5 text-xs text-[var(--ssh-muted)]">
                  {t('list.hostsSummary', {
                    defaultValue: '{{hosts}} hosts / {{online}} online',
                    hosts: visibleConnections.length,
                    online: onlineCount
                  })}
                </div>
              </div>

              {quickConnectTarget ? (
                <button
                  type="button"
                  className="rounded-lg border border-[var(--ssh-accent)]/30 bg-[var(--ssh-accent-soft)] px-3 py-1.5 font-mono text-xs text-[var(--ssh-text)]"
                  onClick={() => void handleQuickConnect()}
                >
                  {quickConnectTarget.command}
                </button>
              ) : null}
            </div>

            {visibleConnections.length === 0 ? (
              <div className="flex flex-1 items-center justify-center px-8">
                <div className="max-w-[380px] text-center">
                  <div className="mx-auto flex size-14 items-center justify-center rounded-2xl border border-[var(--ssh-border)] bg-[var(--ssh-canvas-subtle)] text-[var(--ssh-accent)]">
                    <Server className="size-6" />
                  </div>
                  <div className="mt-4 text-base font-semibold text-[var(--ssh-text)]">
                    {t('noConnections')}
                  </div>
                  <div className="mt-1.5 text-xs leading-5 text-[var(--ssh-muted)]">
                    {searchQuery.trim() ? t('workspace.noSearchMatches') : t('noConnectionsDesc')}
                  </div>
                  <Button
                    size="sm"
                    className="mt-5 h-9 rounded-lg bg-[var(--ssh-accent)] px-4 text-xs font-medium text-[var(--ssh-accent-contrast)] hover:opacity-90"
                    onClick={startCreateConnection}
                  >
                    <Plus className="size-3.5" />
                    {t('newConnection')}
                  </Button>
                </div>
              </div>
            ) : (
              <div ref={hostListRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
                <div
                  className={cn(
                    'grid items-center gap-2 border-b border-[var(--ssh-border)] bg-[var(--ssh-canvas-subtle)] px-4 py-2.5 text-xs font-medium text-[var(--ssh-muted)]',
                    HOST_GRID_COLS
                  )}
                >
                  <div>{t('list.columns.os', { defaultValue: 'OS' })}</div>
                  <div>{t('list.status', { defaultValue: 'Status' })}</div>
                  <div>{t('list.columns.name', { defaultValue: 'Name' })}</div>
                  <div>{t('list.columns.address', { defaultValue: 'Address' })}</div>
                  <div>{t('list.columns.info', { defaultValue: 'Info' })}</div>
                  <div className="text-right">
                    {t('list.columns.actions', { defaultValue: 'Actions' })}
                  </div>
                </div>

                <div className="relative" style={{ height: hostVirtualizer.getTotalSize() }}>
                  {hostVirtualizer.getVirtualItems().map((virtualRow) => {
                    const connection = visibleConnections[virtualRow.index]
                    if (!connection) return null
                    const testInfo = testStatus[connection.id]
                    const fresh =
                      typeof testInfo?.at === 'number' &&
                      Date.now() - testInfo.at < TEST_STATUS_TTL_MS
                    const testOk = fresh ? testInfo?.ok : undefined
                    const session = getSessionForConnection(sessions, connection.id)

                    return (
                      <div
                        key={connection.id}
                        ref={hostVirtualizer.measureElement}
                        data-index={virtualRow.index}
                        className="absolute left-0 top-0 w-full"
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                      >
                        <HostRow
                          connection={connection}
                          group={groups.find((group) => group.id === connection.groupId)}
                          session={session}
                          isSelected={
                            inspectorMode === 'edit' && detailConnectionId === connection.id
                          }
                          isTesting={testingId === connection.id}
                          testOk={testOk}
                          onSelect={() => handleSelectConnection(connection.id)}
                          onEdit={() => handleEditConnection(connection.id)}
                          onConnect={() => onConnect(connection.id)}
                          onTest={() => void handleTest(connection.id)}
                        />
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </main>
        </div>
      </div>

      <Dialog open={inspectorDialogOpen} onOpenChange={setInspectorDialogOpen}>
        <DialogContent
          className="max-h-[min(780px,calc(100vh-3rem))] gap-0 overflow-hidden border-border bg-background p-0 text-foreground sm:max-w-[580px]"
          showCloseButton
        >
          <DialogHeader className="border-b border-border px-5 py-4 pr-12">
            <DialogTitle className="text-base text-foreground">
              {inspectorMode === 'create' || !selectedConnection
                ? t('newConnection')
                : t('editConnection')}
            </DialogTitle>
            <DialogDescription className="truncate text-xs text-muted-foreground">
              {selectedConnection
                ? `${selectedConnection.username}@${selectedConnection.host}:${selectedConnection.port}`
                : t('workspace.newHostHint', {
                    defaultValue: 'Create a new SSH host profile.'
                  })}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[calc(100vh-8rem)] overflow-hidden">
            <SshConnectionInspector
              key={`${inspectorMode}-${selectedConnection?.id ?? 'new'}-${draftKey}`}
              mode={connections.length === 0 ? 'create' : inspectorMode}
              connection={selectedConnection}
              groups={groups}
              session={selectedSession}
              showHeader={false}
              onCancel={() => setInspectorDialogOpen(false)}
              onConnect={(connectionId) => {
                setInspectorDialogOpen(false)
                onConnect(connectionId)
              }}
              onSaved={(connectionId) => {
                setInspectorMode('edit')
                setDetailConnectionId(connectionId)
                setInspectorDialogOpen(false)
              }}
              onDelete={(connection) => void handleDeleteConnection(connection)}
              onManageGroups={() => {
                setEditingGroup(null)
                setGroupDialogOpen(true)
              }}
            />
          </div>
        </DialogContent>
      </Dialog>

      <SshGroupDialog
        open={groupDialogOpen}
        group={editingGroup}
        onClose={() => {
          setGroupDialogOpen(false)
          setEditingGroup(null)
        }}
      />

      <SshImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={() => {
          void loadAll()
        }}
      />
    </>
  )
}

export function SshConnectionList({ onConnect }: SshConnectionListProps): React.JSX.Element {
  const workspaceSection = useSshStore((state) => state.workspaceSection)

  const body = useMemo(() => {
    switch (workspaceSection) {
      case 'keychain':
        return <SshKeychainWorkspace />
      case 'forwarding':
        return <SshPortForwardingWorkspace />
      case 'snippets':
        return <SshSnippetsWorkspace />
      case 'knownHosts':
        return <SshKnownHostsWorkspace />
      case 'logs':
        return <SshLogsWorkspace />
      case 'sftp':
        return <SshSftpWorkspace />
      case 'hosts':
      default:
        return <HostsWorkspace onConnect={onConnect} />
    }
  }, [onConnect, workspaceSection])

  return (
    <div className="flex h-full w-full min-w-0 overflow-hidden bg-[var(--ssh-canvas)] text-[var(--ssh-text)]">
      {body}
    </div>
  )
}
