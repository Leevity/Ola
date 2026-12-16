import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveTerminalLink } from '../../src/main/lib/terminal-link-resolver'
import { tryCreateTestSymlink } from './symlink-fixture'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('terminal link resolver', () => {
  it('resolves a workspace file and parses line and column', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ola-terminal-link-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    await mkdir(workspace)
    await writeFile(join(workspace, 'main.ts'), 'export {}')
    expect(await resolveTerminalLink(workspace, 'main.ts:12:4')).toEqual({
      path: await realpath(join(workspace, 'main.ts')),
      line: 12,
      column: 4
    })
  })

  it('rejects traversal, external symlinks, URLs, and non-filesystem objects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ola-terminal-link-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    const outside = join(root, 'outside.txt')
    await mkdir(workspace)
    await writeFile(outside, 'private')
    const linked = await tryCreateTestSymlink(outside, join(workspace, 'external.txt'), 'file')
    await expect(resolveTerminalLink(workspace, '../outside.txt')).rejects.toThrow('outside')
    if (linked) {
      await expect(resolveTerminalLink(workspace, 'external.txt')).rejects.toThrow('outside')
    }
    await expect(resolveTerminalLink(workspace, 'https://example.com')).rejects.toThrow('Invalid')
    await expect(resolveTerminalLink(workspace, 'missing.ts')).rejects.toThrow()
  })
})
