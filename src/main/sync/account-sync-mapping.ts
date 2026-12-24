import type { SyncRecord } from '../../shared/sync-types'

export type AccountSyncCollection =
  | 'session'
  | 'message'
  | 'task'
  | 'cron_job'
  | 'brief'
  | 'memory'
  | 'assistant'
  | 'birth_profile'
  | 'ticket'
  | 'handoff'
  | 'coordinator_lease'
  | `db:${string}`

export interface PortableFieldValue {
  t: 'string' | 'number' | 'bool' | 'date' | 'json' | 'null'
  v: unknown
}

export interface PortableRecordPayload {
  schemaVersion: 1
  collection: AccountSyncCollection
  recordId: string
  updatedAt: string
  fields: Record<string, PortableFieldValue>
  unknownFields?: Record<string, PortableFieldValue>
}

const TABLE_TO_PORTABLE_COLLECTION: Record<string, AccountSyncCollection> = {
  sessions: 'session',
  messages: 'message',
  tasks: 'task',
  cron_jobs: 'cron_job',
  memory_automation_entries: 'memory',
  memory_stage1_outputs: 'memory'
}

const PORTABLE_COLLECTION_TO_TABLE: Record<string, string> = {
  session: 'sessions',
  message: 'messages',
  task: 'tasks',
  cron_job: 'cron_jobs'
}

export function isAppendOnlyCollection(collection: string): boolean {
  return collection === 'message' || collection === 'brief'
}

export function desktopDomainToCollection(domain: string): AccountSyncCollection {
  if (domain.startsWith('db:')) {
    return domain as AccountSyncCollection
  }
  return `db:${domain}`
}

export function desktopRecordToPortableCollection(domain: string): AccountSyncCollection | null {
  if (!domain.startsWith('db:')) return null
  const table = domain.slice(3)
  return TABLE_TO_PORTABLE_COLLECTION[table] ?? null
}

export function toPortableRecordId(collection: AccountSyncCollection, rawId: string): string {
  switch (collection) {
    case 'session':
      return rawId.startsWith('SessionV2:') ? rawId : `SessionV2:${rawId}`
    case 'message':
      return rawId.startsWith('MessageV2:') ? rawId : `MessageV2:${rawId}`
    case 'task':
      return rawId.startsWith('Task:') ? rawId : `Task:${rawId}`
    case 'cron_job':
      return rawId.startsWith('CronJob:') ? rawId : `CronJob:${rawId}`
    case 'brief':
      return rawId.startsWith('Brief:') ? rawId : `Brief:${rawId}`
    case 'memory':
      return rawId.startsWith('Memory:') ? rawId : `Memory:${rawId}`
    case 'assistant':
      return rawId.startsWith('Assistant:') ? rawId : `Assistant:${rawId}`
    case 'birth_profile':
      return rawId.startsWith('BirthProfile:') ? rawId : `BirthProfile:${rawId}`
    default:
      return rawId
  }
}

export function stripPortableRecordPrefix(collection: string, recordId: string): string {
  const prefixes: Record<string, string> = {
    session: 'SessionV2:',
    message: 'MessageV2:',
    task: 'Task:',
    cron_job: 'CronJob:',
    brief: 'Brief:',
    memory: 'Memory:',
    assistant: 'Assistant:',
    birth_profile: 'BirthProfile:'
  }
  const prefix = prefixes[collection]
  return prefix && recordId.startsWith(prefix) ? recordId.slice(prefix.length) : recordId
}

export function encodePortableField(value: unknown): PortableFieldValue {
  if (value === null || value === undefined) return { t: 'null', v: null }
  if (typeof value === 'string') return { t: 'string', v: value }
  if (typeof value === 'number') return { t: 'number', v: value }
  if (typeof value === 'boolean') return { t: 'bool', v: value }
  if (value instanceof Date) return { t: 'date', v: value.toISOString() }
  return { t: 'json', v: value }
}

export function decodePortableField(field: PortableFieldValue | undefined): unknown {
  if (!field || field.t === 'null') return null
  return field.v
}

export function toPortableRecord(
  collection: AccountSyncCollection,
  record: SyncRecord
): PortableRecordPayload {
  const fields: Record<string, PortableFieldValue> = {}
  if (record.value && typeof record.value === 'object' && !Array.isArray(record.value)) {
    for (const [key, val] of Object.entries(record.value as Record<string, unknown>)) {
      fields[key] = encodePortableField(val)
    }
  } else {
    fields.value = encodePortableField(record.value)
  }
  const updatedMs =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : Date.now()
  return {
    schemaVersion: 1,
    collection,
    recordId: toPortableRecordId(collection, record.recordId),
    updatedAt: new Date(updatedMs).toISOString(),
    fields
  }
}

export function fromPortableRecordToDesktop(
  portable: PortableRecordPayload
): SyncRecord | null {
  const table = PORTABLE_COLLECTION_TO_TABLE[portable.collection]
  if (!table) return null
  const value: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(portable.fields ?? {})) {
    value[key] = decodePortableField(field)
  }
  const rawId = stripPortableRecordPrefix(portable.collection, portable.recordId)
  const updatedAt = Date.parse(portable.updatedAt)
  return {
    domain: `db:${table}`,
    recordId: rawId,
    hash: '',
    value,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now()
  }
}

/**
 * Field-level LWW merge preserving unknownFields and treating null as "no info"
 * per session-sync-v1.md §4.
 */
export function mergePortableRecordsLww(
  local: PortableRecordPayload,
  remote: PortableRecordPayload
): PortableRecordPayload {
  const localTs = Date.parse(local.updatedAt) || 0
  const remoteTs = Date.parse(remote.updatedAt) || 0
  const winner = remoteTs >= localTs ? remote : local
  const loser = remoteTs >= localTs ? local : remote

  const mergedFields: Record<string, PortableFieldValue> = { ...loser.fields }
  for (const [key, field] of Object.entries(winner.fields)) {
    if (field.t === 'null' && mergedFields[key] && mergedFields[key].t !== 'null') {
      continue
    }
    mergedFields[key] = field
  }

  const mergedUnknown: Record<string, PortableFieldValue> = {
    ...(loser.unknownFields ?? {}),
    ...(winner.unknownFields ?? {})
  }

  return {
    schemaVersion: 1,
    collection: winner.collection,
    recordId: winner.recordId,
    updatedAt: new Date(Math.max(localTs, remoteTs)).toISOString(),
    fields: mergedFields,
    ...(Object.keys(mergedUnknown).length > 0 ? { unknownFields: mergedUnknown } : {})
  }
}
