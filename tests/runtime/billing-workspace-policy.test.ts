import { describe, expect, it } from 'vitest'
import { assertBillingWorkspaceMatches } from '../../src/main/ipc/billing-workspace-policy'

describe('billing workspace policy', () => {
  it('allows only the workspace registered to the invoking window', () => {
    expect(() => assertBillingWorkspaceMatches('workspace-1', 'workspace-1')).not.toThrow()
    expect(() => assertBillingWorkspaceMatches('workspace-2', 'workspace-1')).toThrow(
      'Billing workspace is not registered'
    )
    expect(() => assertBillingWorkspaceMatches(undefined, 'workspace-1')).toThrow(
      'Billing workspace is not registered'
    )
  })
})
