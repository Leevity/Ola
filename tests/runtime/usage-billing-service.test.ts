import { describe, expect, it } from 'vitest'
import {
  buildBillingStatement,
  assertBillingDateRange,
  evaluateProjectBudgetWarnings,
  renderBillingCsv,
  renderBillingHtml,
  resolveRowCostUsd
} from '../../src/main/db/usage-billing-service'

const row = {
  created_at: Date.parse('2026-11-30T12:00:00Z'),
  project_id: '=SUM(A1:A2)',
  source_kind: 'agent',
  model_id: 'example-model',
  input_tokens: 100,
  output_tokens: 20,
  cache_read_tokens: 10,
  cache_creation_tokens: 5,
  total_cost_usd: null
}

describe('usage billing service', () => {
  it('rejects impossible dates and reversed ranges', () => {
    expect(() => assertBillingDateRange({ from: '2026-02-31', to: '2026-03-01' })).toThrow(
      'valid YYYY-MM-DD'
    )
    expect(() => assertBillingDateRange({ from: '2026-12-01', to: '2026-11-30' })).toThrow(
      'must not follow'
    )
  })

  it('aggregates requests by date, project, source, and model', () => {
    const statement = buildBillingStatement(
      [row, { ...row, project_id: null, total_cost_usd: 0.25 }],
      { from: '2026-11-30', to: '2026-11-30' },
      { 'example-model': { inputPerM: 1, outputPerM: 2 } }
    )
    expect(statement.totalRequests).toBe(2)
    expect(statement.byProject.unassigned).toEqual({ costUsd: 0.25, requests: 1 })
    expect(statement.unpricedRequests).toBe(0)
    expect(statement.items[0].costUsd).toBeCloseTo(0.00015)
  })

  it('uses stored cost and reports missing prices', () => {
    expect(resolveRowCostUsd(row)).toEqual({ costUsd: 0, unpriced: true })
    expect(resolveRowCostUsd({ ...row, total_cost_usd: 0 })).toEqual({
      costUsd: 0,
      unpriced: false
    })
  })

  it('provides project budget warnings for configured budget owners', () => {
    expect(
      evaluateProjectBudgetWarnings(
        { alpha: { costUsd: 12, requests: 4 }, beta: { costUsd: 3, requests: 1 } },
        { alpha: 10, beta: 5, invalid: Number.NaN, disabled: -1 }
      )
    ).toEqual([{ projectId: 'alpha', spentUsd: 12, budgetUsd: 10, remainingUsd: 0, reached: true }])
  })

  it('escapes CSV formulas and HTML markup', () => {
    const statement = buildBillingStatement(
      [row],
      { from: '2026-11-30', to: '2026-11-30' },
      { 'example-model': { inputPerM: 1 } }
    )
    const htmlStatement = buildBillingStatement(
      [{ ...row, project_id: '<img src=x>' }],
      { from: '2026-11-30', to: '2026-11-30' },
      { 'example-model': { inputPerM: 1 } }
    )
    expect(renderBillingCsv(statement)).toContain("'=SUM(A1:A2)")
    expect(renderBillingHtml(htmlStatement)).toContain('&lt;img src=x&gt;')
  })

  it('preserves readable projectName and modelName in statements, CSV, and HTML', () => {
    const statement = buildBillingStatement(
      [{ ...row, project_id: 'proj_1', model_name: 'Example Pro' }],
      { from: '2026-11-30', to: '2026-11-30' },
      { 'example-model': { inputPerM: 1 } },
      { projectNames: { proj_1: 'Ola Desktop' } }
    )
    expect(statement.items[0].projectName).toBe('Ola Desktop')
    expect(statement.items[0].modelName).toBe('Example Pro')
    expect(renderBillingCsv(statement)).toContain('"Ola Desktop"')
    expect(renderBillingCsv(statement)).toContain('"Example Pro"')
    expect(renderBillingHtml(statement)).toContain('<td>Ola Desktop</td>')
    expect(renderBillingHtml(statement)).toContain('<td>Example Pro</td>')
  })
})
