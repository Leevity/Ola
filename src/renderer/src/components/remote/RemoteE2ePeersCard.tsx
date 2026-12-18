import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, KeyRound, RefreshCw, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Badge } from '@renderer/components/ui/badge'
import { Button } from '@renderer/components/ui/button'
import { IPC } from '@renderer/lib/ipc/channels'
import { ipcClient } from '@renderer/lib/ipc/ipc-client'
import type { PairedPeerRecord } from '../../../../shared/remote/paired-peer-types'

interface E2eIdentityInfo {
  deviceId: string
  publicPointBase64Url: string
}

export function RemoteE2ePeersCard(): React.JSX.Element {
  const { t } = useTranslation()
  const [identity, setIdentity] = useState<E2eIdentityInfo | null>(null)
  const [peers, setPeers] = useState<PairedPeerRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      const [idInfo, peerList] = await Promise.all([
        ipcClient.invoke(IPC.E2E_IDENTITY_GET) as Promise<E2eIdentityInfo>,
        ipcClient.invoke(IPC.E2E_PEERS_LIST) as Promise<PairedPeerRecord[]>
      ])
      const nextPeers = Array.isArray(peerList) ? peerList : []
      setIdentity(idInfo)
      setPeers(nextPeers)
      if (nextPeers.length > 0) setExpanded(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleRevoke = async (deviceId: string): Promise<void> => {
    setLoading(true)
    try {
      await ipcClient.invoke(IPC.E2E_PEERS_REVOKE, { deviceId })
      toast.success(t('remoteE2e.revoked', { defaultValue: 'Paired device revoked' }))
      await load()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="rounded-xl border">
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium"
        >
          {expanded ? (
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          )}
          <KeyRound className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">
            {t('remoteE2e.title', { defaultValue: 'End-to-End Device Security' })}
          </span>
          <Badge variant="outline" className="text-[10px]">
            P-256 · {peers.length}
          </Badge>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0"
          disabled={loading}
          aria-label={t('remoteE2e.refresh', { defaultValue: 'Refresh E2E peers' })}
          onClick={() => void load()}
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {expanded ? (
        <div className="space-y-3 border-t px-4 py-3">
          {identity ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">
                  {t('remoteE2e.deviceId', { defaultValue: 'Local P-256 Device ID' })}
                </div>
                <div className="truncate font-mono font-medium">{identity.deviceId}</div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 shrink-0"
                aria-label={t('remoteE2e.copyDeviceId', { defaultValue: 'Copy device ID' })}
                onClick={() => {
                  void navigator.clipboard.writeText(identity.deviceId)
                  toast.success(t('remoteE2e.copied', { defaultValue: 'Device ID copied' }))
                }}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
          ) : null}

          {error ? <p className="text-xs text-destructive">{error}</p> : null}

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">
              {t('remoteE2e.pairedPeers', {
                count: peers.length,
                defaultValue: 'Paired Devices ({{count}})'
              })}
            </div>
            {peers.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('remoteE2e.empty', { defaultValue: 'No E2E paired devices yet.' })}
              </p>
            ) : (
              peers.map((peer) => (
                <div
                  key={peer.deviceId}
                  className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium">{peer.name}</div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {peer.deviceId}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0 px-2 text-destructive hover:text-destructive"
                    disabled={loading}
                    onClick={() => void handleRevoke(peer.deviceId)}
                  >
                    <Trash2 className="mr-1 size-3.5" />
                    {t('remoteE2e.revoke', { defaultValue: 'Revoke' })}
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}
