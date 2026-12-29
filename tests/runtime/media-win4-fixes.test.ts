import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string): string => readFileSync(resolve(__dirname, '../..', p), 'utf8')

describe('win round-4 video playback fixes', () => {
  it('registers ola-media as a privileged streaming scheme before app ready', () => {
    const src = read('src/main/index.ts')
    const call = src.indexOf('protocol.registerSchemesAsPrivileged(')
    expect(call).toBeGreaterThan(-1)
    const ready = src.indexOf('app.whenReady()')
    expect(call).toBeLessThan(ready)
    const block = src.slice(call, src.indexOf('])', call))
    expect(block).toContain("scheme: 'ola-media'")
    for (const flag of [
      'standard: true',
      'secure: true',
      'stream: true',
      'supportFetchAPI: true'
    ]) {
      expect(block).toContain(flag)
    }
    expect(src).toMatch(/import \{[^}]*\bprotocol\b[^}]*\} from 'electron'/)
  })

  it('keeps the preview URL and range-capable protocol handler', () => {
    const src = read('src/main/ipc/media-runtime-handlers.ts')
    expect(src).toContain('value.previewUrl = `ola-media://${token}`')
    expect(src).toContain("protocol.handle('ola-media'")
    expect(src).toContain('parseByteRange(')
  })

  it('shows video task progress as a 0-100 percentage without multiplying again', () => {
    const src = read('src/renderer/src/components/draw/draw-page/VideoTaskCard.tsx')
    expect(src).not.toMatch(/task\.progress \?\? 0\) \* 100/)
    expect(src).toContain('resolveLongTaskStage(task.state, task.progress)')
    const adapter = read('src/main/media/seedance-video-adapter.ts')
    expect(adapter).toMatch(
      /progress: state === 'completed' \? 100 : state === 'running' \? 50 : 0/
    )
  })
})
