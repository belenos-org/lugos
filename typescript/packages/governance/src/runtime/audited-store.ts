// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Audited stores (ADR 0017, section 6): `delete` and `prune` give an entry each; every other
// method passes through, as a method of the store.
import type { ListQuery, PruneQuery, Scope } from '../domain/stores.ts'
import { type AuditOptions, send } from './audit.ts'
import type { ManagedApprovalStore, ManagedConversationStore, ManagedRunStore } from './managed.ts'

/**
 * `store`, whose `delete` gives a `store.deleted` entry and whose `prune` a `store.pruned` entry,
 * with the tenant of the call's scope, once the operation is done: none for an unscoped call,
 * whatever `options.tenant` says, since an absent tenant is its own partition. A sink failure
 * then rejects with `audit_failed`: the deletion stands.
 */
export function audited(store: ManagedRunStore, options: AuditOptions): ManagedRunStore
export function audited(store: ManagedApprovalStore, options: AuditOptions): ManagedApprovalStore
export function audited(
  store: ManagedConversationStore,
  options: AuditOptions,
): ManagedConversationStore
export function audited(
  store: ManagedRunStore | ManagedApprovalStore | ManagedConversationStore,
  options: AuditOptions,
): ManagedRunStore | ManagedApprovalStore | ManagedConversationStore {
  const lifecycle = {
    async delete(id: string, scope?: Scope) {
      const result = await store.delete(id, scope)
      const fields = { type: 'store.deleted', store: store.kind, id, outcome: result.kind } as const
      await send(options, fields, scope ?? {})
      return result
    },
    async prune(query: PruneQuery, scope?: Scope) {
      const result = await store.prune(query, scope)
      const { before } = query
      const fields = {
        type: 'store.pruned',
        store: store.kind,
        count: result.deleted.length,
        before,
      } as const
      await send(options, fields, scope ?? {})
      return result
    },
    list: (query: ListQuery, scope?: Scope) => store.list(query, scope),
  }
  if (store.kind === 'run') {
    return {
      ...lifecycle,
      kind: store.kind,
      create: (...args) => store.create(...args),
      load: (...args) => store.load(...args),
      acquire: (...args) => store.acquire(...args),
      write: (...args) => store.write(...args),
    }
  }
  if (store.kind === 'approval') {
    return {
      ...lifecycle,
      kind: store.kind,
      saveRun: (...args) => store.saveRun(...args),
      loadRun: (...args) => store.loadRun(...args),
      claimRun: (...args) => store.claimRun(...args),
      put: (...args) => store.put(...args),
      get: (...args) => store.get(...args),
      answer: (...args) => store.answer(...args),
      pendingFor: (...args) => store.pendingFor(...args),
      forRun: (...args) => store.forRun(...args),
    }
  }
  return {
    ...lifecycle,
    kind: store.kind,
    load: (...args) => store.load(...args),
    append: (...args) => store.append(...args),
  }
}
