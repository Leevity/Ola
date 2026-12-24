import { describe, expect, it } from 'vitest'
import {
  STATUS_BADGE_STYLES,
  buildMeshNodesBadgeSummary,
  sanitizeBadgeText
} from '../../src/renderer/src/lib/status-badge-model'

describe('WP-UI-D5 status badge model & mesh redaction', () => {
  it('defines light/dark readable styles for all 6 standard badge kinds', () => {
    const kinds = [
      'running',
      'pending-approval',
      'completed',
      'failed',
      'offline',
      'local-model'
    ] as const
    for (const kind of kinds) {
      const style = STATUS_BADGE_STYLES[kind]
      expect(style.dotClass).toBeTruthy()
      expect(style.pillClass).toContain('dark:')
      expect(style.defaultLabel).toBeTruthy()
    }
  })

  it('strips local file paths from status badge labels', () => {
    expect(sanitizeBadgeText('本地运行中 /Users/alice/secret/project')).toBe('本地运行中')
    expect(sanitizeBadgeText('C:\\Users\\bob\\repo\\file.ts')).toBe('未知')
    expect(sanitizeBadgeText('/Volumes/WorkDisk/vibecoding/Ola', '已连接')).toBe('已连接')
  })

  it('builds redacted Mesh node summary and degrades cleanly when empty', () => {
    expect(buildMeshNodesBadgeSummary([], [])).toBeNull()

    const summary = buildMeshNodesBadgeSummary(
      [
        {
          nodeId: 'node-1',
          deviceId: 'dev-1',
          platform: 'macos',
          capabilities: [
            { id: 'build' },
            { id: 'cli:claude-code' },
            { id: '/Users/alice/private-path' }
          ]
        },
        {
          nodeId: 'node-2',
          deviceId: 'dev-2',
          platform: 'linux',
          capabilities: [{ id: 'server-test' }]
        }
      ],
      [
        { id: 'dev-1', isOnline: true },
        { id: 'dev-2', isOnline: false }
      ]
    )

    expect(summary).toEqual({
      onlineCount: 1,
      totalCount: 2,
      kind: 'running',
      label: 'Mesh 1/2',
      redactedCapabilities: ['build', 'cli:claude-code', 'server-test']
    })
  })
})
