import {
  RuntimeError,
  type PendingRuntimeInteraction,
  type RunSpec
} from '../../shared/runtime/contracts'

import type {
  ModelToolCall as ToolCall,
  ModelToolResult as ToolResult
} from '../../shared/runtime/model'
import type { RunSnapshot } from '../../shared/runtime/contracts'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
export type {
  ModelToolCall as ToolCall,
  ModelToolResult as ToolResult
} from '../../shared/runtime/model'

export interface ToolContext {
  run: RunSpec
  /** Host-provided stable identity for this tool call, used by side-effect ledgers. */
  toolCallId?: string
  signal: AbortSignal
  /** Supplied only by the scheduler-backed agent path, never by a tool itself. */
  requestInteraction?: (
    interaction: Omit<PendingRuntimeInteraction, 'runId' | 'workspaceId' | 'createdAt'>
  ) => Promise<unknown>
  /** Optional lightweight progress emitter for long-running delegated tools (e.g. external ACP). */
  emitProgress?: (payload: Record<string, unknown>) => void
  runNested?: (input: unknown) => Promise<RunSnapshot>
  submitNested?: (
    input: unknown,
    onTerminal?: (snapshot: RunSnapshot) => Promise<void>
  ) => Promise<import('../../shared/runtime/contracts').RunRecord>
}
export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  effect: 'read' | 'write'
  /** Serialize stateful reads, such as inspecting one shared Browser tab. */
  serializeReads?: boolean
  validate: (input: unknown) => unknown
  /** Runs after validate() and before authorize(); may replace the model input. */
  prepare?: (input: unknown, context: ToolContext) => Promise<unknown>
  /** Runs after a successful execute(); may replace the model-visible output. */
  after?: (input: unknown, output: unknown, context: ToolContext) => Promise<unknown>
  /** Canonical resource ids come from the host, never directly from model arguments. */
  resources: (input: unknown, context: ToolContext) => Promise<string[]>
  execute: (input: unknown, context: ToolContext) => Promise<unknown>
  /** Optional host-owned result extraction for non-local resources such as SSH. */
  artifacts?: (
    output: unknown,
    context: ToolContext
  ) => Promise<
    Array<
      | {
          kind: 'file'
          transport: 'ssh'
          connectionId: string
          path: string
          operation: 'create' | 'modify'
        }
      | {
          kind: 'file'
          transport: 'local'
          path: string
          operation: 'create' | 'modify'
          mediaType?: string
        }
      | { kind: 'link'; transport: 'remote'; url: string; title: string }
    >
  >
}

const RUNTIME_TOOL_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function parseRuntimeToolImageOutput(value: unknown): {
  text: string
  images: Array<{ mimeType: string; data?: string; url?: string; assetId?: string }>
} | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const image = record.__runtimeToolImage
  if (image && typeof image === 'object' && !Array.isArray(image)) {
    const asset = image as Record<string, unknown>
    if (
      typeof record.text !== 'string' ||
      typeof asset.mimeType !== 'string' ||
      !RUNTIME_TOOL_IMAGE_MIMES.has(asset.mimeType) ||
      typeof asset.assetId !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(asset.assetId)
    )
      throw new RuntimeError('INVALID_RUNTIME_TOOL_IMAGE')
    return {
      text: record.text.slice(0, 16_384),
      images: [{ mimeType: asset.mimeType, assetId: asset.assetId }]
    }
  }
  if (typeof record.output === 'string' && Array.isArray(record.images)) {
    const images: Array<{ mimeType: string; data?: string; url?: string; assetId?: string }> = []
    for (const item of record.images) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const img = item as Record<string, unknown>
      if (typeof img.mimeType !== 'string' || !RUNTIME_TOOL_IMAGE_MIMES.has(img.mimeType)) continue
      const data = typeof img.data === 'string' && img.data.length > 0 ? img.data : undefined
      const url = typeof img.url === 'string' && img.url.length > 0 ? img.url : undefined
      const assetId =
        typeof img.assetId === 'string' && /^[a-f0-9-]{36}$/i.test(img.assetId)
          ? img.assetId
          : undefined
      if (!data && !url && !assetId) continue
      images.push({
        mimeType: img.mimeType,
        ...(data ? { data } : {}),
        ...(url ? { url } : {}),
        ...(assetId ? { assetId } : {})
      })
    }
    if (images.length > 0) {
      return { text: record.output, images }
    }
  }
  return null
}

async function confirmedFileArtifacts(
  name: string,
  output: unknown,
  resources: string[]
): Promise<Array<{ path: string; operation: 'create' | 'modify'; mediaType?: string }>> {
  if (name === 'ImageGenerate') {
    if (typeof output !== 'string' || output.length > 32_768 || !resources[0]) return []
    let parsed: unknown
    try {
      parsed = JSON.parse(output)
    } catch {
      return []
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    const imageResult = parsed as Record<string, unknown>
    if (
      imageResult.__olaImageResult !== true ||
      !Array.isArray(imageResult.images) ||
      imageResult.images.length > 4
    )
      return []
    const canonicalRoot = await realpath(resources[0]).catch(() => resources[0])
    const images: Array<{ path: string; operation: 'create'; mediaType: string }> = []
    for (const entry of imageResult.images) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const image = entry as Record<string, unknown>
      if (
        typeof image.filePath !== 'string' ||
        !isAbsolute(image.filePath) ||
        image.mediaType !== 'image/png'
      )
        continue
      const canonicalPath = await realpath(image.filePath).catch(() => null)
      if (!canonicalPath) continue
      const pathWithinRoot = relative(canonicalRoot, canonicalPath)
      if (
        pathWithinRoot === '..' ||
        pathWithinRoot.startsWith(`..${sep}`) ||
        isAbsolute(pathWithinRoot)
      )
        continue
      const stat = await lstat(image.filePath).catch(() => null)
      if (stat?.isFile())
        images.push({ path: image.filePath, operation: 'create', mediaType: 'image/png' })
    }
    return images
  }
  if (!output || typeof output !== 'object' || Array.isArray(output)) return []
  const result = output as Record<string, unknown>
  if (['Write', 'Edit', 'NotebookEdit', 'create_text_file', 'write_text_file'].includes(name)) {
    if (
      typeof result.path !== 'string' ||
      !result.path.trim() ||
      !resources[0] ||
      !isAbsolute(resources[0])
    )
      return []
    return [
      {
        path: resources[0],
        operation:
          name === 'Edit' || name === 'write_text_file' || result.replaced === true
            ? 'modify'
            : 'create'
      }
    ]
  }
  if (
    name !== 'run_shell_command' ||
    result.exitCode !== 0 ||
    result.timedOut !== false ||
    !Array.isArray(result.artifacts) ||
    result.artifacts.length > 16 ||
    !resources[0]
  )
    return []
  const files: Array<{ path: string; operation: 'create' | 'modify' }> = []
  for (const entry of result.artifacts) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const artifact = entry as Record<string, unknown>
    if (
      typeof artifact.path !== 'string' ||
      !isAbsolute(artifact.path) ||
      (artifact.operation !== 'create' && artifact.operation !== 'modify')
    )
      continue
    const pathWithinRoot = relative(resources[0], artifact.path)
    if (
      pathWithinRoot === '..' ||
      pathWithinRoot.startsWith(`..${sep}`) ||
      isAbsolute(pathWithinRoot)
    )
      continue
    const stat = await lstat(artifact.path).catch(() => null)
    if (stat?.isFile())
      files.push({ path: artifact.path, operation: artifact.operation as 'create' | 'modify' })
  }
  return files
}

function isFailedExtensionHttpResult(output: unknown): boolean {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return false
  const result = output as Record<string, unknown>
  const data = result.data
  return (
    result.__olaExtensionResult === true &&
    !!data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    (data as Record<string, unknown>).ok === false
  )
}

/**
 * A failed call reaches the model as the fixed `TOOL_FAILED` token, which leaves no cause behind
 * for anyone reading the journal afterwards. RuntimeError codes are machine tokens and safe to
 * record; any other error contributes only its name, because messages routinely carry paths,
 * URLs and credentials.
 */
function failureCause(error: unknown): string {
  const token =
    error instanceof RuntimeError
      ? error.code
      : error instanceof Error
        ? error.name
        : String(error ?? '')
  return /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(token) ? token : 'ERROR'
}

function confirmedLinkArtifacts(output: unknown): Array<{ url: string; title: string }> {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return []
  const result = output as Record<string, unknown>
  if (result.__olaExtensionResult !== true || !Array.isArray(result.artifacts)) return []
  if (isFailedExtensionHttpResult(output)) return []
  const artifacts: Array<{ url: string; title: string }> = []
  for (const entry of result.artifacts.slice(0, 4)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const artifact = entry as Record<string, unknown>
    if (
      artifact.kind !== 'link' ||
      typeof artifact.url !== 'string' ||
      artifact.url.length > 4096 ||
      typeof artifact.title !== 'string' ||
      !artifact.title.trim() ||
      artifact.title.length > 256
    )
      continue
    try {
      const url = new URL(artifact.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue
      artifacts.push({ url: url.toString(), title: artifact.title.trim() })
    } catch {
      continue
    }
  }
  return artifacts
}

export class ResourceLocks {
  private tails = new Map<string, Promise<void>>()
  async with<T>(keys: string[], signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    const releases: Array<() => void> = []
    try {
      for (const key of [...new Set(keys)].sort()) {
        signal.throwIfAborted()
        const previous = this.tails.get(key) ?? Promise.resolve()
        let release!: () => void
        const current = new Promise<void>((resolve) => {
          release = resolve
        })
        const tail = previous.then(() => current)
        this.tails.set(key, tail)
        const relinquish = (): void => {
          release()
          void tail.then(() => {
            if (this.tails.get(key) === tail) this.tails.delete(key)
          })
        }
        releases.push(relinquish)
        // A cancelled waiter returns promptly, but its tail still waits for the
        // predecessor. Later operations cannot overtake the current owner.
        await new Promise<void>((resolve, reject) => {
          const aborted = (): void => reject(signal.reason ?? new RuntimeError('RUN_CANCELLED'))
          signal.addEventListener('abort', aborted, { once: true })
          void previous.then(() => {
            signal.removeEventListener('abort', aborted)
            resolve()
          })
          if (signal.aborted) aborted()
        })
        signal.throwIfAborted()
      }
      return await operation()
    } finally {
      for (const release of releases.reverse()) release()
    }
  }
}

/**
 * What the agent loop needs from tool execution. The isolated runtime satisfies
 * it with a proxy so validation, hooks, approval and resource locks stay in Main.
 */
export interface AgentToolExecutor {
  catalog(): Array<Pick<ToolDefinition, 'name' | 'description' | 'inputSchema'>>
  executeAll(
    calls: ToolCall[],
    context: ToolContext,
    record: (type: string, data: unknown) => Promise<void>
  ): Promise<ToolResult[]>
}

const MODEL_SAFE_RUNTIME_ERROR_HINTS: Readonly<Record<string, string>> = {
  EDIT_STRING_NOT_FOUND:
    'EDIT_STRING_NOT_FOUND: old_string did not match the file content. Call Read on the target lines first to verify exact whitespace and surrounding context.',
  EDIT_STRING_AMBIGUOUS:
    'EDIT_STRING_AMBIGUOUS: old_string matched multiple locations in the file. Include more surrounding lines in old_string or set replace_all: true.',
  TOOL_PATH_FORBIDDEN:
    'TOOL_PATH_FORBIDDEN: target path is outside the approved workspace root. Use a path inside the working folder.',
  TOOL_OUTPUT_TOO_LARGE:
    'TOOL_OUTPUT_TOO_LARGE: file exceeds single-read size limit. Call Read with offset and limit to inspect a smaller line range, or use Grep.',
  TOOL_READ_FAILED:
    'TOOL_READ_FAILED: target file could not be read as UTF-8 text. Check the file path and type.',
  INVALID_NOTEBOOK: 'INVALID_NOTEBOOK: target file is not a valid Jupyter .ipynb JSON document.',
  NOTEBOOK_CELL_NOT_FOUND:
    'NOTEBOOK_CELL_NOT_FOUND: specified cell_id or cell_index is out of bounds. Read the notebook first to inspect cells.',
  INVALID_REGEX:
    'INVALID_REGEX: invalid regular expression pattern. Escape special regex characters or pass literal: true.',
  IMAGE_PROVIDER_FAILED:
    '生图失败：图像服务商拒绝了本次请求或返回错误。请检查图像模型是否可用、API Key 是否有效，以及服务商是否支持当前参数，然后重试。',
  IMAGE_RESPONSE_INVALID:
    '生图失败：图像服务商返回的数据中没有可用的图片（既没有 base64 图片，也没有可下载的图片链接）。',
  IMAGE_RESPONSE_TOO_LARGE: '生图失败：图像服务商返回的数据超过大小限制。'
}

const MODEL_SAFE_FS_ERRNO_HINTS: Readonly<Record<string, string>> = {
  ENOENT:
    'FILE_NOT_FOUND: target path does not exist in the workspace. Use Glob or LS to verify the path.',
  EISDIR:
    'NOT_A_FILE: target path is a directory, not a regular file. Use LS to list directory entries.',
  ENOTDIR:
    'NOT_A_DIRECTORY: target path is a file, not a directory. Use Read to inspect file content.',
  EEXIST:
    'FILE_ALREADY_EXISTS: target file already exists. Use Write or Edit to modify existing files.'
}

function sanitizeModelInputHint(hint: string | undefined): string | null {
  if (!hint) return null
  const trimmed = hint.trim()
  if (!trimmed || trimmed.length > 240) return null
  if (!/^[A-Za-z0-9_.,:;[\]()'"` >=<-]+$/.test(trimmed)) return null
  return trimmed
}

function modelVisibleToolFailure(error: unknown): string {
  if (error instanceof RuntimeError) {
    const known = MODEL_SAFE_RUNTIME_ERROR_HINTS[error.code]
    if (known) return known
    if (error.code === 'INVALID_TOOL_INPUT') {
      const safeHint = sanitizeModelInputHint(error.modelHint)
      return safeHint ? `INVALID_TOOL_INPUT: ${safeHint}` : 'INVALID_TOOL_INPUT'
    }
  }
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    const fsHint = MODEL_SAFE_FS_ERRNO_HINTS[error.code]
    if (fsHint) return fsHint
  }
  return 'TOOL_FAILED'
}

export class ToolExecutor implements AgentToolExecutor {
  private definitions: Map<string, ToolDefinition>
  constructor(
    definitions: ToolDefinition[],
    private readonly authorize: (
      tool: ToolDefinition,
      input: unknown,
      context: ToolContext,
      call: ToolCall
    ) => Promise<boolean | 'user_canceled'>,
    private readonly locks = new ResourceLocks()
  ) {
    this.definitions = new Map(definitions.map((tool) => [tool.name, tool]))
    if (this.definitions.size !== definitions.length) throw new RuntimeError('DUPLICATE_TOOL')
  }
  catalog(): Array<Pick<ToolDefinition, 'name' | 'description' | 'inputSchema'>> {
    return [...this.definitions.values()].map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema
    }))
  }
  async executeAll(
    calls: ToolCall[],
    context: ToolContext,
    record: (type: string, data: unknown) => Promise<void>
  ): Promise<ToolResult[]> {
    const ids = new Set(calls.map((call) => call.id))
    if (ids.size !== calls.length || calls.length > 128)
      throw new RuntimeError('INVALID_TOOL_BATCH')
    const results: ToolResult[] = []
    for (let index = 0; index < calls.length; ) {
      const group = [calls[index++]]
      if (this.definitions.get(group[0].name)?.effect === 'read') {
        while (
          group.length < 4 &&
          index < calls.length &&
          this.definitions.get(calls[index].name)?.effect === 'read'
        )
          group.push(calls[index++])
      }
      const batch = await Promise.allSettled(
        group.map((call) => this.executeOne(call, context, record))
      )
      for (const item of batch) {
        if (item.status === 'rejected') throw item.reason
        results.push(item.value)
      }
    }
    return results
  }
  private async executeOne(
    call: ToolCall,
    context: ToolContext,
    record: (type: string, data: unknown) => Promise<void>
  ): Promise<ToolResult> {
    context.signal.throwIfAborted()
    const tool = this.definitions.get(call.name)
    if (!tool) return { id: call.id, name: call.name, output: 'UNKNOWN_TOOL', isError: true }
    let input: unknown
    try {
      input = tool.validate(call.input)
    } catch (error) {
      const safeHint =
        error instanceof RuntimeError && error.code === 'INVALID_TOOL_INPUT'
          ? sanitizeModelInputHint(error.modelHint)
          : null
      return {
        id: call.id,
        name: call.name,
        output: safeHint ? `INVALID_TOOL_INPUT: ${safeHint}` : 'INVALID_TOOL_INPUT',
        isError: true
      }
    }
    // A host policy hook may rewrite the model input before authorization, so
    // approval and resource locks are computed from the input that will run.
    if (tool.prepare) {
      try {
        input = await tool.prepare(input, { ...context, toolCallId: call.id })
      } catch (error) {
        context.signal.throwIfAborted()
        // A veto reads as the ordinary permission denial; a rewrite that breaks
        // the tool's own contract reads as invalid input, so the model can fix it.
        const invalidInput = error instanceof RuntimeError && error.code === 'INVALID_TOOL_INPUT'
        return {
          id: call.id,
          name: call.name,
          output: invalidInput ? 'INVALID_TOOL_INPUT' : 'PERMISSION_DENIED',
          isError: true
        }
      }
      context.signal.throwIfAborted()
    }
    const authorized = await this.authorize(tool, input, context, call)
    context.signal.throwIfAborted()
    if (authorized === 'user_canceled')
      return {
        id: call.id,
        name: call.name,
        output:
          'USER_CANCELED: The user declined the confirmation prompt and canceled this action. Do not retry it unless the user asks again; concisely acknowledge that the user canceled the operation.',
        isError: false
      }
    if (!authorized)
      return { id: call.id, name: call.name, output: 'PERMISSION_DENIED', isError: true }
    let resources: string[]
    try {
      resources = await tool.resources(input, context)
    } catch (error) {
      context.signal.throwIfAborted()
      const output = modelVisibleToolFailure(error)
      if (output !== 'TOOL_FAILED') {
        const cause = failureCause(error)
        const result: ToolResult = { id: call.id, name: call.name, output, isError: true }
        await record('tool.result', cause ? { ...result, error: cause } : result)
        return result
      }
      throw error
    }
    context.signal.throwIfAborted()
    if (tool.effect === 'write' && !resources.length)
      throw new RuntimeError('MISSING_RESOURCE_LOCK')
    const execute = async (): Promise<ToolResult> => {
      context.signal.throwIfAborted()
      await record('tool.started', { id: call.id, name: call.name, effect: tool.effect })
      context.signal.throwIfAborted()
      let result: ToolResult
      let cause: string | null = null
      try {
        const emitProgress =
          context.emitProgress ??
          ((payload: Record<string, unknown>) => {
            void record('tool.progress', { id: call.id, name: call.name, ...payload }).catch(
              () => undefined
            )
          })
        const rawOutput = await tool.execute(input, {
          ...context,
          toolCallId: call.id,
          emitProgress
        })
        // A policy hook's post-processing is model-visible output, so it must
        // run before the result is recorded and before artifacts are derived.
        const output = tool.after
          ? await tool.after(input, rawOutput, { ...context, toolCallId: call.id })
          : rawOutput
        const imageOutput = parseRuntimeToolImageOutput(output)
        result = {
          id: call.id,
          name: call.name,
          output: imageOutput?.text ?? output,
          ...(imageOutput ? { images: imageOutput.images } : {}),
          ...(isFailedExtensionHttpResult(output) ? { isError: true } : {})
        }
      } catch (error) {
        // A cancelled effect is intentionally left without a result: recovery must not retry it.
        context.signal.throwIfAborted()
        cause = failureCause(error)
        result = {
          id: call.id,
          name: call.name,
          output: modelVisibleToolFailure(error),
          isError: true
        }
      }
      context.signal.throwIfAborted()
      // The cause is journal-only; the model keeps receiving the fixed failure token, because an
      // arbitrary error message can carry paths, URLs or credentials.
      await record('tool.result', cause ? { ...result, error: cause } : result)
      if (!result.isError) {
        const artifacts = await confirmedFileArtifacts(call.name, result.output, resources)
        for (const artifact of artifacts)
          await record('artifact.registered', {
            toolCallId: call.id,
            kind: 'file',
            transport: 'local',
            path: artifact.path,
            operation: artifact.operation,
            ...(artifact.mediaType ? { mediaType: artifact.mediaType } : {})
          })
        const links = confirmedLinkArtifacts(result.output)
        for (const artifact of links)
          await record('artifact.registered', {
            toolCallId: call.id,
            kind: 'link',
            transport: 'remote',
            url: artifact.url,
            title: artifact.title
          })
        const hostArtifacts = await tool
          .artifacts?.(result.output, { ...context, toolCallId: call.id })
          .catch(() => [])
        for (const artifact of hostArtifacts ?? [])
          await record('artifact.registered', {
            toolCallId: call.id,
            ...artifact
          })
      }
      return result
    }
    // Reads have no side effect and are deliberately not resource-locked: a
    // batch may perform up to four independent or same-file inspections in
    // parallel. Writes retain a canonical lock across all runs.
    return tool.effect === 'write' || tool.serializeReads
      ? await this.locks.with(resources, context.signal, execute)
      : await execute()
  }
}
