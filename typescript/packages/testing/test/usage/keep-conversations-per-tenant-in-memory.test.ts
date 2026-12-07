// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep conversations per tenant in memory, then list, prune and delete them as a retention
// job or an erasure request would (docs/guides/testing.md). memoryConversationStore is a managed
// store: each method takes an optional last scope, and it stamps each conversation with the time
// of its last append, read from the clock it is given.
import { type Clock, LugosConfigError } from '@lugos/core'
import {
  type LifecycleShape,
  type ListQueryShape,
  type ManagedConversationStoreShape,
  memoryConversationStore,
  type PruneQueryShape,
  type ScopeShape,
  type SummaryShape,
} from '@lugos/testing'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('keep conversations per tenant in memory', () => {
  it('given a memory conversation store with a clock, when two tenants append, list, prune and delete, then each tenant sees only its own conversations, and the empty tenant is refused', async () => {
    let now = 100
    const clock: Clock = { now: () => now }
    const store: ManagedConversationStoreShape = memoryConversationStore({ clock })

    const acme: ScopeShape = { tenant: 'acme', labels: { subject: 'u1' } }
    const globex: ScopeShape = { tenant: 'globex' }
    await store.append('support', { runId: 'run-1', input: 'Hi', output: 'Hello.' }, acme)
    await store.append('support', { runId: 'run-2', input: 'Yo', output: 'Hey.' }, globex)
    now = 300
    await store.append('billing', { runId: 'run-3', input: 'Bill?', output: 'Sent.' }, acme)

    // The same conversation id under two tenants names two conversations.
    expect(await store.load('support', { last: 10 }, globex)).toEqual([
      { runId: 'run-2', input: 'Yo', output: 'Hey.' },
    ])
    // Labels are written by the first append through a labelled scope; list filters on them.
    const query: ListQueryShape = { limit: 10, labels: { subject: 'u1' } }
    const page = await store.list(query, acme)
    const summaries: readonly SummaryShape[] = page.items
    expect(summaries).toEqual([
      { id: 'support', updatedAt: 100, labels: { subject: 'u1' } },
      { id: 'billing', updatedAt: 300, labels: { subject: 'u1' } },
    ])
    expect(page.cursor).toBeUndefined()

    // A retention job prunes what was last written before its cut, tenant by tenant.
    const cut: PruneQueryShape = { before: 200, limit: 100 }
    expect(await store.prune(cut, acme)).toEqual({ deleted: ['support'] })
    expect(await store.load('support', { last: 10 }, globex)).toHaveLength(1)

    // An erasure deletes by id: ok, then missing. A missing record is a value, not an error.
    const lifecycle: LifecycleShape = store
    expect(await lifecycle.delete('billing', acme)).toEqual({ kind: 'ok' })
    expect(await lifecycle.delete('billing', acme)).toEqual({ kind: 'missing' })

    // The error met most: a tenant id that is the empty string, often an unset variable.
    await expect(store.list({ limit: 10 }, { tenant: '' })).rejects.toThrow(LugosConfigError)
    expectTypeOf<ScopeShape['tenant']>().toEqualTypeOf<string | undefined>()
  })
})
