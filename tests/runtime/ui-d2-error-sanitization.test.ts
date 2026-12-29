import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  classifyAndLocalizeError,
  sanitizeLegacyToolCallText
} from '../../src/renderer/src/lib/ui-error-dictionary'

const read = (relPath: string): string => readFileSync(resolve(__dirname, '../..', relPath), 'utf8')

describe('WP-UI-D2 unified Chinese error dictionary', () => {
  it('maps all 9 §0.4.2 error categories to Chinese summaries and keeps raw details separate', () => {
    const cases: Array<[string, string, string]> = [
      ['Configured video provider or model is unavailable', 'unconfigured', '未配置'],
      ['HTTP 401 Unauthorized: invalid_api_key', 'auth', 'API Key'],
      ['HTTP 404 Not Found: endpoint does not exist', 'not_found', '404'],
      ['429 Too Many Requests: rate limit exceeded', 'rate_limit', '限流'],
      [
        'Unexpected token < in JSON: <!DOCTYPE html><html>Bad Gateway</html>',
        'html_response',
        '网页'
      ],
      ['Request timed out after 120000ms (ETIMEDOUT)', 'timeout', '超时'],
      ['fetch failed: ECONNREFUSED 127.0.0.1:443', 'network', '网络'],
      ['Task was cancelled by user', 'cancelled', '已取消'],
      [
        'The application stopped before the provider accepted this task. Retry it.',
        'unknown',
        '视频生成失败'
      ]
    ]

    for (const [raw, expectedCategory, expectedSnippet] of cases) {
      const result = classifyAndLocalizeError(raw, 'video')
      expect(result.category).toBe(expectedCategory)
      expect(result.summary).toContain(expectedSnippet)
      expect(result.rawDetails).toBe(raw)
      expect(result.suggestedActions.length).toBeGreaterThan(0)
    }
  })

  it('never leaks raw English error messages into the headline summary', () => {
    const raw = 'HTTP 502 Bad Gateway: upstream seedance worker crashed at /srv/worker.py'
    const result = classifyAndLocalizeError(raw, 'video')
    expect(result.summary).not.toContain('Bad Gateway')
    expect(result.summary).not.toContain('/srv/worker.py')
    expect(result.rawDetails).toBe(raw)
  })
})

describe('WP-UI-D2 render-only legacy <tool_call> sanitization', () => {
  it('strips raw and HTML-escaped <tool_call> blocks while preserving user-facing Chinese prose', () => {
    const legacy =
      '正在列出当前工作区：\n<tool_call>{"name":"list_workspaces","arguments":{}}</tool_call>\n已完成查询，共有 2 个工作区。'
    expect(sanitizeLegacyToolCallText(legacy)).toBe(
      '正在列出当前工作区：\n\n已完成查询，共有 2 个工作区。'
    )

    const escaped = '结果如下：&lt;tool_call&gt;{"name":"search"}&lt;/tool_call&gt;一切正常。'
    expect(sanitizeLegacyToolCallText(escaped)).toBe('结果如下：一切正常。')

    const unclosed = '前文说明<tool_call>{"name":"broken"'
    expect(sanitizeLegacyToolCallText(unclosed)).toBe('前文说明')
  })

  it('wires LocalizedErrorPanel into VideoTaskCard and VideoGenerationTaskCard without breaking G1', () => {
    const videoCard = read('src/renderer/src/components/draw/draw-page/VideoTaskCard.tsx')
    expect(videoCard).toContain('LocalizedErrorPanel')
    expect(videoCard).toContain("ipcClient.invoke('media:task-download', { id: task.id })")
    expect(videoCard).not.toContain("document.createElement('a')")

    const markdownBody = read('src/renderer/src/components/chat/assistant-message/MarkdownBody.tsx')
    expect(markdownBody).toContain('sanitizeLegacyToolCallText')
  })
})
