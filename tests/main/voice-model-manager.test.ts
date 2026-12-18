import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getLocalVoiceModelDefinition,
  LOCAL_VOICE_MODEL_REGISTRY,
  listLocalVoiceModelCatalog,
  resolveMirrorUrls
} from '../../src/main/voice/local-model-registry'
import {
  assertSafeArchiveEntryPath,
  VoiceModelManager
} from '../../src/main/voice/voice-model-manager'
import type { LocalVoiceModelId, LocalVoiceModelStatus } from '../../src/shared/voice'

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

function createResponseFromBytes(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes, {
    status,
    headers: { 'content-length': String(bytes.byteLength) }
  })
}

describe('local-model-registry', () => {
  it('lists all 4 whitelisted local voice models', () => {
    const catalog = listLocalVoiceModelCatalog()
    const ids = catalog.map((item) => item.id)
    expect(ids).toEqual([
      'sense-voice-small-int8',
      'kokoro-multi-lang-v1-int8',
      'vits-melo-tts-zh-en',
      'silero-vad'
    ])
  })

  it('rejects unknown model IDs and prototype keys', () => {
    expect(getLocalVoiceModelDefinition('https://evil.example/model.tar.bz2')).toBeNull()
    expect(getLocalVoiceModelDefinition('../sense-voice-small-int8')).toBeNull()
    expect(getLocalVoiceModelDefinition('__proto__')).toBeNull()
    expect(getLocalVoiceModelDefinition('constructor')).toBeNull()
  })

  it('resolves mirror URLs for auto, cn-mirror, and official', () => {
    const def = LOCAL_VOICE_MODEL_REGISTRY['sense-voice-small-int8']
    expect(resolveMirrorUrls(def, 'official')).toEqual([def.mirrors.official])
    expect(resolveMirrorUrls(def, 'cn-mirror')).toEqual([
      def.mirrors['cn-mirror'],
      def.mirrors.official
    ])
    expect(resolveMirrorUrls(def, 'auto')).toEqual([def.mirrors['cn-mirror'], def.mirrors.official])
  })
})

describe('assertSafeArchiveEntryPath', () => {
  const stagingDir = '/tmp/ola-voice-staging-test'

  it('accepts safe relative paths inside stagingDir', () => {
    const target = assertSafeArchiveEntryPath(stagingDir, 'subdir/model.int8.onnx')
    expect(target).toBe(join(stagingDir, 'subdir', 'model.int8.onnx'))
  })

  it('rejects parent traversal, absolute paths, Windows drives, and null bytes', () => {
    const badPaths = [
      '../evil.txt',
      '/etc/passwd',
      'a/../../escape.onnx',
      'C:\\Windows\\System32\\evil.dll',
      'model.onnx\0.txt',
      ''
    ]
    for (const badPath of badPaths) {
      expect(() => assertSafeArchiveEntryPath(stagingDir, badPath)).toThrow(
        /ARCHIVE_PATH_TRAVERSAL/
      )
    }
  })
})

describe('VoiceModelManager', () => {
  let tempRoot: string

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ola-voice-model-mgr-'))
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('rejects downloading an unknown model ID', async () => {
    const manager = new VoiceModelManager({ modelsDir: tempRoot })
    await expect(
      manager.downloadModel('arbitrary-untrusted-model' as LocalVoiceModelId)
    ).rejects.toThrow(/UNKNOWN_LOCAL_VOICE_MODEL/)
  })

  it('deletes .part file and returns error state on SHA-256 mismatch', async () => {
    const payload = Buffer.from('corrupted-archive-payload', 'utf-8')
    const baseDef = LOCAL_VOICE_MODEL_REGISTRY['sense-voice-small-int8']
    const expectedSha = sha256Hex('expected-valid-payload')

    const manager = new VoiceModelManager({
      modelsDir: tempRoot,
      registryOverride: {
        'sense-voice-small-int8': {
          ...baseDef,
          sha256: expectedSha
        }
      },
      fetchImpl: async () => createResponseFromBytes(payload)
    })

    const status = await manager.downloadModel('sense-voice-small-int8', { mirror: 'official' })

    expect(status.state).toBe('error')
    expect(status.errorMessage).toContain('SHA-256')
    expect(existsSync(join(tempRoot, 'sense-voice-small-int8.archive.part'))).toBe(false)
    expect(manager.isModelInstalled('sense-voice-small-int8')).toBe(false)
  })

  it('downloads, verifies SHA-256, extracts, installs atomically, and deletes cleanly', async () => {
    const payload = Buffer.from('valid-tar-bz2-content', 'utf-8')
    const expectedSha = sha256Hex(payload)
    const baseDef = LOCAL_VOICE_MODEL_REGISTRY['sense-voice-small-int8']
    const observedStates: LocalVoiceModelStatus['state'][] = []

    const manager = new VoiceModelManager({
      modelsDir: tempRoot,
      progressThrottleMs: 0,
      registryOverride: {
        'sense-voice-small-int8': {
          ...baseDef,
          sha256: expectedSha
        }
      },
      fetchImpl: async () => createResponseFromBytes(payload),
      extractImpl: async ({ stagingDir }) => {
        // Simulate a tarball with a single top-level directory containing the required files.
        const nested = join(stagingDir, 'sherpa-onnx-sense-voice-root')
        mkdirSync(nested, { recursive: true })
        writeFileSync(join(nested, 'model.int8.onnx'), 'fake-onnx-weights')
        writeFileSync(join(nested, 'tokens.txt'), 'fake-tokens')
      }
    })

    expect(manager.isModelInstalled('sense-voice-small-int8')).toBe(false)

    const installed = await manager.downloadModel('sense-voice-small-int8', {
      mirror: 'official',
      onProgress: (s) => observedStates.push(s.state)
    })

    expect(installed.state).toBe('installed')
    expect(installed.installedVersion).toBe(baseDef.version)
    expect(installed.progressPercent).toBe(100)
    expect(observedStates).toContain('downloading')
    expect(observedStates).toContain('verifying')
    expect(observedStates).toContain('extracting')
    expect(observedStates).toContain('installed')

    expect(manager.isModelInstalled('sense-voice-small-int8')).toBe(true)
    expect(existsSync(join(tempRoot, 'sense-voice-small-int8.archive.part'))).toBe(false)
    expect(existsSync(join(tempRoot, 'sense-voice-small-int8.staging'))).toBe(false)

    const manifestPath = join(manager.getModelDir('sense-voice-small-int8'), 'manifest.json')
    expect(existsSync(manifestPath)).toBe(true)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'))
    expect(manifest.id).toBe('sense-voice-small-int8')
    expect(manifest.sha256).toBe(expectedSha)

    const deleted = await manager.deleteModel('sense-voice-small-int8')
    expect(deleted).toBe(true)
    expect(manager.isModelInstalled('sense-voice-small-int8')).toBe(false)
    expect(existsSync(manager.getModelDir('sense-voice-small-int8'))).toBe(false)
  })

  it('aborts an in-flight download and cleans up .part via cancelDownload()', async () => {
    let signalRef: AbortSignal | undefined
    let resolveStarted!: () => void
    const started = new Promise<void>((r) => {
      resolveStarted = r
    })

    const manager = new VoiceModelManager({
      modelsDir: tempRoot,
      fetchImpl: async (_url, init) => {
        signalRef = init?.signal ?? undefined
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2, 3, 4]))
            resolveStarted()
            signalRef?.addEventListener('abort', () => {
              controller.error(new Error('Aborted'))
            })
          }
        })
        return new Response(stream, {
          status: 200,
          headers: { 'content-length': '10000' }
        })
      }
    })

    const downloadPromise = manager.downloadModel('silero-vad', { mirror: 'official' })
    await started

    const cancelled = manager.cancelDownload('silero-vad')
    expect(cancelled).toBe(true)
    expect(signalRef?.aborted).toBe(true)

    const finalStatus = await downloadPromise
    expect(finalStatus.state).toBe('not-installed')
    expect(existsSync(join(tempRoot, 'silero-vad.archive.part'))).toBe(false)
  })

  it('rejects HTML error pages and truncated Content-Length responses', async () => {
    const htmlManager = new VoiceModelManager({
      modelsDir: tempRoot,
      fetchImpl: async () =>
        new Response('<html>502 Bad Gateway</html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
    })
    const htmlStatus = await htmlManager.downloadModel('silero-vad', { mirror: 'official' })
    expect(htmlStatus.state).toBe('error')
    expect(htmlStatus.errorMessage).toContain('DOWNLOAD_INVALID_CONTENT_TYPE')

    const truncatedManager = new VoiceModelManager({
      modelsDir: tempRoot,
      fetchImpl: async () =>
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-length': '1024', 'content-type': 'application/octet-stream' }
        })
    })
    const truncatedStatus = await truncatedManager.downloadModel('silero-vad', {
      mirror: 'official'
    })
    expect(truncatedStatus.state).toBe('error')
    expect(truncatedStatus.errorMessage).toContain('DOWNLOAD_INCOMPLETE')
  })
})
