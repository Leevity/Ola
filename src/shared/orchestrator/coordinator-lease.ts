/**
 * WP-4.3: Edge Coordinator Lease & Recovery State.
 * Pure TypeScript shared module.
 * All orchestration runs on edge nodes; term monotonically increments on handoff/takeover.
 */

export type CoordinatorStepState =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'needs_review'
  | 'completed'
  | 'failed'

export interface CoordinatorStepCheckpoint {
  stepId: string
  state: CoordinatorStepState
  hasSideEffects: boolean
  assignedNodeId?: string | null
  handoffId?: string | null
  updatedAt: number
}

export interface CoordinatorLease {
  ticketId: string
  coordinatorNodeId: string
  /** Monotonically increasing fencing token; increments on every coordinator takeover/handoff. */
  term: number
  acquiredAt: number
  expiresAt: number
  status: 'active' | 'released' | 'expired' | 'completed'
  stepCheckpoints: Record<string, CoordinatorStepCheckpoint>
}

export const DEFAULT_COORDINATOR_LEASE_TTL_MS = 10 * 60 * 1000

export function isCoordinatorLeaseExpired(lease: CoordinatorLease, now = Date.now()): boolean {
  return lease.status === 'expired' || now >= lease.expiresAt
}

/**
 * Transfers or recovers a coordinator lease onto `newCoordinatorNodeId`, incrementing `term`
 * and marking any in-flight side-effect steps as `needs_review` so they are never blindly re-run.
 */
export function takeoverCoordinatorLease(
  previous: CoordinatorLease,
  newCoordinatorNodeId: string,
  now = Date.now(),
  ttlMs = DEFAULT_COORDINATOR_LEASE_TTL_MS
): CoordinatorLease {
  const nextCheckpoints: Record<string, CoordinatorStepCheckpoint> = {}
  for (const [stepId, cp] of Object.entries(previous.stepCheckpoints)) {
    if (cp.state === 'running' && cp.hasSideEffects) {
      nextCheckpoints[stepId] = {
        ...cp,
        state: 'needs_review',
        updatedAt: now
      }
    } else if (cp.state === 'running') {
      nextCheckpoints[stepId] = {
        ...cp,
        state: 'pending',
        updatedAt: now
      }
    } else {
      nextCheckpoints[stepId] = { ...cp }
    }
  }

  return {
    ticketId: previous.ticketId,
    coordinatorNodeId: newCoordinatorNodeId,
    term: previous.term + 1,
    acquiredAt: now,
    expiresAt: now + ttlMs,
    status: 'active',
    stepCheckpoints: nextCheckpoints
  }
}
