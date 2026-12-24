/**
 * WP-ARCH-4: Platform-Neutral Host Adapter Interfaces for `@ola/core-runtime`.
 *
 * Desktop Electron shell and headless Linux `ola-node` shell each implement these
 * minimal adapters so core runtime business logic (E2EE, sync, orchestrator,
 * command signing, fencing term, blob compaction) stays 100% Electron-free.
 */

export interface SecretStoreAdapter {
  getStorageMode(): 'safeStorage' | 'protected-file-0600' | 'systemd-credential' | 'memory'
  getSecret(key: string): Promise<string | null> | string | null
  setSecret(key: string, value: string): Promise<void> | void
  deleteSecret(key: string): Promise<boolean> | boolean
}

export interface FsAdapter {
  readFile(filePath: string): Promise<Buffer>
  writeFileAtomic(filePath: string, data: Buffer | string, mode?: number): Promise<void>
  realpath(filePath: string): Promise<string>
  exists(filePath: string): Promise<boolean>
}

export interface NotificationAdapter {
  publishRedactedEvent(event: {
    eventType: string
    sessionId?: string
    taskId?: string
    approvalId?: string
    summary: string
  }): Promise<void>
}

export interface MediaDownloadAdapter {
  saveMediaToPath(params: {
    sourcePath: string
    suggestedFilename: string
  }): Promise<{ saved: boolean; targetPath?: string; canceled?: boolean }>
}

export interface CoreRuntimeHostAdapters {
  runtimeKind: 'desktop-electron' | 'headless-ola-node'
  secrets: SecretStoreAdapter
  fs: FsAdapter
  notifications?: NotificationAdapter
  mediaDownload?: MediaDownloadAdapter
}
