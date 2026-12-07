// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// An in-memory ConversationStore for offline tests and examples (ADR 0007, section 3), managed
// (ADR 0017, section 5): it also deletes, prunes and lists conversations, under a tenant scope.
import type { Clock, ConversationExchange, ConversationStore } from '@lugos/core'
import {
  checkPrune,
  type ManagedConversationStoreShape,
  page,
  type SummaryShape,
  tenantOf,
} from './managed.ts'

type Held = { readonly exchanges: readonly ConversationExchange[]; readonly summary: SummaryShape }

/**
 * A `ConversationStore` held in memory: `load` returns the last `last` exchanges of the id (a
 * positive integer, as the core passes it), in append order, and `[]` for an unknown id.
 * `append` stores nothing when the id already holds an exchange with the same `runId`.
 * Given a `clock`, it is a managed store: it also deletes, prunes and lists conversations, each
 * tenant of `scope` a partition of its own, the unscoped one included, and a conversation's
 * `updatedAt` is the time of its last append, read from `clock`.
 */
export function memoryConversationStore(): ConversationStore
export function memoryConversationStore(options: {
  readonly clock: Clock
}): ManagedConversationStoreShape
export function memoryConversationStore(options?: {
  readonly clock: Clock
}): ManagedConversationStoreShape | ConversationStore {
  if (options === undefined) {
    const { load, append } = memoryConversationStore({ clock: { now: () => 0 } })
    return { load, append }
  }
  const { clock } = options
  const tenants = new Map<string, Map<string, Held>>()
  const partition = (scope?: Parameters<typeof tenantOf>[0]) => {
    const key = tenantOf(scope)
    const held = tenants.get(key) ?? new Map<string, Held>()
    tenants.set(key, held)
    return held
  }
  return {
    kind: 'conversation',
    async load(conversationId, { last }, scope) {
      return (partition(scope).get(conversationId)?.exchanges ?? []).slice(-last)
    },
    async append(conversationId, exchange, scope) {
      const held = partition(scope)
      const stored = held.get(conversationId)
      if (stored?.exchanges.some(({ runId }) => runId === exchange.runId)) return
      const labels = stored?.summary.labels ?? { ...scope?.labels }
      held.set(conversationId, {
        exchanges: [...(stored?.exchanges ?? []), exchange],
        summary: { id: conversationId, updatedAt: clock.now(), labels },
      })
    },
    async delete(id, scope) {
      return { kind: partition(scope).delete(id) ? 'ok' : 'missing' }
    },
    async prune(query, scope) {
      checkPrune(query)
      const held = partition(scope)
      const deleted = [...held.values()]
        .filter(({ summary }) => summary.updatedAt < query.before)
        .slice(0, query.limit)
        .map(({ summary }) => summary.id)
      for (const id of deleted) held.delete(id)
      return { deleted }
    },
    async list(query, scope) {
      return page(
        [...partition(scope).values()].map(({ summary }) => summary),
        query,
      )
    },
  }
}
