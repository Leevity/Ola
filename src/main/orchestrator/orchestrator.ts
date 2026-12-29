/**
 * WP-4.3: Edge Multi-Agent Orchestrator (Zero Electron UI dependency).
 * Runs identically on Desktop PC and headless Linux `ola-node`.
 * Ola-admin NEVER participates in planning, DAG execution, or node selection.
 */

import {
  DEFAULT_COORDINATOR_LEASE_TTL_MS,
  takeoverCoordinatorLease,
  type CoordinatorLease
} from '../../shared/orchestrator/coordinator-lease'
import type { TaskTicket } from '../../shared/domain/assistant-workspace-task'
import type { HandoffTicket } from '../../shared/handoff/handoff-ticket'
import { TaskTicketStore } from '../domain/task-ticket-store'
import {
  MAX_CONCURRENT_CHILD_STEPS,
  selectRunnableSteps,
  validateDagPlan,
  type DagPlan,
  type DagStepStatus
} from './dag-planner'
import { HandoffStore } from './handoff-store'
import { OrchestratorApprovalGate, type OrchestratorApprovalDecision } from './approval-gate'
import type { MeshSubtaskDispatcher } from './mesh-subtask-dispatcher'
import type { FencingTermStore } from './fencing-term-store'

export interface EdgeOrchestratorOptions {
  nodeId: string
  ticketStore: TaskTicketStore
  handoffStore: HandoffStore
  approvalGate?: OrchestratorApprovalGate
  dispatcher?: MeshSubtaskDispatcher
  fencingTermStore?: FencingTermStore
  maxConcurrentChildren?: number
}

export interface OrchestrationRunSummary {
  ticketId: string
  term: number
  completedSteps: string[]
  waitingApprovalSteps: string[]
  needsReviewSteps: string[]
  failedSteps: string[]
}

export class EdgeOrchestrator {
  readonly nodeId: string
  readonly ticketStore: TaskTicketStore
  readonly handoffStore: HandoffStore
  readonly approvalGate: OrchestratorApprovalGate
  private readonly dispatcher?: MeshSubtaskDispatcher
  private readonly fencingTermStore?: FencingTermStore
  private readonly maxConcurrentChildren: number
  private readonly leases = new Map<string, CoordinatorLease>()
  private readonly plans = new Map<string, DagPlan>()

  constructor(options: EdgeOrchestratorOptions) {
    this.nodeId = options.nodeId
    this.ticketStore = options.ticketStore
    this.handoffStore = options.handoffStore
    this.approvalGate = options.approvalGate ?? new OrchestratorApprovalGate()
    this.dispatcher = options.dispatcher
    this.fencingTermStore = options.fencingTermStore
    this.maxConcurrentChildren = Math.max(
      1,
      Math.min(
        options.maxConcurrentChildren ?? MAX_CONCURRENT_CHILD_STEPS,
        MAX_CONCURRENT_CHILD_STEPS
      )
    )
  }

  registerPlan(plan: DagPlan, initialFencingTerm = 1): CoordinatorLease {
    const check = validateDagPlan(plan)
    if (!check.valid) {
      throw new Error(`Invalid DAG plan: ${check.errors.join('; ')}`)
    }
    const term = Math.max(1, Math.floor(initialFencingTerm))
    if (this.fencingTermStore) {
      const termCheck = this.fencingTermStore.checkAndAdvanceTerm(plan.ticketId, term)
      if (!termCheck.ok) {
        throw new Error(`${termCheck.code}: ${termCheck.message}`)
      }
    }
    const now = Date.now()
    const stepCheckpoints: CoordinatorLease['stepCheckpoints'] = {}
    for (const step of plan.steps) {
      stepCheckpoints[step.stepId] = {
        stepId: step.stepId,
        state: 'pending',
        hasSideEffects: Boolean(step.hasSideEffects),
        updatedAt: now
      }
    }
    const lease: CoordinatorLease = {
      ticketId: plan.ticketId,
      coordinatorNodeId: this.nodeId,
      term,
      acquiredAt: now,
      expiresAt: now + DEFAULT_COORDINATOR_LEASE_TTL_MS,
      status: 'active',
      stepCheckpoints
    }
    this.plans.set(plan.ticketId, plan)
    this.leases.set(plan.ticketId, lease)
    this.ticketStore.update(plan.ticketId, {
      status: 'in_progress',
      assignedNodeId: this.nodeId
    })
    return lease
  }

  getLease(ticketId: string): CoordinatorLease | null {
    return this.leases.get(ticketId) ?? null
  }

  /**
   * Recover or hand off coordination to another edge node.
   * Increments `term` and marks any in-flight side-effect steps as `needs_review`.
   */
  recoverCoordinator(ticketId: string, newCoordinatorNodeId = this.nodeId): CoordinatorLease {
    const prev = this.leases.get(ticketId)
    if (!prev) throw new Error(`No coordinator lease found for ticket ${ticketId}`)
    const next = takeoverCoordinatorLease(prev, newCoordinatorNodeId)
    this.leases.set(ticketId, next)
    const hasNeedsReview = Object.values(next.stepCheckpoints).some(
      (cp) => cp.state === 'needs_review'
    )
    if (hasNeedsReview) {
      this.ticketStore.update(ticketId, {
        status: 'needs_review',
        assignedNodeId: newCoordinatorNodeId
      })
    }
    return next
  }

  confirmStep(
    approvalId: string,
    decision: OrchestratorApprovalDecision,
    resolvedBy?: string
  ): { ok: boolean; ticketId?: string; stepId?: string } {
    const resolved = this.approvalGate.resolve(approvalId, decision, resolvedBy)
    if (!resolved) return { ok: false }
    const lease = this.leases.get(resolved.ticketId)
    const cp = lease?.stepCheckpoints[resolved.stepId]
    if (cp) {
      cp.state = decision === 'approve' ? 'pending' : 'failed'
      cp.updatedAt = Date.now()
    }
    if (resolved.handoffId) {
      this.handoffStore.update(resolved.handoffId, {
        status: decision === 'approve' ? 'dispatched' : 'rejected'
      })
    }
    return { ok: true, ticketId: resolved.ticketId, stepId: resolved.stepId }
  }

  /**
   * Advances all runnable DAG steps (up to max 3 concurrent children).
   * Side-effect steps pause for explicit confirmation via ApprovalGate unless already approved.
   */
  async tick(
    ticketId: string,
    options?: { autoApproveSideEffects?: boolean }
  ): Promise<OrchestrationRunSummary> {
    const plan = this.plans.get(ticketId)
    const lease = this.leases.get(ticketId)
    if (!plan || !lease) throw new Error(`Orchestration state not found for ${ticketId}`)

    const statuses: Record<string, DagStepStatus> = {}
    for (const [stepId, cp] of Object.entries(lease.stepCheckpoints)) {
      statuses[stepId] = cp.state
    }

    const runnable = selectRunnableSteps(plan, statuses, this.maxConcurrentChildren)
    await Promise.all(
      runnable.map(async (step) => {
        const cp = lease.stepCheckpoints[step.stepId]
        const handoff: HandoffTicket = this.handoffStore.create({
          parentTicketId: ticketId,
          stepId: step.stepId,
          workspaceId: plan.workspaceId,
          fromAssistantId: 'orchestrator:edge',
          toAssistantId: step.assistantId ?? 'assistant:primary',
          toRunnerId: step.runnerId ?? null,
          goal: step.goal,
          acceptanceCriteria: step.acceptanceCriteria ?? [],
          hasSideEffects: Boolean(step.hasSideEffects),
          term: lease.term
        })
        cp.handoffId = handoff.handoffId

        if (step.hasSideEffects && !options?.autoApproveSideEffects) {
          cp.state = 'waiting_approval'
          cp.updatedAt = Date.now()
          this.handoffStore.update(handoff.handoffId, { status: 'waiting_approval' })
          this.approvalGate.requestApproval({
            ticketId,
            stepId: step.stepId,
            handoffId: handoff.handoffId,
            reason: `Side-effect step "${step.title}" requires user confirmation`
          })
          return
        }

        cp.state = 'running'
        cp.updatedAt = Date.now()
        this.handoffStore.update(handoff.handoffId, { status: 'in_progress' })

        if (!this.dispatcher) {
          cp.state = 'completed'
          cp.updatedAt = Date.now()
          this.handoffStore.update(handoff.handoffId, {
            status: 'completed',
            resultSummary: `Completed step ${step.stepId} locally`
          })
          return
        }

        const result = await this.dispatcher.dispatch(handoff, {
          runnerId: step.runnerId,
          requiredTags: step.requiredCapabilities
        })
        cp.assignedNodeId = result.assignedNodeId
        cp.updatedAt = Date.now()
        if (result.dispatched) {
          cp.state = 'completed'
          this.handoffStore.update(handoff.handoffId, {
            status: 'completed',
            targetNodeId: result.assignedNodeId,
            resultSummary: result.outputSummary ?? `Completed on ${result.assignedNodeId}`
          })
        } else {
          cp.state = 'failed'
          this.handoffStore.update(handoff.handoffId, {
            status: 'failed',
            resultSummary: result.error ?? 'Dispatch failed'
          })
        }
      })
    )

    const completedSteps: string[] = []
    const waitingApprovalSteps: string[] = []
    const needsReviewSteps: string[] = []
    const failedSteps: string[] = []
    for (const [stepId, cp] of Object.entries(lease.stepCheckpoints)) {
      if (cp.state === 'completed') completedSteps.push(stepId)
      else if (cp.state === 'waiting_approval') waitingApprovalSteps.push(stepId)
      else if (cp.state === 'needs_review') needsReviewSteps.push(stepId)
      else if (cp.state === 'failed') failedSteps.push(stepId)
    }

    if (failedSteps.length > 0) {
      this.ticketStore.update(ticketId, { status: 'failed' })
    } else if (needsReviewSteps.length > 0) {
      this.ticketStore.update(ticketId, { status: 'needs_review' })
    } else if (waitingApprovalSteps.length > 0) {
      this.ticketStore.update(ticketId, { status: 'waiting_approval' })
    } else if (completedSteps.length === plan.steps.length) {
      lease.status = 'completed'
      this.ticketStore.update(ticketId, { status: 'completed' })
    }

    return {
      ticketId,
      term: lease.term,
      completedSteps,
      waitingApprovalSteps,
      needsReviewSteps,
      failedSteps
    }
  }

  listTickets(workspaceId?: string): TaskTicket[] {
    return this.ticketStore.list(workspaceId ? { workspaceId } : {})
  }

  getTicket(ticketId: string): TaskTicket | null {
    return this.ticketStore.get(ticketId)
  }

  listHandoffs(parentTicketId?: string): HandoffTicket[] {
    return this.handoffStore.list(parentTicketId ? { parentTicketId } : {})
  }
}
