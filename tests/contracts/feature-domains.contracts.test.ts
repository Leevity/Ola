import { describe, it } from 'vitest'
import { runToolContract } from './contract-runner'

const FEATURE_DOMAIN_CONTRACTS = [
  'tools/verify-ssh-store-modules.ts',
  'tools/verify-ssh-reconnect-logs.ts',
  'tools/verify-ssh-transfer-resume.ts',
  'tools/verify-draw-graph-core.ts',
  'tools/verify-draw-image-ops.ts',
  'tools/verify-draw-projects.ts',
  'tools/verify-draw-canvas-assistant.ts',
  'tools/verify-remote-workspace-theme.ts',
  'tools/verify-codegraph-dashboard.ts',
  'tools/verify-cron-skipped-runs.ts'
] as const

describe('Feature Domain Contracts', () => {
  for (const script of FEATURE_DOMAIN_CONTRACTS) {
    it(`passes ${script}`, async () => {
      await runToolContract(script)
    })
  }
})
