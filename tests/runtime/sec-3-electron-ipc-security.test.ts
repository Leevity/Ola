import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import {
  DEVELOPMENT_RENDERER_CSP,
  PRODUCTION_RENDERER_CSP
} from '../../src/shared/security/renderer-csp'

const mockState = vi.hoisted(() => ({
  window: null as Record<string, unknown> | null,
  workspace: 'local-personal' as string | null,
  openExternal: vi.fn(async (_url: string) => undefined),
  handlers: new Map<string, (args: unknown, event: IpcMainInvokeEvent) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: () => mockState.window
  },
  shell: {
    openExternal: (url: string) => mockState.openExternal(url)
  },
  ipcMain: {
    handle: vi.fn()
  }
}))

vi.mock('../../src/main/window-ipc', () => ({
  getRegisteredWindowWorkspace: () => mockState.workspace
}))

vi.mock('../../src/main/ipc/messagepack-handler', () => ({
  registerMessagePackHandler: (
    channel: string,
    handler: (args: unknown, event: IpcMainInvokeEvent) => Promise<unknown>
  ) => {
    mockState.handlers.set(channel, handler)
  }
}))

const readRepoFile = (relPath: string): string =>
  readFileSync(resolve(__dirname, '../..', relPath), 'utf8')

const buildTestUrl = (scheme: string, hostAndPath: string): string => `${scheme}://${hostAndPath}`

describe('WP-SEC-3 BrowserWindow isolation & CSP audit', () => {
  it('enforces contextIsolation, nodeIntegration:false, and sandbox:true on all BrowserWindow creations', () => {
    const files = [
      'src/main/index.ts',
      'src/main/ipc/pet-handlers.ts',
      'src/main/desktop-engine/hud-window.ts'
    ]
    let totalWindows = 0
    for (const file of files) {
      const src = readRepoFile(file)
      const matches = [
        ...src.matchAll(/new BrowserWindow\(\{[\s\S]*?webPreferences:\s*\{([\s\S]*?)\}/g)
      ]
      expect(matches.length).toBeGreaterThan(0)
      for (const match of matches) {
        totalWindows += 1
        const webPrefs = match[1]
        expect(webPrefs).toContain('contextIsolation: true')
        expect(webPrefs).toContain('nodeIntegration: false')
        expect(webPrefs).toContain('sandbox: true')
      }
    }
    expect(totalWindows).toBe(5)
  })

  it('forbids inline scripts, eval, objects, and external form targets in production CSP while permitting ola-media:', () => {
    const directives = new Map(
      PRODUCTION_RENDERER_CSP.split(';')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const [name, ...values] = part.split(/\s+/)
          return [name, values]
        })
    )

    expect(directives.get('default-src')).toEqual(["'self'"])
    expect(directives.get('script-src')).toEqual(["'self'", "'wasm-unsafe-eval'"])
    expect(directives.get('script-src')).not.toContain("'unsafe-inline'")
    expect(directives.get('script-src')).not.toContain("'unsafe-eval'")
    expect(directives.get('object-src')).toEqual(["'none'"])
    expect(directives.get('base-uri')).toEqual(["'self'"])
    expect(directives.get('form-action')).toEqual(["'self'"])
    expect(directives.get('media-src')).toContain('ola-media:')
    expect(directives.get('img-src')).toContain('ola-media:')
    expect(directives.get('img-src')).toContain('ola-draw-asset:')
    expect(DEVELOPMENT_RENDERER_CSP).toContain("object-src 'none'")
  })
})

describe('WP-SEC-3 navigation & window-open interception', () => {
  beforeEach(() => {
    mockState.openExternal.mockClear()
  })

  it('blocks untrusted will-navigate targets and denies untrusted window-open URLs', async () => {
    const { registerTrustedRendererUrl, isAllowedExternalNavigationUrl } = await import(
      '../../src/main/renderer-security'
    )

    let willNavigateHandler: ((ev: { preventDefault: () => void }, url: string) => void) | null =
      null
    let windowOpenHandler: ((details: { url: string }) => { action: string }) | null = null

    const rendererDocUrl = buildTestUrl('file', '/app/out/renderer/index.html')
    const fakeWin = {
      isDestroyed: () => false,
      on: vi.fn(),
      webContents: {
        isDestroyed: () => false,
        getURL: () => rendererDocUrl,
        on: (eventName: string, fn: (...args: unknown[]) => void) => {
          if (eventName === 'will-navigate') {
            willNavigateHandler = fn as typeof willNavigateHandler
          }
        },
        setWindowOpenHandler: (fn: (details: { url: string }) => { action: string }) => {
          windowOpenHandler = fn
        }
      }
    } as unknown as BrowserWindow

    registerTrustedRendererUrl(fakeWin, rendererDocUrl)

    // Untrusted navigations must be prevented
    for (const attackUrl of [
      buildTestUrl('https', 'example.com/phish'),
      'javascript:alert(1)',
      buildTestUrl('file', '/etc/passwd'),
      buildTestUrl('ola-media', 'token-123/')
    ]) {
      const preventDefault = vi.fn()
      willNavigateHandler!({ preventDefault }, attackUrl)
      expect(preventDefault).toHaveBeenCalledTimes(1)
    }

    // Same renderer document reload is permitted
    const allowPrevent = vi.fn()
    willNavigateHandler!({ preventDefault: allowPrevent }, rendererDocUrl)
    expect(allowPrevent).not.toHaveBeenCalled()

    // Window open always denies creating Electron popups; only clean http/https opens externally
    expect(windowOpenHandler!({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(windowOpenHandler!({ url: buildTestUrl('file', '/etc/passwd') })).toEqual({
      action: 'deny'
    })
    expect(windowOpenHandler!({ url: buildTestUrl('https', 'user:pass@example.com/') })).toEqual({
      action: 'deny'
    })
    expect(mockState.openExternal).not.toHaveBeenCalled()

    const cleanExternal = buildTestUrl('https', 'example.com/')
    expect(windowOpenHandler!({ url: cleanExternal })).toEqual({ action: 'deny' })
    expect(mockState.openExternal).toHaveBeenCalledWith(cleanExternal)

    expect(isAllowedExternalNavigationUrl(buildTestUrl('https', 'example.com/docs'))).toBe(true)
    expect(isAllowedExternalNavigationUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
  })
})

describe('WP-SEC-3 shared IPC security middleware', () => {
  let tempRoot: string
  let allowedDir: string
  let outsideDir: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'ola-sec3-'))
    allowedDir = join(tempRoot, 'allowed')
    outsideDir = join(tempRoot, 'outside')
    await mkdir(allowedDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(allowedDir, 'safe.txt'), 'ok', 'utf8')
    await writeFile(join(outsideDir, 'secret.txt'), 'top-secret', 'utf8')
    mockState.workspace = 'local-personal'
    mockState.handlers.clear()
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('rejects untrusted IPC senders (subframe, destroyed window, mismatched webContents)', async () => {
    const { assertMainFrameIpcSender, IpcSecurityError } = await import(
      '../../src/main/ipc/ipc-security-middleware'
    )
    const mainFrame = { url: buildTestUrl('file', '/app/index.html') }
    const subFrame = { url: buildTestUrl('https', 'example.com') }
    const sender = { mainFrame }

    mockState.window = { isDestroyed: () => false, webContents: sender }
    expect(() =>
      assertMainFrameIpcSender({ sender, senderFrame: subFrame } as unknown as IpcMainInvokeEvent)
    ).toThrow(IpcSecurityError)

    mockState.window = { isDestroyed: () => true, webContents: sender }
    expect(() =>
      assertMainFrameIpcSender({ sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent)
    ).toThrow(IpcSecurityError)

    mockState.window = { isDestroyed: () => false, webContents: {} }
    expect(() =>
      assertMainFrameIpcSender({ sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent)
    ).toThrow(IpcSecurityError)

    mockState.window = { isDestroyed: () => false, webContents: sender }
    expect(
      assertMainFrameIpcSender({ sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent)
    ).toBe(mockState.window)
  })

  it('validates runtime payload schemas and rejects malformed, unknown, or null-byte inputs', async () => {
    const { validateIpcPayload, IpcSecurityError } = await import(
      '../../src/main/ipc/ipc-security-middleware'
    )
    const schema = {
      rejectUnknownKeys: true,
      fields: {
        id: { type: 'string' as const, required: true, nonEmpty: true, maxLength: 32 },
        mode: { type: 'string' as const, enum: ['read', 'write'] as const },
        limit: { type: 'number' as const, integer: true, min: 1, max: 100 }
      }
    }

    expect(validateIpcPayload({ id: 'abc', mode: 'read', limit: 10 }, schema)).toEqual({
      id: 'abc',
      mode: 'read',
      limit: 10
    })

    expect(() => validateIpcPayload(null, schema)).toThrow(IpcSecurityError)
    expect(() => validateIpcPayload({ id: '' }, schema)).toThrow(IpcSecurityError)
    expect(() => validateIpcPayload({ id: 'a'.repeat(33) }, schema)).toThrow(IpcSecurityError)
    expect(() => validateIpcPayload({ id: 'bad\0id' }, schema)).toThrow(IpcSecurityError)
    expect(() => validateIpcPayload({ id: 'ok', mode: 'exec' }, schema)).toThrow(IpcSecurityError)
    expect(() => validateIpcPayload({ id: 'ok', limit: 1.5 }, schema)).toThrow(IpcSecurityError)
    expect(() => validateIpcPayload({ id: 'ok', extra: true }, schema)).toThrow(IpcSecurityError)
  })

  it('blocks .. traversal, symlinks, symlinked parent directories, and null bytes', async () => {
    const { assertSafeContainedPath } = await import('../../src/main/ipc/ipc-security-middleware')

    // Valid file inside allowedDir
    const ok = await assertSafeContainedPath(join(allowedDir, 'safe.txt'), {
      allowedRoots: [allowedDir],
      requireExistingFile: true
    })
    expect(ok.size).toBe(2)

    // .. traversal outside allowedDir
    await expect(
      assertSafeContainedPath(join(allowedDir, '..', 'outside', 'secret.txt'), {
        allowedRoots: [allowedDir],
        requireExistingFile: true
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ALLOWED_ROOT' })

    // Direct symlink file pointing outside
    const linkFile = join(allowedDir, 'evil-link.txt')
    await symlink(join(outsideDir, 'secret.txt'), linkFile)
    await expect(
      assertSafeContainedPath(linkFile, {
        allowedRoots: [allowedDir],
        rejectSymlink: true,
        requireExistingFile: true
      })
    ).rejects.toMatchObject({ code: 'SYMLINK_NOT_ALLOWED' })

    // Symlinked subdirectory escaping allowedDir
    const linkDir = join(allowedDir, 'escape-dir')
    await symlink(outsideDir, linkDir)
    await expect(
      assertSafeContainedPath(join(linkDir, 'secret.txt'), {
        allowedRoots: [allowedDir],
        rejectSymlink: true,
        requireExistingFile: true
      })
    ).rejects.toMatchObject({ code: 'PATH_OUTSIDE_ALLOWED_ROOT' })

    // Null byte attack
    await expect(
      assertSafeContainedPath(`${join(allowedDir, 'safe.txt')}\0.png`, {
        allowedRoots: [allowedDir]
      })
    ).rejects.toMatchObject({ code: 'PATH_TRAVERSAL_DENIED' })
  })

  it('enforces pre- and post-handler workspace stability against mid-flight workspace switches', async () => {
    const { withWindowWorkspaceGuard } = await import('../../src/main/ipc/ipc-security-middleware')
    const mainFrame = { url: buildTestUrl('file', '/app/index.html') }
    const sender = { mainFrame }
    mockState.window = { isDestroyed: () => false, webContents: sender }
    const ev = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent

    // Missing workspace
    mockState.workspace = null
    await expect(withWindowWorkspaceGuard(ev, async () => 'ok')).rejects.toMatchObject({
      code: 'WORKSPACE_NOT_REGISTERED'
    })

    // Mid-flight workspace switch
    mockState.workspace = 'local-personal'
    await expect(
      withWindowWorkspaceGuard(ev, async () => {
        mockState.workspace = 'team-b'
        return 'should-fail'
      })
    ).rejects.toMatchObject({ code: 'WORKSPACE_CHANGED' })

    // Stable workspace succeeds
    mockState.workspace = 'local-personal'
    const res = await withWindowWorkspaceGuard(ev, async (wsId) => `ws:${wsId}`)
    expect(res).toBe('ws:local-personal')
  })
})
