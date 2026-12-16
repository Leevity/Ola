import { describe, it } from 'vitest'
import { runToolContract } from './contract-runner'

const CHANNELS_TOOLS_AND_EXTENSIONS_CONTRACTS = [
  'tools/verify-channel-lazy-providers.ts',
  'tools/verify-channel-message-dedup.ts',
  'tools/verify-channel-reply-routing.ts',
  'tools/verify-tool-registry-governance.ts',
  'tools/verify-tool-namer-stability.ts',
  'tools/verify-mcp-autoconnect.ts',
  'tools/verify-mcp-ipc-authorization.ts',
  'tools/verify-mcp-tool-naming.ts',
  'tools/verify-extension-capability-gates.ts',
  'tools/verify-extension-lifecycle.ts',
  'tools/verify-extension-upgrade-escalation.ts'
] as const

describe('Channels, Tools & Extensions Contracts', () => {
  for (const script of CHANNELS_TOOLS_AND_EXTENSIONS_CONTRACTS) {
    it(`passes ${script}`, async () => {
      await runToolContract(script)
    })
  }
})
