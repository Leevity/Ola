import { describe, it } from 'vitest'
import { runToolContract } from './contract-runner'

const ARCHITECTURE_AND_SECURITY_CONTRACTS = [
  'tools/verify-layer-boundaries.ts',
  'tools/verify-renderer-cycles.ts',
  'tools/verify-permission-policy.ts',
  'tools/verify-webview-security.ts',
  'tools/verify-preload-strangler.ts',
  'tools/verify-workspace-isolation.ts',
  'tools/verify-agent-run-owner-authorization.ts',
  'tools/verify-terminal-owner-isolation.ts',
  'tools/verify-credential-injection-authorization.ts',
  'tools/verify-desktop-ipc-authorization.ts',
  'tools/verify-js-extension-quarantine.ts',
  'tools/verify-browser-workspace-authorization.ts',
  'tools/verify-network-download-safety.ts',
  'tools/verify-api-oauth-ipc-authorization.ts',
  'tools/verify-credential-ssh-remote-ipc-authorization.ts',
  'tools/verify-main-browser-service.ts'
] as const

describe('Architecture & Security Contracts', () => {
  for (const script of ARCHITECTURE_AND_SECURITY_CONTRACTS) {
    it(`passes ${script}`, async () => {
      await runToolContract(script)
    })
  }
})
