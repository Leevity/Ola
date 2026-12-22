import { describe, expect, it } from 'vitest'
import {
  DRAW_GRAPH_SCHEMA_VERSION,
  isValidDrawGraphProject,
  type DrawGraphAssetRef,
  type DrawGraphNode,
  type DrawGraphProject
} from '../../src/shared/draw-graph'
import { parseConfigNodeOverrides, resolveNodeInputs } from '../../src/shared/draw-graph-dataflow'
import { resolveReadyDrawGraphTriggers } from '../../src/shared/draw-graph-triggers'

const ASSET_1: DrawGraphAssetRef = {
  id: '11111111-1111-1111-1111-111111111111.png',
  mediaType: 'image/png',
  width: 1024,
  height: 1024
}

const ASSET_2: DrawGraphAssetRef = {
  id: '22222222-2222-2222-2222-222222222222.jpg',
  mediaType: 'image/jpeg',
  width: 1280,
  height: 720
}

function makeNode(
  partial: Partial<DrawGraphNode> & Pick<DrawGraphNode, 'id' | 'kind'>
): DrawGraphNode {
  return {
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    title: partial.id,
    content: '',
    ...partial
  }
}

function makeProject(nodes: DrawGraphNode[], edges: DrawGraphProject['edges']): DrawGraphProject {
  return {
    version: DRAW_GRAPH_SCHEMA_VERSION,
    id: 'test-project',
    name: 'Test Project',
    updatedAt: 1700000000000,
    nodes,
    edges
  }
}

describe('draw-graph-dataflow', () => {
  it('merges upstream text prompts ahead of target node prompt in edge order', () => {
    const project = makeProject(
      [
        makeNode({ id: 't1', kind: 'text', title: 'Style', content: 'cinematic lighting' }),
        makeNode({ id: 't2', kind: 'text', title: 'Subject', content: 'orange cat in space' }),
        makeNode({ id: 'img', kind: 'image', content: 'ultra detailed' })
      ],
      [
        { id: 'e1', source: 't1', target: 'img' },
        { id: 'e2', source: 't2', target: 'img' }
      ]
    )

    const inputs = resolveNodeInputs(project, 'img')
    expect(inputs.upstreamPrompts).toHaveLength(2)
    expect(inputs.combinedPrompt).toBe(
      'cinematic lighting\n\norange cat in space\n\nultra detailed'
    )
  })

  it('resolves upstream image assets as referenceImages and first/last frames for video nodes', () => {
    const project = makeProject(
      [
        makeNode({ id: 'img1', kind: 'image', asset: ASSET_1, status: 'completed' }),
        makeNode({ id: 'img2', kind: 'image', asset: ASSET_2, status: 'completed' }),
        makeNode({ id: 'imgEmpty', kind: 'image' }),
        makeNode({ id: 'vid', kind: 'video', content: 'camera pans slowly' })
      ],
      [
        { id: 'e1', source: 'img1', target: 'vid' },
        { id: 'e2', source: 'imgEmpty', target: 'vid' },
        { id: 'e3', source: 'img2', target: 'vid' }
      ]
    )

    const inputs = resolveNodeInputs(project, 'vid')
    expect(inputs.referenceImages.map((item) => item.asset.id)).toEqual([ASSET_1.id, ASSET_2.id])
    expect(inputs.firstFrameAsset).toEqual(ASSET_1)
    expect(inputs.lastFrameAsset).toEqual(ASSET_2)
    expect(inputs.combinedPrompt).toBe('camera pans slowly')
  })

  it('parses config overrides from JSON, key=value lines, and structured node.config with precedence', () => {
    const jsonNode = makeNode({
      id: 'c1',
      kind: 'config',
      content: '{"size":"1536x1024","quality":"high","durationSeconds":10}'
    })
    expect(parseConfigNodeOverrides(jsonNode)).toEqual({
      size: '1536x1024',
      quality: 'high',
      durationSeconds: 10
    })

    const kvNode = makeNode({
      id: 'c2',
      kind: 'config',
      content: '# comment\naspectRatio: 9:16\nresolution = 1080p\ndurationSeconds=5',
      config: { resolution: '720p' }
    })
    expect(parseConfigNodeOverrides(kvNode)).toEqual({
      aspectRatio: '9:16',
      resolution: '720p',
      durationSeconds: 5
    })
  })

  it('merges multiple upstream config nodes in edge order and ignores missing/duplicate/self edges', () => {
    const project = makeProject(
      [
        makeNode({ id: 'c1', kind: 'config', config: { size: '1024x1024', quality: 'low' } }),
        makeNode({ id: 'c2', kind: 'config', config: { quality: 'high' } }),
        makeNode({ id: 'img', kind: 'image', content: 'portrait' })
      ],
      [
        { id: 'e1', source: 'c1', target: 'img' },
        { id: 'e1-dup', source: 'c1', target: 'img' },
        { id: 'e-self', source: 'img', target: 'img' },
        { id: 'e-missing', source: 'ghost', target: 'img' },
        { id: 'e2', source: 'c2', target: 'img' }
      ]
    )

    const inputs = resolveNodeInputs(project, 'img')
    expect(inputs.upstreamNodes.map((n) => n.id)).toEqual(['c1', 'c2'])
    expect(inputs.configOverrides).toEqual({
      size: '1024x1024',
      quality: 'high'
    })
  })

  it('validates backward-compatible schema with config and generate_image trigger', () => {
    const project = makeProject(
      [
        makeNode({ id: 't1', kind: 'text', content: 'sunset over ocean' }),
        makeNode({ id: 'c1', kind: 'config', config: { size: '1536x1024', quality: 'high' } }),
        makeNode({
          id: 'img',
          kind: 'image',
          trigger: { enabled: true, action: 'generate_image' }
        })
      ],
      [
        { id: 'e1', source: 't1', target: 'img' },
        { id: 'e2', source: 'c1', target: 'img' }
      ]
    )

    expect(isValidDrawGraphProject(project)).toBe(true)
    const ready = resolveReadyDrawGraphTriggers(project)
    expect(ready).toHaveLength(1)
    expect(ready[0]?.nodeId).toBe('img')
    expect(ready[0]?.action).toBe('generate_image')
  })
})
