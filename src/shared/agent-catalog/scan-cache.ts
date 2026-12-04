import type { AgentScanEntry } from './contracts'

export function buildAgentExecutableFingerprint(input: {
  executablePath: string
  device: number
  inode: number
  size: number
  mtimeMs: number
  probeConfig?: string
}): string {
  return [
    input.executablePath,
    input.device,
    input.inode,
    input.size,
    input.mtimeMs,
    input.probeConfig ?? ''
  ].join('\0')
}

export function isAgentScanEntryReusable(
  previous: AgentScanEntry | undefined,
  executablePath: string,
  fingerprint: string
): previous is AgentScanEntry & { fingerprint: string } {
  return Boolean(
    previous?.found &&
      previous.executablePath === executablePath &&
      previous.fingerprint === fingerprint
  )
}
