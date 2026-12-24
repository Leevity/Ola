import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  extractLocalImagePathsFromText,
  extractOlaImageResultBlocks,
  getImageBaseName,
  isLocalImageFilePath
} from '../../src/renderer/src/lib/chat-media-helpers'
import { projectTsRuntimeEvents } from '../../src/renderer/src/lib/ipc/ts-runtime-projection'

const read = (relPath: string): string => readFileSync(resolve(__dirname, '../..', relPath), 'utf8')

describe('WP-UI-D1 chat media helpers & TS runtime image projection', () => {
  it('identifies local image paths across macOS, Windows, and file:// URLs', () => {
    expect(isLocalImageFilePath('/Users/alice/.ola/generated/cat.png')).toBe(true)
    expect(isLocalImageFilePath('C:\\Users\\alice\\Pictures\\dog.JPG')).toBe(true)
    expect(isLocalImageFilePath('file:///Users/alice/test.webp?v=1')).toBe(true)
    expect(isLocalImageFilePath('/Users/alice/readme.md')).toBe(false)
    expect(isLocalImageFilePath('')).toBe(false)
  })

  it('extracts standalone local image paths from assistant markdown text', () => {
    const text =
      '图片已生成并保存至 C:\\Users\\alice\\ola\\out-1.png 以及 /Users/alice/ola/out-2.webp，请查看。'
    const paths = extractLocalImagePathsFromText(text)
    expect(paths).toEqual(['C:\\Users\\alice\\ola\\out-1.png', '/Users/alice/ola/out-2.webp'])
    expect(getImageBaseName(paths[0])).toBe('out-1.png')
  })

  it('parses both object and JSON-stringified __olaImageResult payloads', () => {
    const payload = {
      __olaImageResult: true,
      images: [{ filePath: '/tmp/ola/run-1.png', mediaType: 'image/png' }]
    }
    expect(extractOlaImageResultBlocks(payload)).toEqual([
      {
        type: 'image',
        source: { type: 'base64', mediaType: 'image/png', filePath: '/tmp/ola/run-1.png' }
      }
    ])
    expect(extractOlaImageResultBlocks(JSON.stringify(payload))).toEqual([
      {
        type: 'image',
        source: { type: 'base64', mediaType: 'image/png', filePath: '/tmp/ola/run-1.png' }
      }
    ])
    expect(extractOlaImageResultBlocks('plain error text')).toEqual([])
  })

  it('projects JSON-stringified ImageGenerate tool results into image_generated events', () => {
    const events = projectTsRuntimeEvents([
      {
        seq: 1,
        runId: 'run-img-1',
        workspaceId: 'local-personal',
        traceId: 'trace-img-1',
        type: 'tool.result',
        timestamp: 1000,
        data: {
          id: 'tc-1',
          name: 'ImageGenerate',
          isError: false,
          output: JSON.stringify({
            __olaImageResult: true,
            images: [{ filePath: '/tmp/ola/generated.png', mediaType: 'image/png' }]
          })
        }
      }
    ])
    const generated = events.find((e) => e.type === 'image_generated')
    expect(generated).toEqual({
      type: 'image_generated',
      imageBlock: {
        type: 'image',
        source: {
          type: 'base64',
          mediaType: 'image/png',
          filePath: '/tmp/ola/generated.png'
        }
      }
    })
  })
})

describe('WP-UI-D1 G1-G3 renderer guardrails for image & video media', () => {
  it('eliminates <a download> in ImagePreview and routes save-as through Main IPC', () => {
    const src = read('src/renderer/src/components/chat/ImagePreview.tsx')
    expect(src).not.toContain("document.createElement('a')")
    expect(src).not.toMatch(/\.download\s*=/)
    expect(src).toContain('IPC.FS_SELECT_SAVE_FILE')
    expect(src).toContain('IPC.FS_SAVE_IMAGE')
    expect(src).toContain("event.key === 'Escape'")
    expect(src).toContain('IPC.SHELL_SHOW_ITEM_IN_FOLDER')
  })

  it('wires chat VideoGenerationTaskCard and canvas GraphNodeCard downloads to media:task-download', () => {
    const chatVideo = read('src/renderer/src/components/chat/VideoGenerationTaskCard.tsx')
    expect(chatVideo).toContain("ipcClient.invoke('media:task-download', { id: task.id })")
    expect(chatVideo).not.toMatch(/download=/)
    expect(chatVideo).not.toContain("document.createElement('a')")

    const graphNode = read('src/renderer/src/components/draw/graph/GraphNodeCard.tsx')
    expect(graphNode).toContain("ipcClient.invoke('media:task-download', { id: taskId })")
    expect(graphNode).not.toMatch(/download=/)
  })
})
