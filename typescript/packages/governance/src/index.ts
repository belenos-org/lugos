// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The public API of @lugos/governance. Only what this file exports is public.

export type { AuditEntry } from './domain/audit.ts'
export type { Envelope } from './domain/keys.ts'
export type {
  ApprovalRecordOf,
  ApprovalWriteOf,
  ListPage,
  ListQuery,
  PruneQuery,
  RecordLabels,
  RunClaimOf,
  RunRecordOf,
  RunWriteOf,
  Scope,
  StoredRunOf,
  StoreSummary,
} from './domain/stores.ts'
export type { AuditOptions, AuditSink } from './runtime/audit.ts'
export { auditedAgent } from './runtime/audited-agent.ts'
export { auditedDesk } from './runtime/audited-desk.ts'
export { audited } from './runtime/audited-store.ts'
export { type EncryptOptions, encrypted } from './runtime/encrypted.ts'
export { type ForgetStores, type Forgotten, forget } from './runtime/forget.ts'
export type { KeyRing } from './runtime/keys.ts'
export type {
  Lifecycle,
  ManagedApprovalStore,
  ManagedConversationStore,
  ManagedRunStore,
} from './runtime/managed.ts'
export {
  type ApprovalStoreView,
  type ConversationStoreView,
  type RunStoreView,
  type ScopedLifecycle,
  scoped,
} from './runtime/scoped.ts'
