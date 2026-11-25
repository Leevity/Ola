import { describe, expect, it, vi } from 'vitest'
import { createCodeGraphExploreRuntimeTool } from '../../src/main/runtime/codegraph-runtime-tool'

describe('codegraph_explore native runtime tool', () => {
  it('binds queries to the Main-approved workspace root and auto-indexes on not_indexed', async () => {
    const exploreFn = vi
      .fn()
      .mockResolvedValueOnce({ errorKind: 'not_indexed' })
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ nodes: [{ name: 'sendChatMessage' }], edges: [] })

    const tool = createCodeGraphExploreRuntimeTool('/approved/workspace', exploreFn)
    expect(tool.name).toBe('codegraph_explore')
    expect(tool.effect).toBe('read')

    const input = tool.validate({
      query: 'sendChatMessage',
      projectPath: '/untrusted/outside'
    })
    const output = await tool.execute(input, {
      run: {} as never,
      signal: new AbortController().signal
    })

    expect(exploreFn).toHaveBeenNthCalledWith(1, 'codegraph/explore', {
      query: 'sendChatMessage',
      workingFolder: '/approved/workspace'
    })
    expect(exploreFn).toHaveBeenNthCalledWith(2, 'codegraph/index', {
      workingFolder: '/approved/workspace'
    })
    expect(exploreFn).toHaveBeenNthCalledWith(3, 'codegraph/explore', {
      query: 'sendChatMessage',
      workingFolder: '/approved/workspace'
    })
    expect(JSON.parse(String(output))).toEqual({
      nodes: [{ name: 'sendChatMessage' }],
      edges: []
    })
  })

  it('rejects empty query or unknown keys', () => {
    const tool = createCodeGraphExploreRuntimeTool('/approved/workspace', vi.fn())
    expect(() => tool.validate({ query: '   ' })).toThrow('INVALID_TOOL_INPUT')
    expect(() => tool.validate({ query: 'foo', evil: true })).toThrow('INVALID_TOOL_INPUT')
  })
})
