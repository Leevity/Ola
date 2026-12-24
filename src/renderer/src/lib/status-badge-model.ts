export type StatusBadgeKind =
  | 'running'
  | 'pending-approval'
  | 'completed'
  | 'failed'
  | 'offline'
  | 'local-model'

export interface StatusBadgeStyle {
  dotClass: string
  pillClass: string
  defaultLabel: string
}

export const STATUS_BADGE_STYLES: Record<StatusBadgeKind, StatusBadgeStyle> = {
  running: {
    dotClass: 'bg-emerald-500',
    pillClass:
      'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200',
    defaultLabel: '运行中'
  },
  'pending-approval': {
    dotClass: 'bg-amber-500',
    pillClass:
      'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:border-amber-400/30 dark:bg-amber-500/15 dark:text-amber-200',
    defaultLabel: '等待审批'
  },
  completed: {
    dotClass: 'bg-teal-500',
    pillClass:
      'border-teal-500/30 bg-teal-500/10 text-teal-800 dark:border-teal-400/30 dark:bg-teal-500/15 dark:text-teal-200',
    defaultLabel: '已完成'
  },
  failed: {
    dotClass: 'bg-rose-500',
    pillClass:
      'border-rose-500/35 bg-rose-500/10 text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/15 dark:text-rose-200',
    defaultLabel: '失败'
  },
  offline: {
    dotClass: 'bg-muted-foreground/60',
    pillClass:
      'border-border/70 bg-muted/60 text-muted-foreground dark:border-border/80 dark:bg-muted/40 dark:text-muted-foreground',
    defaultLabel: '离线'
  },
  'local-model': {
    dotClass: 'bg-primary',
    pillClass:
      'border-primary/30 bg-primary/10 text-primary dark:border-primary/35 dark:bg-primary/15 dark:text-primary',
    defaultLabel: '本地 0.5B'
  }
}

const LOCAL_PATH_PATTERN =
  /(?:^|\s)(?:\/(?:Users|Volumes|home|var|tmp|etc|opt|private)\/[^\s]+|[A-Za-z]:\\[^\s]+|~\/[^\s]+)/g

/**
 * Strips any accidental local file path fragments from badge text so status pills
 * never expose host filesystem paths.
 */
export function sanitizeBadgeText(raw: string, fallback = '未知'): string {
  const cleaned = raw.replace(LOCAL_PATH_PATTERN, '').replace(/\s+/g, ' ').trim()
  return cleaned || fallback
}

export interface MeshNodeLike {
  nodeId: string
  deviceId: string
  platform: string
  capabilities?: Array<{ id: string }>
}

export interface MeshDeviceLike {
  id: string
  isOnline?: boolean
}

export interface MeshNodesBadgeSummary {
  onlineCount: number
  totalCount: number
  kind: StatusBadgeKind
  label: string
  redactedCapabilities: string[]
}

const REDACTED_CAPABILITY_PATTERN = /^[a-z0-9][a-z0-9:._-]{0,47}$/i

export function buildMeshNodesBadgeSummary(
  nodes: readonly MeshNodeLike[],
  devices: readonly MeshDeviceLike[]
): MeshNodesBadgeSummary | null {
  if (!nodes || nodes.length === 0) return null

  const onlineDeviceIds = new Set(devices.filter((d) => d.isOnline).map((d) => d.id))
  const onlineCount = nodes.filter((node) => onlineDeviceIds.has(node.deviceId)).length
  const totalCount = nodes.length

  const capabilities = new Set<string>()
  for (const node of nodes) {
    for (const cap of node.capabilities ?? []) {
      const id = cap?.id?.trim() ?? ''
      if (id && REDACTED_CAPABILITY_PATTERN.test(id) && !id.includes('/') && !id.includes('\\')) {
        capabilities.add(id)
      }
    }
  }

  return {
    onlineCount,
    totalCount,
    kind: onlineCount > 0 ? 'running' : 'offline',
    label: onlineCount > 0 ? `Mesh ${onlineCount}/${totalCount}` : `Mesh 离线`,
    redactedCapabilities: [...capabilities].slice(0, 8)
  }
}
