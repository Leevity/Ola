/**
 * WP-ARCH-4: `@ola/core-runtime` public entrypoint (ZERO `electron` imports).
 * Re-exports platform-neutral host adapters and core security/sync/orchestration modules
 * shared between Desktop Ola and headless Linux `ola-node`.
 */

export * from './host-adapters'

// Frozen protocol constants (WP-ARCH-3)
export * from '../../../src/shared/protocol/frozen-protocol'

// E2EE envelope v1/v2, hierarchical keys & revocation rotation (WP-SEC-1)
export * from '../../../src/main/sync/account-sync-crypto'
export * from '../../../src/main/sync/hierarchical-key-manager'

// Chunked encrypted blobs & checkpoint snapshot compaction (WP-ARCH-2)
export * from '../../../src/main/sync/encrypted-blob-store'
export * from '../../../src/main/sync/snapshot-compaction-client'

// Subtask Ed25519 command signing, execution policy & fencing term (WP-SEC-2 + WP-ARCH-1)
export * from '../../../src/main/orchestrator/fencing-term-store'
export * from '../../../src/main/orchestrator/subtask-command-security'
export * from '../../../src/main/orchestrator/execution-policy-engine'
export * from '../../../src/shared/orchestrator/coordinator-lease'
export * from '../../../src/main/orchestrator/orchestrator'

// Hardened secret vault core (WP-SEC-5)
export * from '../../../src/main/credentials/hardened-secret-vault'
export * from '../../../src/node/node-secret-loader'
