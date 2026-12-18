import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUpRight,
  ChevronDown,
  FolderOpen,
  KeyRound,
  LockKeyhole,
  Plus,
  Save,
  Terminal,
  Trash2,
  UserCircle2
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
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'

interface SshConnectionInspectorProps {
  mode: 'create' | 'edit'
  connection: SshConnection | null
  groups: SshGroup[]
  session: SshSession | undefined
  showHeader?: boolean
  onCancel?: () => void
  onConnect: (connectionId: string) => void
  onSaved: (connectionId: string) => void
  onDelete: (connection: SshConnection) => void
  onManageGroups: () => void
}

type FormState = {
  name: string
  host: string
  port: string
  username: string
  authType: SshConnection['authType']
  password: string
  privateKeyPath: string
  passphrase: string
  groupId: string
  defaultDirectory: string
  startupCommand: string
  proxyJump: string
  keepAliveInterval: string
}

function joinFsPath(...parts: string[]): string {
  if (parts.length === 0) return ''
  const separator = parts[0]?.includes('\\') ? '\\' : '/'
  const trimTrailing = (value: string): string => {
    let result = value
    while (result.length > 1 && result.endsWith(separator)) {
      result = result.slice(0, -1)
    }
    return result
  }
  const trimBoth = (value: string): string => {
    let result = value
    while (result.startsWith(separator)) {
      result = result.slice(1)
    }
    while (result.endsWith(separator)) {
      result = result.slice(0, -1)
    }
    return result
  }

  return parts
    .filter(Boolean)
    .map((part, index) => {
      const normalized = separator === '\\' ? part.replace(/\//g, '\\') : part.replace(/\\/g, '/')
      if (index === 0) return trimTrailing(normalized)
      return trimBoth(normalized)
    })
    .join(separator)
}

function createInitialState(connection: SshConnection | null): FormState {
  return {
    name: connection?.name ?? '',
    host: connection?.host ?? '',
    port: String(connection?.port ?? 22),
    username: connection?.username ?? '',
    authType: connection?.authType ?? 'password',
    password: '',
    privateKeyPath: connection?.privateKeyPath ?? '',
    passphrase: '',
    groupId: connection?.groupId ?? '__none__',
    defaultDirectory: connection?.defaultDirectory ?? '',
    startupCommand: connection?.startupCommand ?? '',
    proxyJump: connection?.proxyJump ?? '',
    keepAliveInterval: String(connection?.keepAliveInterval ?? 60)
  }
}

function hasAdvancedValues(connection: SshConnection | null): boolean {
  if (!connection) return false
  return Boolean(
    connection.proxyJump?.trim() ||
      connection.defaultDirectory?.trim() ||
      connection.startupCommand?.trim() ||
      (connection.keepAliveInterval && connection.keepAliveInterval !== 60)
  )
}

function Field({
  label,
  hint,
  className,
  children
}: {
  label: string
  hint?: string
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={className}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label className="text-xs font-medium text-muted-foreground">{label}</label>
        {hint ? <span className="text-[11px] text-muted-foreground/80">{hint}</span> : null}
      </div>
      {children}
    </div>
  )
}

export function SshConnectionInspector({
  mode,
  connection,
  groups,
  session,
  showHeader = true,
  onCancel,
  onConnect,
  onSaved,
  onDelete,
  onManageGroups
}: SshConnectionInspectorProps): React.JSX.Element {
  const { t } = useTranslation('ssh')
  const isEditing = mode === 'edit' && !!connection
  const [formState, setFormState] = useState<FormState>(() => createInitialState(connection))
  const [saving, setSaving] = useState(false)
  const [installingKey, setInstallingKey] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(() => hasAdvancedValues(connection))

  useEffect(() => {
    setFormState(createInitialState(connection))
    setAdvancedOpen(hasAdvancedValues(connection))
  }, [connection])

  const setField = <K extends keyof FormState>(key: K, value: FormState[K]): void => {
    setFormState((current) => ({ ...current, [key]: value }))
  }

  const snapshot = useMemo(
    () =>
      JSON.stringify({
        name: formState.name.trim(),
        host: formState.host.trim(),
        port: formState.port.trim(),
        username: formState.username.trim(),
        authType: formState.authType,
        privateKeyPath: formState.privateKeyPath.trim(),
        groupId: formState.groupId,
        defaultDirectory: formState.defaultDirectory.trim(),
        startupCommand: formState.startupCommand.trim(),
        proxyJump: formState.proxyJump.trim(),
        keepAliveInterval: formState.keepAliveInterval.trim()
      }),
    [formState]
  )

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        name: connection?.name ?? '',
        host: connection?.host ?? '',
        port: String(connection?.port ?? 22),
        username: connection?.username ?? '',
        authType: connection?.authType ?? 'password',
        privateKeyPath: connection?.privateKeyPath ?? '',
        groupId: connection?.groupId ?? '__none__',
        defaultDirectory: connection?.defaultDirectory ?? '',
        startupCommand: connection?.startupCommand ?? '',
        proxyJump: connection?.proxyJump ?? '',
        keepAliveInterval: String(connection?.keepAliveInterval ?? 60)
      }),
    [connection]
  )

  const requirePassword =
    formState.authType === 'password' && (!isEditing || connection?.authType !== 'password')
  const requirePrivateKey =
    formState.authType === 'privateKey' &&
    (!isEditing || connection?.authType !== 'privateKey' || !connection?.privateKeyPath)
  const connectionAddress = connection
    ? `${connection.username}@${connection.host}:${connection.port}`
    : null

  const canSubmit =
    formState.name.trim().length > 0 &&
    formState.host.trim().length > 0 &&
    formState.username.trim().length > 0 &&
    (!requirePassword || formState.password.trim().length > 0) &&
    (!requirePrivateKey || formState.privateKeyPath.trim().length > 0)

  const isDirty =
    mode === 'create'
      ? snapshot !== JSON.stringify(createInitialState(null))
      : snapshot !== initialSnapshot

  const handleSelectKeyFile = async (): Promise<void> => {
    const result = await ipcClient.invoke(IPC.FS_SELECT_FILE)
    if (!result || typeof result !== 'object') return
    if ((result as { canceled?: boolean }).canceled) return
    const filePath = (result as { path?: string }).path
    if (filePath) {
      setField('privateKeyPath', filePath)
    }
  }

  const loadDefaultPublicKey = async (): Promise<
    { pubContent: string; privateKeyPath: string } | { error: string }
  > => {
    const homeResult = await ipcClient.invoke(IPC.APP_HOMEDIR)
    const homeDir =
      homeResult && typeof homeResult === 'object' && 'path' in homeResult
        ? String((homeResult as { path?: string }).path ?? '')
        : String(homeResult ?? '')

    if (!homeDir) return { error: 'Failed to resolve home directory' }

    const sshDir = joinFsPath(homeDir, '.ssh')
    const candidates = ['id_ed25519', 'id_rsa', 'id_ecdsa', 'id_dsa', 'identity']

    for (const base of candidates) {
      const publicKeyPath = joinFsPath(sshDir, `${base}.pub`)
      const doc = await ipcClient.invoke(IPC.FS_READ_DOCUMENT, { path: publicKeyPath })
      if (
        doc &&
        typeof doc === 'object' &&
        'content' in doc &&
        typeof (doc as { content?: string }).content === 'string'
      ) {
        return {
          pubContent: String((doc as { content: string }).content),
          privateKeyPath: joinFsPath(sshDir, base)
        }
      }
    }

    return { error: 'No public key found under ~/.ssh' }
  }

  const handleCopyPublicKey = async (): Promise<void> => {
    try {
      const result = await loadDefaultPublicKey()
      if ('error' in result) {
        toast.error(t('form.publicKeyLoadFailed'))
        return
      }

      await navigator.clipboard.writeText(result.pubContent)
      setField('privateKeyPath', formState.privateKeyPath || result.privateKeyPath)
      toast.success(t('form.publicKeyCopied'))
    } catch (error) {
      toast.error(String(error))
    }
  }

  const handleInstallPublicKey = async (): Promise<void> => {
    if (!connection?.id) {
      toast.error(t('form.saveBeforeInstallKey'))
      return
    }

    setInstallingKey(true)
    try {
      const result = await loadDefaultPublicKey()
      if ('error' in result) {
        toast.error(t('form.publicKeyLoadFailed'))
        return
      }

      const installResult = await ipcClient.invoke(IPC.SSH_AUTH_INSTALL_PUBLIC_KEY, {
        connectionId: connection.id,
        publicKey: result.pubContent
      })
      if (installResult && typeof installResult === 'object' && 'error' in installResult) {
        toast.error(String((installResult as { error?: string }).error ?? t('form.installFailed')))
        return
      }

      setFormState((current) => ({
        ...current,
        authType: 'privateKey',
        privateKeyPath: current.privateKeyPath || result.privateKeyPath
      }))
      toast.success(t('form.publicKeyInstalled'))
    } finally {
      setInstallingKey(false)
    }
  }

  const persistConnection = async (): Promise<string | null> => {
    if (!canSubmit) return null

    const payload = {
      name: formState.name.trim(),
      host: formState.host.trim(),
      port: parseInt(formState.port, 10) || 22,
      username: formState.username.trim(),
      authType: formState.authType,
      groupId: formState.groupId === '__none__' ? undefined : formState.groupId,
      defaultDirectory: formState.defaultDirectory.trim() || undefined,
      startupCommand: formState.startupCommand.trim() || undefined,
      proxyJump: formState.proxyJump.trim() || undefined,
      keepAliveInterval: parseInt(formState.keepAliveInterval, 10) || 60
    }

    setSaving(true)
    try {
      if (isEditing && connection) {
        const updateData: Record<string, unknown> = {
          ...payload,
          groupId: formState.groupId === '__none__' ? null : formState.groupId
        }
        if (formState.password) updateData.password = formState.password
        if (formState.privateKeyPath) updateData.privateKeyPath = formState.privateKeyPath
        if (formState.passphrase) updateData.passphrase = formState.passphrase

        await useSshStore.getState().updateConnection(connection.id, updateData)
        onSaved(connection.id)
        return connection.id
      }

      const id = await useSshStore.getState().createConnection({
        ...payload,
        password: formState.password || undefined,
        privateKeyPath: formState.privateKeyPath.trim() || undefined,
        passphrase: formState.passphrase || undefined
      })
      onSaved(id)
      return id
    } finally {
      setSaving(false)
    }
  }

  const handleSave = async (): Promise<void> => {
    const id = await persistConnection()
    if (!id) return
    toast.success(t('saved'))
  }

  const handlePrimaryAction = async (): Promise<void> => {
    if (session?.status === 'connected' && connection?.id) {
      onConnect(connection.id)
      return
    }

    const id = await persistConnection()
    if (!id) return
    onConnect(id)
  }

  const handleTestCurrent = async (): Promise<void> => {
    const id = await persistConnection()
    if (!id) return

    const result = await useSshStore.getState().testConnection(id)
    if (result.success) {
      toast.success(t('connectionSuccess'))
      return
    }

    toast.error(result.error || t('connectionFailed'))
  }

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      {showHeader ? (
        <div className="border-b border-border px-5 py-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-base font-semibold">
                {isEditing && connection
                  ? connection.name
                  : t('dashboard.serverDetails', { defaultValue: 'Host Details' })}
              </div>
              <div className="mt-1 truncate text-xs text-muted-foreground">
                {isEditing && connectionAddress
                  ? connectionAddress
                  : t('workspace.newHostHint', { defaultValue: 'Create a new SSH host profile' })}
              </div>
            </div>
            {isEditing && connection ? (
              <Button
                variant="ghost"
                size="icon-sm"
                className="rounded-full text-muted-foreground hover:text-destructive"
                onClick={() => onDelete(connection)}
                title={t('deleteConnection')}
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <Field label={t('form.name')}>
              <Input
                value={formState.name}
                onChange={(event) => setField('name', event.target.value)}
                placeholder={t('form.namePlaceholder')}
                className="h-9"
              />
            </Field>

            <div className="flex items-end gap-2">
              <Field label={t('form.group')} className="w-36">
                <Select
                  value={formState.groupId}
                  onValueChange={(value) => setField('groupId', value)}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">{t('form.groupNone')}</SelectItem>
                    {groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Button
                variant="outline"
                size="icon"
                className="size-9 shrink-0"
                onClick={onManageGroups}
                title={t('newGroup')}
                aria-label={t('newGroup')}
              >
                <Plus className="size-4" />
              </Button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_96px]">
            <Field label={t('form.host')}>
              <Input
                value={formState.host}
                onChange={(event) => setField('host', event.target.value)}
                placeholder={t('form.hostPlaceholder')}
                className="h-9 font-mono text-xs"
              />
            </Field>
            <Field label={t('form.port')}>
              <Input
                value={formState.port}
                onChange={(event) => setField('port', event.target.value)}
                inputMode="numeric"
                className="h-9 font-mono text-xs"
              />
            </Field>
          </div>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
            <Field label={t('form.username')}>
              <div className="relative">
                <UserCircle2 className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={formState.username}
                  onChange={(event) => setField('username', event.target.value)}
                  placeholder={t('form.usernamePlaceholder')}
                  className="h-9 pl-9"
                />
              </div>
            </Field>

            <Field label={t('form.authType')}>
              <Select
                value={formState.authType}
                onValueChange={(value) => setField('authType', value as SshConnection['authType'])}
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="password">{t('form.authPassword')}</SelectItem>
                  <SelectItem value="privateKey">{t('form.authPrivateKey')}</SelectItem>
                  <SelectItem value="agent">{t('form.authAgent')}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          {formState.authType === 'password' ? (
            <Field label={t('form.password')}>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <LockKeyhole className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={formState.password}
                    onChange={(event) => setField('password', event.target.value)}
                    placeholder={isEditing ? '••••••••' : t('form.passwordPlaceholder')}
                    type="password"
                    className="h-9 pl-9"
                  />
                </div>
                {isEditing ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 shrink-0"
                    onClick={() => void handleInstallPublicKey()}
                    disabled={installingKey}
                  >
                    <KeyRound className="size-3.5" />
                    {t('form.installPublicKey')}
                  </Button>
                ) : null}
              </div>
            </Field>
          ) : null}

          {formState.authType === 'privateKey' ? (
            <div className="space-y-3">
              <Field label={t('form.privateKey')}>
                <div className="flex gap-2">
                  <Input
                    value={formState.privateKeyPath}
                    onChange={(event) => setField('privateKeyPath', event.target.value)}
                    placeholder={t('form.privateKeyPlaceholder')}
                    className="h-9 font-mono text-xs"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9 shrink-0"
                    onClick={() => void handleSelectKeyFile()}
                  >
                    <FolderOpen className="size-3.5" />
                    {t('form.selectKeyFile')}
                  </Button>
                </div>
              </Field>

              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <Field label={t('form.passphrase')}>
                  <Input
                    value={formState.passphrase}
                    onChange={(event) => setField('passphrase', event.target.value)}
                    placeholder={t('form.passphrasePlaceholder')}
                    type="password"
                    className="h-9"
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-9"
                    onClick={() => void handleCopyPublicKey()}
                  >
                    <KeyRound className="size-3.5" />
                    {t('form.autoLoadPublicKey')}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {formState.authType === 'agent' ? (
            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground">
              {t('workspace.agentAuthHint', {
                defaultValue: 'This connection authenticates through the local SSH agent.'
              })}
            </div>
          ) : null}

          <div className="rounded-lg border border-border bg-card">
            <button
              type="button"
              onClick={() => setAdvancedOpen((open) => !open)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <span>{t('form.advanced')}</span>
              <ChevronDown
                className={cn('size-4 transition-transform', advancedOpen && 'rotate-180')}
              />
            </button>

            {advancedOpen ? (
              <div className="space-y-3 border-t border-border p-3.5">
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
                  <Field label={t('form.proxyJump')}>
                    <Input
                      value={formState.proxyJump}
                      onChange={(event) => setField('proxyJump', event.target.value)}
                      placeholder={t('form.proxyJumpPlaceholder')}
                      className="h-9 font-mono text-xs"
                    />
                  </Field>
                  <Field label={t('form.keepAlive')}>
                    <Input
                      value={formState.keepAliveInterval}
                      onChange={(event) => setField('keepAliveInterval', event.target.value)}
                      inputMode="numeric"
                      className="h-9 font-mono text-xs"
                    />
                  </Field>
                </div>

                <Field label={t('form.defaultDirectory')}>
                  <Input
                    value={formState.defaultDirectory}
                    onChange={(event) => setField('defaultDirectory', event.target.value)}
                    placeholder="/home/ubuntu/project"
                    className="h-9 font-mono text-xs"
                  />
                </Field>

                <Field label={t('form.startupCommand')}>
                  <Input
                    value={formState.startupCommand}
                    onChange={(event) => setField('startupCommand', event.target.value)}
                    placeholder={t('form.startupCommandPlaceholder')}
                    className="h-9 font-mono text-xs"
                  />
                </Field>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-background px-5 py-3.5">
        {isEditing && connection && !showHeader ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => onDelete(connection)}
          >
            <Trash2 className="size-3.5" />
            {t('deleteConnection')}
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          onClick={() => void handleTestCurrent()}
          disabled={!canSubmit || saving}
        >
          {t('testConnection')}
        </Button>

        <div className="ml-auto flex items-center gap-2">
          {onCancel ? (
            <Button variant="ghost" size="sm" onClick={onCancel}>
              {t('form.cancel')}
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void handleSave()}
            disabled={!canSubmit || saving || (!isDirty && isEditing)}
          >
            <Save className="size-3.5" />
            {isEditing ? t('form.save') : t('groupDialog.create', { defaultValue: 'Create' })}
          </Button>
          <Button
            size="sm"
            onClick={() => void handlePrimaryAction()}
            disabled={!canSubmit || saving}
          >
            {session?.status === 'connected' ? (
              <Terminal className="size-3.5" />
            ) : (
              <ArrowUpRight className="size-3.5" />
            )}
            {session?.status === 'connected' ? t('openTerminal') : t('connect')}
          </Button>
        </div>
      </div>
    </div>
  )
}
