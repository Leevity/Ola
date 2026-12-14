import { create } from 'zustand'

export const MESSAGE_TARGET_CHANNEL = 'ola.message-target.v1'
export const MESSAGE_TARGET_ACK_TIMEOUT_MS = 2000

export type Target = {
  workspaceId: string
  sessionId: string
  messageId: string
  sortOrder?: number
  nonce: string
}

interface MessageTargetStore {
  pending: Target | null
  request: (target: Target) => void
  consume: (nonce: string) => Target | null
  clear: () => void
}

export const useMessageTargetStore = create<MessageTargetStore>((set, get) => ({
  pending: null,
  request: (target) => set({ pending: target }),
  consume: (nonce) => {
    const current = get().pending
    if (!current || current.nonce !== nonce) return null
    set({ pending: null })
    return current
  },
  clear: () => set({ pending: null })
}))

export function createTargetNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `target-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

type BroadcastMessage = { type: 'locate'; target: Target } | { type: 'ack'; nonce: string }

function toWireTarget(target: Target): Target {
  return {
    workspaceId: target.workspaceId,
    sessionId: target.sessionId,
    messageId: target.messageId,
    ...(typeof target.sortOrder === 'number' ? { sortOrder: target.sortOrder } : {}),
    nonce: target.nonce
  }
}

export function publishDetachedMessageTarget(
  target: Target,
  options?: {
    ackTimeoutMs?: number
    onAck?: () => void
    onAckTimeout?: () => void
    createChannel?: (name: string) => BroadcastChannel
  }
): () => void {
  const factory =
    options?.createChannel ??
    (typeof BroadcastChannel !== 'undefined' ? (name: string) => new BroadcastChannel(name) : null)
  if (!factory) {
    options?.onAckTimeout?.()
    return () => undefined
  }

  const channel = factory(MESSAGE_TARGET_CHANNEL)
  let settled = false
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    if (settled) return
    settled = true
    cleanup()
    options?.onAckTimeout?.()
  }, options?.ackTimeoutMs ?? MESSAGE_TARGET_ACK_TIMEOUT_MS)

  const cleanup = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    channel.removeEventListener('message', handleMessage)
    channel.close()
  }

  const handleMessage = (event: MessageEvent<unknown>): void => {
    const payload = event.data as Partial<BroadcastMessage> | null
    if (!payload || payload.type !== 'ack' || payload.nonce !== target.nonce || settled) return
    settled = true
    cleanup()
    options?.onAck?.()
  }

  channel.addEventListener('message', handleMessage)
  channel.postMessage({ type: 'locate', target: toWireTarget(target) } satisfies BroadcastMessage)

  return () => {
    if (settled) return
    settled = true
    cleanup()
  }
}

export function subscribeDetachedMessageTarget(options: {
  workspaceId: string
  sessionId: string
  onTarget: (target: Target) => void
  createChannel?: (name: string) => BroadcastChannel
}): () => void {
  const factory =
    options.createChannel ??
    (typeof BroadcastChannel !== 'undefined' ? (name: string) => new BroadcastChannel(name) : null)
  if (!factory) return () => undefined

  const channel = factory(MESSAGE_TARGET_CHANNEL)
  const handleMessage = (event: MessageEvent<unknown>): void => {
    const payload = event.data as Partial<BroadcastMessage> | null
    if (!payload || payload.type !== 'locate' || !payload.target) return
    const target = payload.target
    if (
      target.workspaceId !== options.workspaceId ||
      target.sessionId !== options.sessionId ||
      typeof target.messageId !== 'string' ||
      !target.messageId ||
      typeof target.nonce !== 'string' ||
      !target.nonce
    ) {
      return
    }
    channel.postMessage({ type: 'ack', nonce: target.nonce } satisfies BroadcastMessage)
    options.onTarget(toWireTarget(target))
  }

  channel.addEventListener('message', handleMessage)
  return () => {
    channel.removeEventListener('message', handleMessage)
    channel.close()
  }
}
