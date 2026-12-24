/**
 * WP-4.3: Edge DAG Planner (runs strictly on user edge nodes, zero cloud AI orchestration).
 */

export const MAX_CONCURRENT_CHILD_STEPS = 3

export interface DagStepSpec {
  stepId: string
  title: string
  goal: string
  dependsOn: string[]
  assistantId?: string
  runnerId?: string
  requiredCapabilities?: string[]
  hasSideEffects?: boolean
  acceptanceCriteria?: string[]
}

export interface DagPlan {
  ticketId: string
  workspaceId: string
  steps: DagStepSpec[]
  createdAt: number
}

export type DagStepStatus =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'needs_review'
  | 'completed'
  | 'failed'

export function validateDagPlan(plan: DagPlan): { valid: boolean; errors: string[] } {
  const errors: string[] = []
  const ids = new Set<string>()
  for (const step of plan.steps) {
    if (!step.stepId.trim()) {
      errors.push('Step ID must not be empty')
      continue
    }
    if (ids.has(step.stepId)) {
      errors.push(`Duplicate stepId: ${step.stepId}`)
    }
    ids.add(step.stepId)
  }

  for (const step of plan.steps) {
    for (const dep of step.dependsOn) {
      if (!ids.has(dep)) {
        errors.push(`Step ${step.stepId} depends on unknown step ${dep}`)
      }
      if (dep === step.stepId) {
        errors.push(`Step ${step.stepId} cannot depend on itself`)
      }
    }
  }

  // Kahn's algorithm for cycle detection
  const inDegree = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const step of plan.steps) {
    inDegree.set(step.stepId, step.dependsOn.filter((d) => ids.has(d)).length)
    for (const dep of step.dependsOn) {
      if (!adj.has(dep)) adj.set(dep, [])
      adj.get(dep)!.push(step.stepId)
    }
  }
  const queue = [...inDegree.entries()].filter(([, deg]) => deg === 0).map(([id]) => id)
  let visited = 0
  while (queue.length > 0) {
    const curr = queue.shift()!
    visited++
    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1
      inDegree.set(next, nextDeg)
      if (nextDeg === 0) queue.push(next)
    }
  }
  if (visited !== ids.size) {
    errors.push('DAG plan contains a dependency cycle')
  }

  return { valid: errors.length === 0, errors }
}

/**
 * Selects up to `maxConcurrent` (default 3) ready steps whose dependencies are all completed.
 */
export function selectRunnableSteps(
  plan: DagPlan,
  statuses: Readonly<Record<string, DagStepStatus>>,
  maxConcurrent = MAX_CONCURRENT_CHILD_STEPS
): DagStepSpec[] {
  const runningCount = Object.values(statuses).filter((s) => s === 'running').length
  const availableSlots = Math.max(0, maxConcurrent - runningCount)
  if (availableSlots === 0) return []

  const ready: DagStepSpec[] = []
  for (const step of plan.steps) {
    const status = statuses[step.stepId] ?? 'pending'
    if (status !== 'pending') continue
    const depsDone = step.dependsOn.every((dep) => statuses[dep] === 'completed')
    if (depsDone) {
      ready.push(step)
      if (ready.length >= availableSlots) break
    }
  }
  return ready
}
