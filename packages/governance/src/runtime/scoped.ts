// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Scoped views (ADR 0017, section 4): a managed store bound to one scope, with the core port's
// methods and the lifecycle methods and no `scope` argument. A view has no `kind`, so it cannot
// be scoped again or encrypted.
import type { ApprovalStore, ConversationStore, RunStore } from '@lugos/core'
import type { ListPage, ListQuery, PruneQuery, Scope } from '../domain/stores.ts'
import type { ManagedApprovalStore, ManagedConversationStore, ManagedRunStore } from './managed.ts'

/** The lifecycle methods of a view: those of its store, under the view's scope. */
export interface ScopedLifecycle {
  delete(id: string): Promise<{ readonly kind: 'ok' | 'missing' }>
  prune(query: PruneQuery): Promise<{ readonly deleted: readonly string[] }>
  list(query: ListQuery): Promise<ListPage>
}
/** A run store bound to one scope: it goes wherever a `RunStore` goes. */
export type RunStoreView = RunStore & ScopedLifecycle
/** An approval store bound to one scope: it goes wherever an `ApprovalStore` goes. */
export type ApprovalStoreView = ApprovalStore & ScopedLifecycle
/** A conversation store bound to one scope: it goes wherever a `ConversationStore` goes. */
export type ConversationStoreView = ConversationStore & ScopedLifecycle

/**
 * A view of `store` bound to `scope`: each method forwards to the store, as a method of the
 * store, with `scope` last. Build one per request, where the tenant and the subject are known.
 */
export function scoped(store: ManagedRunStore, scope: Scope): RunStoreView
export function scoped(store: ManagedApprovalStore, scope: Scope): ApprovalStoreView
export function scoped(store: ManagedConversationStore, scope: Scope): ConversationStoreView
export function scoped(
  store: ManagedRunStore | ManagedApprovalStore | ManagedConversationStore,
  scope: Scope,
): RunStoreView | ApprovalStoreView | ConversationStoreView {
  const lifecycle: ScopedLifecycle = {
    delete: (id) => store.delete(id, scope),
    prune: (query) => store.prune(query, scope),
    list: (query) => store.list(query, scope),
  }
  if (store.kind === 'run') {
    return {
      ...lifecycle,
      create: (record) => store.create(record, scope),
      load: (runId: string) => store.load(runId, scope),
      acquire: (runId, version, lease, now) => store.acquire(runId, version, lease, now, scope),
      write: (runId, lease, update) => store.write(runId, lease, update, scope),
    }
  }
  if (store.kind === 'approval') {
    return {
      ...lifecycle,
      saveRun: (runId, state) => store.saveRun(runId, state, scope),
      loadRun: (runId) => store.loadRun(runId, scope),
      claimRun: (runId, version) => store.claimRun(runId, version, scope),
      put: (record) => store.put(record, scope),
      get: (requestId) => store.get(requestId, scope),
      answer: (requestId, version, update) => store.answer(requestId, version, update, scope),
      pendingFor: (query) => store.pendingFor(query, scope),
      forRun: (runId) => store.forRun(runId, scope),
    }
  }
  return {
    ...lifecycle,
    load: (conversationId, query) => store.load(conversationId, query, scope),
    append: (conversationId, exchange) => store.append(conversationId, exchange, scope),
  }
}
