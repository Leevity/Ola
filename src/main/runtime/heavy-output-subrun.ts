import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { HEAVY_TOOL_OUTPUT_TOKEN_THRESHOLD } from '../../shared/agent/context-budget'
import { estimateTokenCount } from '../../shared/memory/memory-scope'

export interface HeavyOutputResult {
  offloaded: boolean
  originalTokens: number
  summaryText: string
  artifactId?: string
  artifactPath?: string
}

export interface HeavyOutputSubrunOptions {
  toolName: string
  rawOutput: string
  thresholdTokens?: number
  storageDir?: string
  /** Optional custom summarizer (e.g. lightweight sub-run); falls back to head+tail structured digest. */
  summarize?: (raw: string, toolName: string) => Promise<string> | string
}

function buildDefaultDigest(raw: string, toolName: string, originalTokens: number): string {
  const lines = raw.split(/\r?\n/)
  const head = lines.slice(0, 20).join('\n')
  const tail = lines.length > 35 ? lines.slice(-15).join('\n') : ''
  return [
    `[Heavy Tool Output Offloaded: ${toolName} (~${originalTokens} tokens, ${lines.length} lines)]`,
    '--- Head ---',
    head,
    ...(tail ? ['--- Tail ---', tail] : [])
  ].join('\n')
}

/**
 * WP-4.2: Offloads tool outputs exceeding 8,000 tokens out of the main conversation context,
 * saving the full raw output to local disk and returning a compact structured summary.
 */
export async function processHeavyToolOutput(
  options: HeavyOutputSubrunOptions
): Promise<HeavyOutputResult> {
  const threshold = options.thresholdTokens ?? HEAVY_TOOL_OUTPUT_TOKEN_THRESHOLD
  const originalTokens = estimateTokenCount(options.rawOutput)

  if (originalTokens <= threshold) {
    return {
      offloaded: false,
      originalTokens,
      summaryText: options.rawOutput
    }
  }

  const storageDir =
    options.storageDir ?? path.join(os.tmpdir(), 'ola-heavy-tool-outputs')
  fs.mkdirSync(storageDir, { recursive: true })
  const artifactId = `heavy-${randomUUID().slice(0, 12)}`
  const artifactPath = path.join(storageDir, `${artifactId}.txt`)
  fs.writeFileSync(artifactPath, options.rawOutput, 'utf8')

  const digest = options.summarize
    ? await options.summarize(options.rawOutput, options.toolName)
    : buildDefaultDigest(options.rawOutput, options.toolName, originalTokens)

  return {
    offloaded: true,
    originalTokens,
    summaryText: `${digest}\n[Full output reference: ${artifactId}]`,
    artifactId,
    artifactPath
  }
}
