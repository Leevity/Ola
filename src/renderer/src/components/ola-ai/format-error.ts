import type { TFunction } from 'i18next'

const ELECTRON_IPC_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i

/**
 * Strips Electron's verbose IPC wrapper prefix and localizes common local-llm engine errors.
 */
export function formatOlaAiError(raw: string, t: TFunction<'layout'>): string {
  const cleaned = raw.replace(ELECTRON_IPC_PREFIX_RE, '').trim()
  if (!cleaned) return raw

  const healthPrefix = 'llama-server failed health check before timeout'
  if (cleaned.startsWith(healthPrefix)) {
    const rest = cleaned
      .slice(healthPrefix.length)
      .replace(/^[:.\s]+/, '')
      .trim()
    const base = t('olaAi.errors.healthCheckFailed', {
      defaultValue: '本地推理引擎启动失败或健康检查超时'
    })
    return rest ? `${base}：${rest}` : base
  }

  if (cleaned.startsWith('llama-server binary not found')) {
    return t('olaAi.errors.binaryNotFound', {
      defaultValue: '未在本机检测到 llama-server 推理内核'
    })
  }

  return cleaned
}
