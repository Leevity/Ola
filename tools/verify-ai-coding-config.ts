import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { sanitizeAiCodingConfig, sanitizeAiCodingConfigs } from '../src/shared/ai-coding-config'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const config = sanitizeAiCodingConfig({
  id: 'codex-main',
  name: 'Codex Main',
  tool: 'codex',
  providerId: 'provider-1',
  modelId: 'model-1',
  permissionMode: 'approve-edits',
  enabled: true,
  createdAt: 1,
  updatedAt: 2,
  apiKey: 'must-not-be-copied'
})
assert(config, 'valid AI Coding config was rejected')
assert(!('apiKey' in config), 'AI Coding config copied a Provider API key')
assert(
  sanitizeAiCodingConfig({ ...config, permissionMode: 'unknown' }) === null,
  'unknown permission mode was accepted'
)
const deduped = sanitizeAiCodingConfigs([config, { ...config, name: 'Latest' }])
assert(deduped.length === 1 && deduped[0].name === 'Latest', 'config IDs were not deduplicated')

const terminalSource = await readFile(
  path.join(process.cwd(), 'src/renderer/src/components/terminal/ProjectTerminalDock.tsx'),
  'utf8'
)
assert(
  terminalSource.includes('IPC.AI_CODING_CONFIGS_LIST') &&
    terminalSource.includes('result as { configs?: AiCodingConfig[] } | undefined') &&
    terminalSource.includes('(data?.configs || []).filter((config) => config.enabled)'),
  'terminal does not load only enabled sanitized AI Coding configs'
)
assert(!terminalSource.includes('provider.apiKey'), 'Provider key is read by the terminal UI')

console.log('ai-coding-config verification passed')
