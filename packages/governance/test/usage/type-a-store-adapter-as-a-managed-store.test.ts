// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: type your own database adapter as a managed store, so that it fits wherever a core store
// goes and also deletes, prunes and lists its records under a tenant scope.
import type {
  ApprovalStore,
  ConversationStore,
  Elicitation,
  JsonValue,
  RunStore,
  SerializedRunState,
} from '@lugos/core'
import type {
  ApprovalRecordOf,
  ApprovalWriteOf,
  Lifecycle,
  ListPage,
  ListQuery,
  ManagedApprovalStore,
  ManagedConversationStore,
  ManagedRunStore,
  PruneQuery,
  RecordLabels,
  RunClaimOf,
  RunRecordOf,
  RunWriteOf,
  Scope,
  StoredRunOf,
  StoreSummary,
} from '@lugos/governance'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** Deletes every ended record last written before `before`, one page of 100 at a time. */
async function sweep(store: Lifecycle, before: number, scope?: Scope): Promise<string[]> {
  const deleted: string[] = []
  const query: PruneQuery = { before, limit: 100 }
  for (;;) {
    const page = await store.prune(query, scope)
    deleted.push(...page.deleted)
    if (page.deleted.length < 100) return deleted
  }
}

/** Every summary a list returns, page after page. */
async function listAll(
  store: Lifecycle,
  filters: Omit<ListQuery, 'limit' | 'cursor'>,
  scope?: Scope,
) {
  const items: StoreSummary[] = []
  let page: ListPage = await store.list({ ...filters, limit: 2 }, scope)
  items.push(...page.items)
  while (page.cursor !== undefined) {
    page = await store.list({ ...filters, limit: 2, cursor: page.cursor }, scope)
    items.push(...page.items)
  }
  return items
}

describe('type a store adapter as a managed store', () => {
  it('given the managed store types, when an adapter is typed with them, then it is assignable to its core port, and its generic slots hold sealed JSON', () => {
    expectTypeOf<ManagedRunStore>().toExtend<RunStore>()
    expectTypeOf<ManagedApprovalStore>().toExtend<ApprovalStore>()
    expectTypeOf<ManagedConversationStore>().toExtend<ConversationStore>()
    expectTypeOf<ManagedConversationStore['kind']>().toEqualTypeOf<'conversation'>()

    // With `JsonValue` slots an adapter keeps any JSON there: what an encrypting wrapper needs.
    expectTypeOf<RunRecordOf<JsonValue>['state']>().toEqualTypeOf<JsonValue>()
    expectTypeOf<RunWriteOf<JsonValue>['state']>().toEqualTypeOf<JsonValue | undefined>()
    expectTypeOf<StoredRunOf<SerializedRunState>['state']>().toEqualTypeOf<SerializedRunState>()
    expectTypeOf<RunClaimOf<JsonValue>>().toExtend<{ readonly kind: string }>()
    expectTypeOf<ApprovalRecordOf<Elicitation>['elicitation']>().toEqualTypeOf<
      Elicitation | undefined
    >()
    expectTypeOf<ApprovalWriteOf<JsonValue>['record']>().toEqualTypeOf<
      ApprovalRecordOf<JsonValue>
    >()
    expectTypeOf<Scope['labels']>().toEqualTypeOf<RecordLabels | undefined>()
  })

  it('given a store of five ended records, when the caller sweeps and lists it, then prune is called until a page comes back short and list follows the cursor to the end', async () => {
    const records = new Map(['a', 'b', 'c', 'd', 'e'].map((id, at) => [id, at * 10]))
    // A stand-in for your adapter's lifecycle methods.
    const store: Lifecycle = {
      async delete(id) {
        return { kind: records.delete(id) ? 'ok' : 'missing' }
      },
      async prune({ before, limit = 1_000 }) {
        const deleted = [...records]
          .filter(([, at]) => at < before)
          .slice(0, limit)
          .map(([id]) => id)
        for (const id of deleted) records.delete(id)
        return { deleted }
      },
      async list({ limit, cursor }) {
        const ids = [...records.keys()]
        const start = cursor === undefined ? 0 : ids.indexOf(cursor) + 1
        const items = ids
          .slice(start, start + limit)
          .map((id) => ({ id, updatedAt: records.get(id) ?? 0, labels: {} }))
        const last = items.at(-1)
        return start + limit < ids.length && last ? { items, cursor: last.id } : { items }
      },
    }

    expect((await listAll(store, {})).map((item) => item.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(await sweep(store, 25, { tenant: 'A' })).toEqual(['a', 'b', 'c'])
    expect(await store.delete('d')).toEqual({ kind: 'ok' })
    expect(await store.delete('d')).toEqual({ kind: 'missing' })
    expect((await listAll(store, { updatedAfter: 0 })).map((item) => item.id)).toEqual(['e'])
  })
})
