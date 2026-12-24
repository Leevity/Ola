/**
 * Typed protocol constants synchronized with `contracts/protocol/` (WP-ARCH-3).
 * Drift against `contracts/protocol/*.schema.json` is verified by `scripts/check-protocol-drift.mjs`.
 */

export const FROZEN_PROTOCOL_VERSION = '1.0.0' as const

export const SYNC_AAD_V2_PREFIX = 'ola-sync-aad-v2' as const

export const SUBTASK_SIGNATURE_V1_PREFIX = 'ola-subtask-sig-v1' as const

export const BLOB_MAX_CHUNK_BYTES = 4_194_304 as const

export const SUBTASK_COMMAND_ERROR_CODES = [
  'UNSIGNED_COMMAND',
  'INVALID_SIGNATURE',
  'ISSUER_DEVICE_REVOKED',
  'COMMAND_EXPIRED',
  'COMMAND_REPLAYED',
  'STALE_COORDINATOR_TERM',
  'WORKSPACE_ESCAPE_DENIED',
  'APPROVAL_REQUIRED'
] as const

export type SubtaskCommandErrorCode = (typeof SUBTASK_COMMAND_ERROR_CODES)[number]

export const REDACTED_CAPABILITY_TAGS = [
  'build',
  'release',
  'desktop-test',
  'mobile-test',
  'server-test',
  'coordinator',
  'cli:claude-code',
  'cli:codex',
  'cli:cursor',
  'cli:gemini'
] as const

export type RedactedCapabilityTag = (typeof REDACTED_CAPABILITY_TAGS)[number]

export const PROTOCOL_KEY_WRAP_ALGORITHMS = [
  'X25519-HKDF-A256GCM',
  'P256-ECDH-A256GCM',
  'legacy'
] as const

export type ProtocolKeyWrapAlgorithm = (typeof PROTOCOL_KEY_WRAP_ALGORITHMS)[number]

export const PROTOCOL_KEY_ENVELOPE_SCOPES = ['ask', 'ark', 'dek'] as const

export type ProtocolKeyEnvelopeScope = (typeof PROTOCOL_KEY_ENVELOPE_SCOPES)[number]
