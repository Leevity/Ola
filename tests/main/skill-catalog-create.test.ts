import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillCatalog } from '../../src/main/user-content/skill-catalog'

const VALID_SKILL_MD = [
  '---',
  'name: check-webmail-workflow',
  'description: Open browser and read latest webmail message.',
  '---',
  '',
  '# Steps',
  '1. Activate browser.',
  '2. Observe screen.'
].join('\n')

describe('SkillCatalog.create()', () => {
  const dirs: string[] = []

  function makeCatalog(): SkillCatalog {
    const home = mkdtempSync(join(tmpdir(), 'ola-skill-create-'))
    dirs.push(home)
    return new SkillCatalog({
      homeDirectory: home,
      bundledDirectoryCandidates: []
    })
  }

  afterEach(() => {
    while (dirs.length > 0) {
      rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('creates SKILL.md and workflow.json atomically and exposes them via list/load/listFiles', async () => {
    const catalog = makeCatalog()
    const workflowJson = JSON.stringify({ schemaVersion: 1, kind: 'desktop-workflow' }, null, 2)

    const res = await catalog.create('check-webmail-workflow', VALID_SKILL_MD, {
      extraFiles: { 'workflow.json': workflowJson }
    })
    expect(res.success).toBe(true)
    expect(res.name).toBe('check-webmail-workflow')

    const listed = await catalog.list()
    expect(listed).toHaveLength(1)
    expect(listed[0].name).toBe('check-webmail-workflow')
    expect(listed[0].hasWorkflow).toBe(true)

    const loaded = await catalog.load('check-webmail-workflow')
    expect('content' in loaded && loaded.content).toContain('# Steps')

    const readRes = await catalog.read('check-webmail-workflow')
    expect('content' in readRes && readRes.content).toContain('# Steps')
    expect('workflowJson' in readRes && readRes.workflowJson).toContain('"desktop-workflow"')

    const files = await catalog.listFiles('check-webmail-workflow')
    expect('files' in files && files.files.map((f) => f.name).sort()).toEqual([
      'SKILL.md',
      'workflow.json'
    ])
  })

  it('rejects invalid skill names, invalid frontmatter, path traversal, disallowed extensions, and duplicates without overwrite', async () => {
    const catalog = makeCatalog()

    // Invalid name
    const badName = await catalog.create('Bad_Name!', VALID_SKILL_MD)
    expect(badName.success).toBe(false)

    // Invalid frontmatter (extra field)
    const badFrontmatter = await catalog.create(
      'check-webmail-workflow',
      '---\nname: check-webmail-workflow\ndescription: ok\nextra: nope\n---\nbody'
    )
    expect(badFrontmatter.success).toBe(false)

    // Path traversal
    const traversal = await catalog.create('check-webmail-workflow', VALID_SKILL_MD, {
      extraFiles: { '../evil.json': '{}' }
    })
    expect(traversal.success).toBe(false)

    // Disallowed extension (.sh / .js)
    const badExtSh = await catalog.create('check-webmail-workflow', VALID_SKILL_MD, {
      extraFiles: { 'run.sh': 'echo hi' }
    })
    expect(badExtSh.success).toBe(false)

    const badExtJs = await catalog.create('check-webmail-workflow', VALID_SKILL_MD, {
      extraFiles: { 'run.js': 'console.log(1)' }
    })
    expect(badExtJs.success).toBe(false)

    // Duplicate without overwrite
    const first = await catalog.create('check-webmail-workflow', VALID_SKILL_MD)
    expect(first.success).toBe(true)

    const dup = await catalog.create('check-webmail-workflow', VALID_SKILL_MD)
    expect(dup.success).toBe(false)
    expect(dup.error).toMatch(/already exists/i)

    // Duplicate WITH overwrite succeeds
    const overwritten = await catalog.create('check-webmail-workflow', VALID_SKILL_MD, {
      overwrite: true
    })
    expect(overwritten.success).toBe(true)
  })
})
