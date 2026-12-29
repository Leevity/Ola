import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CronLeaseClient } from '../../src/main/cron/cron-lease-client'
import { FencingTermStore } from '../../src/main/orchestrator/fencing-term-store'
import {
  generateSubtaskNonce,
  signSubtaskEnvelope,
  type IssuerDeviceKeyInfo
} from '../../src/main/orchestrator/subtask-command-security'
import { generateDeviceCryptoIdentity } from '../../src/main/sync/hierarchical-key-manager'
import { HeadlessNodeCoordinator } from '../../src/node/node-coordinator'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('WP-ARCH-1 atomic fencing_term & split-brain stale coordinator rejection', () => {
  it('parses monotonic fencingTerm from CronLeaseClient acquire and getStatus responses', async () => {
    const client = new CronLeaseClient({
      request: (async (_method, reqPath) => {
        if (reqPath.includes('/acquire')) {
          return {
            granted: true,
            holderDeviceClass: 'desktop',
            leaseExpiresAt: '2026-12-24T12:10:00Z',
            fencingTerm: 4
          }
        }
        return {
          lease: {
            jobKey: 'job-sync-1',
            scheduledFor: '2026-12-24T12:00:00Z',
            holderDeviceId: 'dev-a',
            holderDeviceClass: 'desktop',
            leaseExpiresAt: '2026-12-24T12:10:00Z',
            status: 'held',
            fencingTerm: 4
          }
        }
      }) as <T = Record<string, unknown>>(
        method: 'GET' | 'POST',
        path: string,
        body?: Record<string, unknown>
      ) => Promise<T>
    })

    const acq = await client.acquire({
      jobKey: 'job-sync-1',
      scheduledFor: Date.parse('2026-12-24T12:00:00Z')
    })
    expect(acq.acquired).toBe(true)
    expect(acq.fencingTerm).toBe(4)

    const status = await client.getStatus('job-sync-1', Date.parse('2026-12-24T12:00:00Z'))
    expect(status?.fencingTerm).toBe(4)
  })

  it('persists max_seen_term across execution node restarts and rejects stale coordinator with STALE_COORDINATOR_TERM', () => {
    const dataDir = makeTempDir('ola-arch1-node-')
    const coordA = generateDeviceCryptoIdentity()
    const coordB = generateDeviceCryptoIdentity()
    const keys = new Map<string, IssuerDeviceKeyInfo>([
      [
        'coord-a',
        { deviceId: 'coord-a', signingPublicKey: coordA.signingPublicKey, status: 'active' }
      ],
      [
        'coord-b',
        { deviceId: 'coord-b', signingPublicKey: coordB.signingPublicKey, status: 'active' }
      ]
    ])
    const nowMs = Date.parse('2026-12-24T12:00:00Z')

    // Execution node instance #1 receives term 1 from Coordinator A, then term 2 after Coordinator B takeover
    const node1 = new HeadlessNodeCoordinator({ nodeId: 'exec-node-1', dataDir })

    const cmdTerm1 = signSubtaskEnvelope(
      {
        jobId: 'dag-split-brain-1',
        subtaskId: 'sub-1',
        issuerDeviceId: 'coord-a',
        issuedAt: '2026-12-24T12:00:00Z',
        nonce: generateSubtaskNonce(),
        fencingTerm: 1,
        workspaceHash: 'b'.repeat(64),
        payload: Buffer.from('{"step":1}').toString('base64')
      },
      coordA.signingPrivateKey
    )
    expect(node1.verifyIncomingSubtask(cmdTerm1, (id) => keys.get(id) ?? null, nowMs).ok).toBe(true)

    const cmdTerm2 = signSubtaskEnvelope(
      {
        jobId: 'dag-split-brain-1',
        subtaskId: 'sub-2',
        issuerDeviceId: 'coord-b',
        issuedAt: '2026-12-24T12:00:01Z',
        nonce: generateSubtaskNonce(),
        fencingTerm: 2,
        workspaceHash: 'b'.repeat(64),
        payload: Buffer.from('{"step":2}').toString('base64')
      },
      coordB.signingPrivateKey
    )
    expect(node1.verifyIncomingSubtask(cmdTerm2, (id) => keys.get(id) ?? null, nowMs).ok).toBe(true)

    // Simulate execution node restart: new HeadlessNodeCoordinator loads persisted max_seen_term = 2
    const nodeRestarted = new HeadlessNodeCoordinator({ nodeId: 'exec-node-1', dataDir })
    expect(nodeRestarted.fencingTermStore.getMaxSeenTerm('dag-split-brain-1')).toBe(2)

    // Stale Coordinator A wakes up and sends a brand-new validly signed command with old term=1
    const staleCmdFromA = signSubtaskEnvelope(
      {
        jobId: 'dag-split-brain-1',
        subtaskId: 'sub-stale',
        issuerDeviceId: 'coord-a',
        issuedAt: '2026-12-24T12:00:02Z',
        nonce: generateSubtaskNonce(),
        fencingTerm: 1,
        workspaceHash: 'b'.repeat(64),
        payload: Buffer.from('{"step":"stale"}').toString('base64')
      },
      coordA.signingPrivateKey
    )
    const staleRes = nodeRestarted.verifyIncomingSubtask(
      staleCmdFromA,
      (id) => keys.get(id) ?? null,
      nowMs
    )
    expect(staleRes.ok).toBe(false)
    if (!staleRes.ok) {
      expect(staleRes.code).toBe('STALE_COORDINATOR_TERM')
    }

    // Direct FencingTermStore verification
    const reloadedStore = new FencingTermStore(path.join(dataDir, 'max-seen-terms.json'))
    expect(reloadedStore.checkAndAdvanceTerm('dag-split-brain-1', 1).ok).toBe(false)
    expect(reloadedStore.checkAndAdvanceTerm('dag-split-brain-1', 2).ok).toBe(true)
    expect(reloadedStore.checkAndAdvanceTerm('dag-split-brain-1', 3).ok).toBe(true)
  })
})
