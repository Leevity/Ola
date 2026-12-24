import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { isTrustedRendererIpcEvent } from '../renderer-security'
import { getRegisteredWindowWorkspace } from '../window-ipc'
import { registerMessagePackHandler } from './messagepack-handler'

export type IpcSecurityErrorCode =
  | 'UNTRUSTED_IPC_SENDER'
  | 'INVALID_IPC_PAYLOAD'
  | 'PATH_TRAVERSAL_DENIED'
  | 'SYMLINK_NOT_ALLOWED'
  | 'PATH_OUTSIDE_ALLOWED_ROOT'
  | 'WORKSPACE_NOT_REGISTERED'
  | 'WORKSPACE_CHANGED'

export class IpcSecurityError extends Error {
  readonly code: IpcSecurityErrorCode

  constructor(code: IpcSecurityErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'IpcSecurityError'
    this.code = code
  }
}

/**
 * Verifies that an IPC invoke event comes from the main frame of a live,
 * non-destroyed BrowserWindow.
 */
export function isMainFrameIpcSender(event: IpcMainInvokeEvent): boolean {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  return (
    ownerWindow !== null &&
    !ownerWindow.isDestroyed() &&
    ownerWindow.webContents === event.sender &&
    event.senderFrame === event.sender.mainFrame
  )
}

export function assertMainFrameIpcSender(
  event: IpcMainInvokeEvent,
  errorMessage = 'UNTRUSTED_IPC_SENDER'
): BrowserWindow {
  const ownerWindow = BrowserWindow.fromWebContents(event.sender)
  if (
    !ownerWindow ||
    ownerWindow.isDestroyed() ||
    ownerWindow.webContents !== event.sender ||
    event.senderFrame !== event.sender.mainFrame
  ) {
    throw new IpcSecurityError('UNTRUSTED_IPC_SENDER', errorMessage)
  }
  return ownerWindow
}

/**
 * Full sender verification: live BrowserWindow + mainFrame + trusted renderer URL.
 */
export function isTrustedIpcSender(event: IpcMainInvokeEvent): boolean {
  return isMainFrameIpcSender(event) && isTrustedRendererIpcEvent(event)
}

export function assertTrustedIpcSender(
  event: IpcMainInvokeEvent,
  errorMessage = 'UNTRUSTED_IPC_SENDER'
): BrowserWindow {
  const ownerWindow = assertMainFrameIpcSender(event, errorMessage)
  if (!isTrustedRendererIpcEvent(event)) {
    throw new IpcSecurityError('UNTRUSTED_IPC_SENDER', errorMessage)
  }
  return ownerWindow
}

export interface IpcSchemaField {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array'
  required?: boolean
  nonEmpty?: boolean
  minLength?: number
  maxLength?: number
  min?: number
  max?: number
  integer?: boolean
  enum?: readonly (string | number | boolean)[]
  noNullBytes?: boolean
}

export interface IpcObjectSchema {
  fields: Record<string, IpcSchemaField>
  rejectUnknownKeys?: boolean
}

export function validateIpcPayload<T extends Record<string, unknown>>(
  payload: unknown,
  schema: IpcObjectSchema
): T {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new IpcSecurityError('INVALID_IPC_PAYLOAD', 'IPC payload must be a plain object')
  }
  const record = payload as Record<string, unknown>
  if (schema.rejectUnknownKeys) {
    for (const key of Object.keys(record)) {
      if (!Object.prototype.hasOwnProperty.call(schema.fields, key)) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `Unexpected IPC field: ${key}`)
      }
    }
  }

  for (const [key, rule] of Object.entries(schema.fields)) {
    const value = record[key]
    if (value === undefined || value === null) {
      if (rule.required) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `Missing required IPC field: ${key}`)
      }
      continue
    }

    if (rule.type === 'array') {
      if (!Array.isArray(value)) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} must be an array`)
      }
      if (rule.minLength !== undefined && value.length < rule.minLength) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} is too short`)
      }
      if (rule.maxLength !== undefined && value.length > rule.maxLength) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} exceeds max length`)
      }
      continue
    }

    if (rule.type === 'object') {
      if (typeof value !== 'object' || Array.isArray(value)) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} must be an object`)
      }
      continue
    }

    if (typeof value !== rule.type) {
      throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} must be a ${rule.type}`)
    }

    if (rule.type === 'string') {
      const str = value as string
      if (rule.noNullBytes !== false && str.includes('\0')) {
        throw new IpcSecurityError(
          'INVALID_IPC_PAYLOAD',
          `IPC field ${key} contains forbidden null byte`
        )
      }
      if (rule.nonEmpty && !str.trim()) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} must not be empty`)
      }
      if (rule.minLength !== undefined && str.length < rule.minLength) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} is too short`)
      }
      if (rule.maxLength !== undefined && str.length > rule.maxLength) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} exceeds max length`)
      }
    }

    if (rule.type === 'number') {
      const num = value as number
      if (!Number.isFinite(num)) {
        throw new IpcSecurityError(
          'INVALID_IPC_PAYLOAD',
          `IPC field ${key} must be a finite number`
        )
      }
      if (rule.integer && !Number.isSafeInteger(num)) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} must be an integer`)
      }
      if (rule.min !== undefined && num < rule.min) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} is below minimum`)
      }
      if (rule.max !== undefined && num > rule.max) {
        throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} exceeds maximum`)
      }
    }

    if (rule.enum && !rule.enum.includes(value as string | number | boolean)) {
      throw new IpcSecurityError('INVALID_IPC_PAYLOAD', `IPC field ${key} has unsupported value`)
    }
  }

  return record as T
}

export function hasNullByte(value: string): boolean {
  return value.includes('\0')
}

function isInsideRoot(rootPath: string, candidatePath: string): boolean {
  const rel = path.relative(rootPath, candidatePath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function resolveRealOrNormalized(targetPath: string): Promise<string> {
  try {
    return await fs.realpath(targetPath)
  } catch {
    return path.resolve(targetPath)
  }
}

async function resolveNearestExistingRealPath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath)
  const suffixSegments: string[] = []
  let current = resolved

  for (;;) {
    try {
      const realCurrent = await fs.realpath(current)
      return suffixSegments.length > 0
        ? path.join(realCurrent, ...suffixSegments.reverse())
        : realCurrent
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return resolved
      suffixSegments.push(path.basename(current))
      current = parent
    }
  }
}

export interface SafePathOptions {
  /** One or more allowed root directories that the resolved path must remain within. */
  allowedRoots: string[]
  /** Reject if the target itself is a symbolic link (default: true). */
  rejectSymlink?: boolean
  /** Require the target to exist and be a regular file (default: false). */
  requireExistingFile?: boolean
  /** Optional maximum file size in bytes when requireExistingFile is true. */
  maxBytes?: number
}

/**
 * Canonicalizes a candidate path, resolves symlinks along parent directories,
 * rejects symbolic links (by default), and guarantees containment within at least
 * one of `allowedRoots`.
 */
export async function assertSafeContainedPath(
  candidatePath: string,
  options: SafePathOptions
): Promise<{ resolvedPath: string; size?: number }> {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) {
    throw new IpcSecurityError('INVALID_IPC_PAYLOAD', 'Path must be a non-empty string')
  }
  if (hasNullByte(candidatePath)) {
    throw new IpcSecurityError('PATH_TRAVERSAL_DENIED', 'Path contains null byte')
  }
  if (!options.allowedRoots.length) {
    throw new IpcSecurityError('PATH_OUTSIDE_ALLOWED_ROOT', 'No allowed roots configured')
  }

  const normalizedCandidate = path.resolve(candidatePath)
  const resolvedRoots = await Promise.all(
    options.allowedRoots.map((root) => resolveRealOrNormalized(root))
  )

  // First check normalized path before inspecting filesystem
  const lstatResult = await fs.lstat(normalizedCandidate).catch(() => null)
  const rejectSymlink = options.rejectSymlink !== false

  if (lstatResult) {
    if (rejectSymlink && lstatResult.isSymbolicLink()) {
      throw new IpcSecurityError('SYMLINK_NOT_ALLOWED', 'Symbolic links are not allowed')
    }
    if (options.requireExistingFile && !lstatResult.isFile()) {
      throw new IpcSecurityError('PATH_OUTSIDE_ALLOWED_ROOT', 'Target path is not a regular file')
    }
    if (
      options.requireExistingFile &&
      options.maxBytes !== undefined &&
      lstatResult.size > options.maxBytes
    ) {
      throw new IpcSecurityError('INVALID_IPC_PAYLOAD', 'Target file exceeds maximum allowed size')
    }
  } else if (options.requireExistingFile) {
    throw new IpcSecurityError('PATH_OUTSIDE_ALLOWED_ROOT', 'Target file does not exist')
  }

  const realCandidate = await resolveNearestExistingRealPath(normalizedCandidate)
  const contained = resolvedRoots.some((root) => isInsideRoot(root, realCandidate))
  if (!contained) {
    throw new IpcSecurityError(
      'PATH_OUTSIDE_ALLOWED_ROOT',
      'Resolved path escapes allowed directory'
    )
  }

  return {
    resolvedPath: realCandidate,
    size: lstatResult?.size
  }
}

export interface WorkspaceGuardOptions {
  authorizeWorkspace?: (workspaceId: string) => Promise<void>
  missingWorkspaceMessage?: string
  changedWorkspaceMessage?: string
}

/**
 * Verifies the calling BrowserWindow has a valid registered workspace before
 * running `fn` and re-verifies the workspace did not switch during `fn`.
 */
export async function withWindowWorkspaceGuard<T>(
  event: IpcMainInvokeEvent,
  fn: (workspaceId: string, ownerWindow: BrowserWindow) => Promise<T> | T,
  options?: WorkspaceGuardOptions
): Promise<T> {
  const ownerWindow = assertMainFrameIpcSender(event)
  const workspaceId = getRegisteredWindowWorkspace(ownerWindow)
  if (!workspaceId) {
    throw new IpcSecurityError(
      'WORKSPACE_NOT_REGISTERED',
      options?.missingWorkspaceMessage ?? 'Window workspace is not registered'
    )
  }
  if (options?.authorizeWorkspace) {
    await options.authorizeWorkspace(workspaceId)
  }
  if (getRegisteredWindowWorkspace(ownerWindow) !== workspaceId) {
    throw new IpcSecurityError(
      'WORKSPACE_CHANGED',
      options?.changedWorkspaceMessage ?? 'Window workspace changed'
    )
  }
  const result = await fn(workspaceId, ownerWindow)
  if (ownerWindow.isDestroyed() || getRegisteredWindowWorkspace(ownerWindow) !== workspaceId) {
    throw new IpcSecurityError(
      'WORKSPACE_CHANGED',
      options?.changedWorkspaceMessage ?? 'Window workspace changed'
    )
  }
  return result
}

export interface SecureIpcHandlerOptions {
  schema?: IpcObjectSchema
  requireWorkspace?: boolean
  authorizeWorkspace?: (workspaceId: string) => Promise<void>
  requireTrustedUrl?: boolean
}

export interface SecureIpcContext {
  event: IpcMainInvokeEvent
  window: BrowserWindow
  workspaceId: string | null
}

/**
 * Registers a MessagePack IPC handler wrapped with unified sender, schema,
 * and optional workspace-stability enforcement.
 */
export function registerSecureMessagePackHandler<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown
>(
  channel: string,
  options: SecureIpcHandlerOptions,
  handler: (args: TArgs, ctx: SecureIpcContext) => Promise<TResult> | TResult
): void {
  registerMessagePackHandler<unknown, TResult>(channel, async (rawArgs, event) => {
    const window =
      options.requireTrustedUrl === false
        ? assertMainFrameIpcSender(event)
        : assertTrustedIpcSender(event)

    const validatedArgs = (
      options.schema ? validateIpcPayload<TArgs>(rawArgs, options.schema) : rawArgs
    ) as TArgs

    if (options.requireWorkspace) {
      return await withWindowWorkspaceGuard(
        event,
        (workspaceId, ownerWindow) =>
          handler(validatedArgs, { event, window: ownerWindow, workspaceId }),
        { authorizeWorkspace: options.authorizeWorkspace }
      )
    }

    return await handler(validatedArgs, {
      event,
      window,
      workspaceId: getRegisteredWindowWorkspace(window)
    })
  })
}
