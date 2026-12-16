import { describe, it } from 'vitest'
import { runToolContract } from './contract-runner'

const CHAT_AND_WORKBENCH_CONTRACTS = [
  'tools/verify-chat-experience.ts',
  'tools/verify-product-experience.ts',
  'tools/verify-execution-outline.ts',
  'tools/verify-message-list-viewport.ts',
  'tools/verify-message-locator.ts',
  'tools/verify-task-board.ts',
  'tools/verify-task-profile.ts',
  'tools/verify-workbench-registry.ts',
  'tools/verify-settings-routes.ts',
  'tools/verify-motion-levels.ts',
  'tools/verify-user-facing-errors.ts'
] as const

describe('Chat & Workbench Contracts', () => {
  for (const script of CHAT_AND_WORKBENCH_CONTRACTS) {
    it(`passes ${script}`, async () => {
      await runToolContract(script)
    })
  }
})
