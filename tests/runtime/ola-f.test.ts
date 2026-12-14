import { afterEach, describe, expect, it } from 'vitest'
import {
  HOT_FILES_MAX_PER_ROOT,
  clearHotFilesForTest,
  extractTrailingFileToken,
  getHotFiles,
  matchHotFile,
  matchesSearchResultPath,
  recordHotFile
} from '../../src/renderer/src/lib/recommendation/hot-files'

describe('Task F local hot-file references', () => {
  afterEach(() => {
    clearHotFilesForTest()
  })

  it('maintains a per-workspace/per-root 30-entry LRU and isolates roots', () => {
    for (let i = 0; i < HOT_FILES_MAX_PER_ROOT + 5; i += 1) {
      recordHotFile({
        workspaceId: 'ws-a',
        root: '/repo/one',
        filePath: `/repo/one/src/file-${i}.ts`,
        now: 1000 + i
      })
    }

    const rootOneFiles = getHotFiles('ws-a', '/repo/one')
    expect(rootOneFiles).toHaveLength(HOT_FILES_MAX_PER_ROOT)
    expect(rootOneFiles[0]?.relativePath).toBe('src/file-34.ts')
    expect(rootOneFiles.some((f) => f.relativePath === 'src/file-0.ts')).toBe(false)

    // Cross-root and cross-workspace isolation
    expect(getHotFiles('ws-a', '/repo/two')).toEqual([])
    expect(getHotFiles('ws-b', '/repo/one')).toEqual([])
  })

  it('rejects absolute paths, parent traversal, URLs, short tokens, and menu prefixes', () => {
    expect(recordHotFile({ workspaceId: 'ws', root: '/repo', filePath: '../secret.ts' })).toBeNull()
    expect(recordHotFile({ workspaceId: 'ws', root: '/repo', filePath: '/etc/passwd' })).toBeNull()
    expect(
      recordHotFile({ workspaceId: 'ws', root: '/repo', filePath: 'https://example.com/a.ts' })
    ).toBeNull()

    expect(extractTrailingFileToken('open @src/a', 10, 10)).toBeNull()
    expect(extractTrailingFileToken('run /help.ts', 12, 12)).toBeNull()
    expect(extractTrailingFileToken('edit ab', 7, 7)).toBeNull()
    expect(extractTrailingFileToken('edit plainword', 14, 14)).toBeNull()
    expect(extractTrailingFileToken('open /abs/file.ts', 17, 17)).toBeNull()
    expect(extractTrailingFileToken('open ../up/file.ts', 18, 18)).toBeNull()
    expect(extractTrailingFileToken('open https://a.com/x.ts', 23, 23)).toBeNull()
    // Non-collapsed selection or cursor not at end must not trigger
    expect(extractTrailingFileToken('edit src/app.ts', 4, 15)).toBeNull()
    expect(extractTrailingFileToken('edit src/app.ts', 8, 8)).toBeNull()

    expect(extractTrailingFileToken('check src/ap', 12, 12)).toEqual({
      token: 'src/ap',
      start: 6,
      end: 12
    })
    expect(extractTrailingFileToken('check app.t', 11, 11)).toEqual({
      token: 'app.t',
      start: 6,
      end: 11
    })
  })

  it('matches hot files by prefix and yields to menu when ambiguous', () => {
    recordHotFile({
      workspaceId: 'ws',
      root: '/repo',
      filePath: 'src/components/Button.tsx',
      now: 100
    })
    recordHotFile({
      workspaceId: 'ws',
      root: '/repo',
      filePath: 'src/components/Banner.tsx',
      now: 200
    })
    recordHotFile({
      workspaceId: 'ws',
      root: '/repo',
      filePath: 'src/utils/date.ts',
      now: 300
    })

    const files = getHotFiles('ws', '/repo')
    expect(matchHotFile('src/components/Bu', files)?.relativePath).toBe('src/components/Button.tsx')
    expect(matchHotFile('date.t', files)?.relativePath).toBe('src/utils/date.ts')
    // Ambiguous prefix matches both Button.tsx and Banner.tsx -> yields to @ menu
    expect(matchHotFile('src/components/B', files)).toBeNull()
    // Exact match resolves ambiguity cleanly
    expect(matchHotFile('src/components/Button.tsx', files)?.relativePath).toBe(
      'src/components/Button.tsx'
    )
  })

  it('validates accepted candidates against current working folder search paths', () => {
    expect(
      matchesSearchResultPath('src/utils/date.ts', '/repo', [
        '/repo/src/utils/other.ts',
        '/repo/src/utils/date.ts'
      ])
    ).toBe('/repo/src/utils/date.ts')

    expect(
      matchesSearchResultPath('src/utils/date.ts', '/repo', ['/repo/src/utils/deleted.ts'])
    ).toBeNull()
  })
})
