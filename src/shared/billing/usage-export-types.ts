export interface BillingLineItem {
  day: string
  projectId: string
  projectName: string
  agentSource: string
  modelId: string
  modelName: string
  requests: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
  unpricedRequests: number
}

export interface BillingStatement {
  from: string
  to: string
  generatedAt: number
  currency: 'USD'
  totalCostUsd: number
  totalRequests: number
  unpricedRequests: number
  items: BillingLineItem[]
  byProject: Record<string, { costUsd: number; requests: number }>
  byModel: Record<string, { costUsd: number; requests: number; tokens: number }>
}
