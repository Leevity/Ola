import { PauseCircle, PlayCircle, ShieldOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@renderer/components/ui/button'
import { useRemoteAgentStore } from '@renderer/stores/remote-agent-store'

export interface AgentAccessPanelProps {
  onToggleWritePaused?: (connectionId: string, nextPaused: boolean) => Promise<void>
  onRevokeConnection: (connectionId: string) => Promise<void>
}

export function AgentAccessPanel({
  onToggleWritePaused,
  onRevokeConnection
}: AgentAccessPanelProps): React.JSX.Element | null {
  const { t } = useTranslation('layout')
  const activeConnection = useRemoteAgentStore((state) => state.activeConnection)
  const revoking = useRemoteAgentStore((state) => state.revoking)

  if (!activeConnection) return null

  const {
    connectionId,
    peerName,
    peerDeviceId,
    permissions,
    attachedSessionIds,
    pendingApprovalCount,
    writeDisabled,
    expiresAt
  } = activeConnection

  return (
    <div
      className="mt-2 rounded-md border border-border/80 bg-background/80 p-2.5 text-xs"
      data-testid="remote-agent-access-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{peerName || peerDeviceId}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {t('remote.agentSessionsAttached', {
              defaultValue: 'Attached: {{count}} · Approvals: {{approvals}}',
              count: attachedSessionIds.length,
              approvals: pendingApprovalCount
            })}
          </p>
        </div>
        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          {writeDisabled
            ? t('remote.agentReadOnly', { defaultValue: 'Read-only' })
            : t('remote.agentActive', { defaultValue: 'RPC Active' })}
        </span>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1">
        {permissions.slice(0, 6).map((perm) => (
          <span
            key={perm}
            className="rounded border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
          >
            {perm}
          </span>
        ))}
      </div>

      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="truncate text-[10px] text-muted-foreground">
          {t('remote.agentExpiresAt', {
            defaultValue: 'Expires {{time}}',
            time: new Date(expiresAt).toLocaleTimeString()
          })}
        </span>
        <div className="flex items-center gap-1.5">
          {onToggleWritePaused ? (
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              disabled={revoking}
              onClick={() => void onToggleWritePaused(connectionId, !writeDisabled)}
            >
              {writeDisabled ? (
                <PlayCircle className="mr-1 size-3" />
              ) : (
                <PauseCircle className="mr-1 size-3" />
              )}
              {writeDisabled
                ? t('remote.agentResumeWrite', { defaultValue: 'Resume write' })
                : t('remote.agentPauseWrite', { defaultValue: 'Pause write' })}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="destructive"
            className="h-6 px-2 text-[11px]"
            disabled={revoking}
            onClick={() => void onRevokeConnection(connectionId)}
          >
            <ShieldOff className="mr-1 size-3" />
            {t('remote.agentRevoke', { defaultValue: 'Revoke' })}
          </Button>
        </div>
      </div>
    </div>
  )
}
