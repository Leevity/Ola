export function assertBillingWorkspaceMatches(
  requestedWorkspaceId: unknown,
  registeredWorkspaceId: string | null
): asserts requestedWorkspaceId is string {
  if (
    typeof requestedWorkspaceId !== 'string' ||
    !requestedWorkspaceId.trim() ||
    requestedWorkspaceId !== registeredWorkspaceId
  ) {
    throw new Error('Billing workspace is not registered to the requesting window')
  }
}
