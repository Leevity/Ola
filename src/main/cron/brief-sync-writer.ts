import type { CronDeviceClass } from './cron-lease-client'

export interface UnifiedBriefRecord {
  id: string
  jobKey: string
  jobId: string
  title: string
  summary: string
  content: string
  scheduledFor: number
  generatedAt: number
  sourceDeviceId: string
  deviceClass: CronDeviceClass
  workspaceId: string
  runId?: string
  status: 'success' | 'error' | 'aborted'
  updatedAt: number
}

export type BriefSyncSink = (record: UnifiedBriefRecord) => Promise<void> | void

export interface WriteBriefInput {
  jobKey: string
  jobId: string
  title: string
  summary: string
  content?: string
  scheduledFor: number
  workspaceId?: string
  runId?: string
  status?: 'success' | 'error' | 'aborted'
}

export function buildBriefRecordId(jobKey: string, scheduledFor: number): string {
  const safeKey = jobKey.replace(/[^A-Za-z0-9._-]/g, '_')
  return `Brief:${safeKey}:${scheduledFor}`
}

export class BriefSyncWriter {
  private readonly deviceId: string
  private readonly deviceClass: CronDeviceClass
  private readonly sink?: BriefSyncSink
  private readonly recentBriefs = new Map<string, UnifiedBriefRecord>()

  constructor(options: {
    deviceId: string
    deviceClass?: CronDeviceClass
    sink?: BriefSyncSink
  }) {
    this.deviceId = options.deviceId
    this.deviceClass = options.deviceClass ?? 'desktop'
    this.sink = options.sink
  }

  async writeBrief(input: WriteBriefInput): Promise<UnifiedBriefRecord> {
    const now = Date.now()
    const id = buildBriefRecordId(input.jobKey, input.scheduledFor)
    const record: UnifiedBriefRecord = {
      id,
      jobKey: input.jobKey,
      jobId: input.jobId,
      title: input.title,
      summary: input.summary,
      content: input.content ?? input.summary,
      scheduledFor: input.scheduledFor,
      generatedAt: now,
      sourceDeviceId: this.deviceId,
      deviceClass: this.deviceClass,
      workspaceId: input.workspaceId ?? 'local-personal',
      ...(input.runId ? { runId: input.runId } : {}),
      status: input.status ?? 'success',
      updatedAt: now
    }
    this.recentBriefs.set(id, record)
    if (this.sink) {
      await this.sink(record)
    }
    return record
  }

  getCachedBrief(id: string): UnifiedBriefRecord | undefined {
    return this.recentBriefs.get(id)
  }

  listCachedBriefs(): UnifiedBriefRecord[] {
    return Array.from(this.recentBriefs.values()).sort((a, b) => b.generatedAt - a.generatedAt)
  }
}
