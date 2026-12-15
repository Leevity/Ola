import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  configureInputDraftDirectoryForTests,
  deleteDraft,
  readDraft,
  writeDraft
} from '../src/main/ipc/input-draft-handlers.ts'
import {
  INPUT_DRAFT_MAX_COUNT,
  INPUT_DRAFT_MAX_IMAGE_BYTES,
  INPUT_DRAFT_TTL_MS,
  getCustomInputDraftKey,
  getHomeInputDraftKey,
  getProjectInputDraftKey,
  getSessionInputDraftKey,
  getSubagentInputDraftKey,
  hasInputDraftContent,
  type InputDraftContent
} from '../src/shared/input-draft-types.ts'
import { isCanonicalContentBlock, normalizeMessageContent } from '../src/shared/content-blocks.ts'

const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'ola-input-drafts-'))
configureInputDraftDirectoryForTests(tempDirectory)

const emptyDraft = {
  text: '',
  images: [],
  skill: null,
  selectedFiles: []
}

try {
  assert.equal(getHomeInputDraftKey(), 'v1:home:default')
  assert.match(getProjectInputDraftKey('project/a'), /^v1:project:/)
  assert.match(getSubagentInputDraftKey('session', 'agent'), /^v1:subagent:/)
  assert.match(getCustomInputDraftKey('plugin', 'composer'), /^v1:custom:/)

  const richKey = getSessionInputDraftKey('rich-session')
  const richDraft = {
    text: '恢复这段文字',
    images: [{ id: 'image-1', dataUrl: 'data:image/png;base64,aGVsbG8=', mediaType: 'image/png' }],
    skill: 'product-design',
    selectedFiles: [
      {
        id: 'file-1',
        name: 'README.md',
        originalPath: '/workspace/README.md',
        sendPath: '/workspace/README.md',
        previewPath: '/workspace/README.md',
        isWorkspaceFile: true
      }
    ]
  }
  assert.equal((await writeDraft({ key: richKey, draft: richDraft })).success, true)
  const restored = await readDraft({ key: richKey })
  assert.equal(restored.success, true)
  assert.deepEqual(
    restored.draft && {
      text: restored.draft.text,
      images: restored.draft.images,
      skill: restored.draft.skill,
      selectedFiles: restored.draft.selectedFiles
    },
    richDraft
  )

  const modeKey = getSessionInputDraftKey('conversation-mode')
  for (const mode of ['chat', 'execute', 'code', 'plan'] as const) {
    const conversationMode = { scope: 'project/example', mode }
    assert.equal(
      (await writeDraft({ key: modeKey, draft: { ...richDraft, conversationMode } })).success,
      true
    )
    const result = await readDraft({ key: modeKey })
    assert.equal(result.success, true)
    assert.deepEqual(result.draft?.conversationMode, conversationMode)
    assert.equal(result.draft?.text, richDraft.text)
  }
  const maxScope = 'x'.repeat(4096)
  assert.equal(
    (
      await writeDraft({
        key: modeKey,
        draft: { ...richDraft, conversationMode: { scope: maxScope, mode: 'chat' } }
      })
    ).success,
    true
  )
  assert.equal((await readDraft({ key: modeKey })).draft?.conversationMode?.scope, maxScope)

  const invalidModes: unknown[] = [
    null,
    'chat',
    [],
    {},
    { scope: '', mode: 'chat' },
    { scope: '  ', mode: 'chat' },
    { scope: 'x'.repeat(4097), mode: 'chat' },
    { scope: 123, mode: 'chat' },
    { scope: 'project/example', mode: 'invalid' },
    { scope: 'project/example', mode: 1 }
  ]
  for (const conversationMode of invalidModes) {
    const draft = { ...richDraft, conversationMode } as InputDraftContent
    assert.equal((await writeDraft({ key: modeKey, draft })).success, true)
    const result = await readDraft({ key: modeKey })
    assert.equal(result.success, true)
    assert.equal(Object.hasOwn(result.draft!, 'conversationMode'), false)
    assert.deepEqual(
      result.draft && {
        text: result.draft.text,
        images: result.draft.images,
        skill: result.draft.skill,
        selectedFiles: result.draft.selectedFiles
      },
      richDraft
    )
  }

  // Old on-disk drafts remain readable, and invalid persisted modes are dropped on read.
  assert.equal((await writeDraft({ key: modeKey, draft: richDraft })).success, true)
  const modeIndex = JSON.parse(
    await readFile(path.join(tempDirectory, 'index-v1.json'), 'utf8')
  ) as {
    drafts: Record<string, { fileName: string }>
  }
  const modePath = path.join(tempDirectory, modeIndex.drafts[modeKey].fileName)
  const oldDraft = JSON.parse(await readFile(modePath, 'utf8')) as Record<string, unknown>
  const oldResult = await readDraft({ key: modeKey })
  assert.equal(oldResult.success, true)
  assert.equal(Object.hasOwn(oldResult.draft!, 'conversationMode'), false)
  assert.equal(oldResult.draft?.text, richDraft.text)
  for (const conversationMode of invalidModes) {
    await writeFile(modePath, JSON.stringify({ ...oldDraft, conversationMode }), 'utf8')
    const result = await readDraft({ key: modeKey })
    assert.equal(result.success, true)
    assert.equal(Object.hasOwn(result.draft!, 'conversationMode'), false)
    assert.equal(result.draft?.text, richDraft.text)
  }
  assert.equal(
    hasInputDraftContent({
      ...emptyDraft,
      conversationMode: { scope: 'project/example', mode: 'chat' }
    } as InputDraftContent),
    false
  )
  assert.equal(
    (
      await writeDraft({
        key: modeKey,
        draft: { ...emptyDraft, conversationMode: { scope: 'project/example', mode: 'chat' } }
      })
    ).success,
    true
  )
  assert.equal((await readDraft({ key: modeKey })).draft, null)

  const sessionKeys = Array.from({ length: 8 }, (_, index) =>
    getSessionInputDraftKey(`parallel-${index}`)
  )
  await Promise.all(
    sessionKeys.map((key, index) =>
      writeDraft({ key, draft: { ...emptyDraft, text: `session ${index}` } })
    )
  )
  const parallelDrafts = await Promise.all(sessionKeys.map((key) => readDraft({ key })))
  assert.deepEqual(
    parallelDrafts.map((result) => result.draft?.text),
    sessionKeys.map((_, index) => `session ${index}`)
  )

  const oversized = await writeDraft({
    key: richKey,
    draft: {
      ...emptyDraft,
      images: [
        {
          id: 'too-large',
          dataUrl: `data:image/png;base64,${'A'.repeat(
            Math.ceil((INPUT_DRAFT_MAX_IMAGE_BYTES * 4) / 3) + 8
          )}`,
          mediaType: 'image/png'
        }
      ]
    }
  })
  assert.equal(oversized.success, false)
  assert.equal((await readDraft({ key: richKey })).draft?.text, richDraft.text)

  for (let index = 0; index < INPUT_DRAFT_MAX_COUNT + 5; index += 1) {
    const result = await writeDraft({
      key: getCustomInputDraftKey('capacity', String(index)),
      draft: { ...emptyDraft, text: String(index) }
    })
    assert.equal(result.success, true)
  }
  const indexPath = path.join(tempDirectory, 'index-v1.json')
  const index = JSON.parse(await readFile(indexPath, 'utf8')) as {
    drafts: Record<string, { updatedAt: number }>
  }
  assert.equal(Object.keys(index.drafts).length, INPUT_DRAFT_MAX_COUNT)
  assert.equal(
    (await readdir(tempDirectory)).some((name) => name.endsWith('.tmp')),
    false
  )

  const expiredKey = getCustomInputDraftKey('ttl', 'expired')
  assert.equal(
    (await writeDraft({ key: expiredKey, draft: { ...emptyDraft, text: 'expired' } })).success,
    true
  )
  const expiringIndex = JSON.parse(await readFile(indexPath, 'utf8')) as {
    drafts: Record<string, { fileName: string; updatedAt: number; bytes: number }>
  }
  expiringIndex.drafts[expiredKey].updatedAt = Date.now() - INPUT_DRAFT_TTL_MS - 1
  await writeFile(indexPath, JSON.stringify(expiringIndex), 'utf8')
  assert.equal((await readDraft({ key: expiredKey })).draft, null)

  assert.equal((await deleteDraft({ key: richKey })).success, true)
  assert.equal((await readDraft({ key: richKey })).draft, null)

  assert.deepEqual(normalizeMessageContent('legacy'), [{ type: 'text', text: 'legacy' }])
  assert.equal(
    isCanonicalContentBlock({ type: 'extension', kind: 'future', data: { value: 1 } }),
    true
  )
  assert.equal(isCanonicalContentBlock({ type: 'unknown' }), false)

  const emptyEditorKey = getCustomInputDraftKey('editor', 'empty')
  assert.equal(
    (await writeDraft({ key: emptyEditorKey, draft: { ...emptyDraft, text: '\n' } })).success,
    true
  )
  assert.equal((await readDraft({ key: emptyEditorKey })).draft, null)

  console.log('input-drafts verification passed')
} finally {
  await rm(tempDirectory, { recursive: true, force: true })
}
