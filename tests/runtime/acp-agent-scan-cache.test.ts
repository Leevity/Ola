import { describe, expect, it } from 'vitest'
import {
  buildAgentExecutableFingerprint,
  isAgentScanEntryReusable
} from '../../src/shared/agent-catalog/scan-cache'

describe('ACP agent scan cache', () => {
  const fingerprint = buildAgentExecutableFingerprint({
    executablePath: '/opt/homebrew/bin/gemini',
    device: 1,
    inode: 2,
    size: 3,
    mtimeMs: 4,
    probeConfig: '--version\0version-regex\0native\0--experimental-acp'
  })

  it('reuses a scan result only while the same executable fingerprint is current', () => {
    const previous = {
      found: true,
      executablePath: '/opt/homebrew/bin/gemini',
      version: '0.29.7',
      acpAvailable: true,
      fingerprint
    }

    expect(isAgentScanEntryReusable(previous, '/opt/homebrew/bin/gemini', fingerprint)).toBe(true)
    expect(isAgentScanEntryReusable(previous, '/usr/local/bin/gemini', fingerprint)).toBe(false)
    expect(
      isAgentScanEntryReusable(previous, '/opt/homebrew/bin/gemini', `${fingerprint}-changed`)
    ).toBe(false)
  })

  it('does not reuse missing or legacy cache entries without a fingerprint', () => {
    expect(isAgentScanEntryReusable(undefined, '/opt/homebrew/bin/gemini', fingerprint)).toBe(false)
    expect(
      isAgentScanEntryReusable(
        { found: true, executablePath: '/opt/homebrew/bin/gemini', mtimeMs: 4 },
        '/opt/homebrew/bin/gemini',
        fingerprint
      )
    ).toBe(false)
  })

  it('invalidates the cached executable when its ACP probe configuration changes', () => {
    const changedConfigFingerprint = buildAgentExecutableFingerprint({
      executablePath: '/opt/homebrew/bin/gemini',
      device: 1,
      inode: 2,
      size: 3,
      mtimeMs: 4,
      probeConfig: '--version\0version-regex\0native\0--acp'
    })

    expect(changedConfigFingerprint).not.toBe(fingerprint)
  })
})
