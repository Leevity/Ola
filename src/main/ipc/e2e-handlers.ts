import { app } from 'electron'
import { join } from 'node:path'
import { IPC } from '../../shared/ipc/contract'
import { loadP256DeviceIdentity } from '../remote/e2e/p256-identity'
import { PairedPeersStore } from '../remote/e2e/paired-peers'
import { registerMessagePackHandler } from './messagepack-handler'

function getPairedPeersStore(): PairedPeersStore {
  return new PairedPeersStore(join(app.getPath('userData'), 'e2e-paired-peers.json'))
}

export function registerE2eHandlers(): void {
  registerMessagePackHandler<void>(IPC.E2E_IDENTITY_GET, async () => {
    const identity = await loadP256DeviceIdentity()
    return {
      deviceId: identity.deviceId,
      publicPointBase64Url: identity.publicPoint.toString('base64url')
    }
  })

  registerMessagePackHandler<void>(IPC.E2E_PEERS_LIST, async () => {
    return await getPairedPeersStore().list()
  })

  registerMessagePackHandler<{ deviceId: string }>(IPC.E2E_PEERS_REVOKE, async (args) => {
    if (!args?.deviceId || typeof args.deviceId !== 'string') {
      throw new Error('deviceId is required')
    }
    return { revoked: await getPairedPeersStore().revoke(args.deviceId) }
  })
}
