// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: check that the managed conversation store your application writes deletes, prunes, lists
// and separates tenants as lugos expects, with conversationStoreLifecycleContract. The factory
// receives the clock each case moves: stamp each conversation's last write with it.
// runStoreLifecycleContract and approvalStoreLifecycleContract work the same way for run and
// approval stores (@lugos/hitl runs them against its memory stores).
import { memoryConversationStore } from '@lugos/testing'
import {
  type ContractCase,
  conversationStoreLifecycleContract,
  type LifecycleShape,
  type ListQueryShape,
  type ManagedConversationStoreShape,
  type PruneQueryShape,
  type ScopeShape,
  type SummaryShape,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

/** Runs every case and returns the names of those that rejected. */
const failing = async (cases: readonly ContractCase[]) => {
  const failed: string[] = []
  for (const { name, run } of cases) await run().catch(() => failed.push(name))
  return failed
}

describe('given memoryConversationStore, when each lifecycle case is registered as a test, then each passes', () => {
  for (const { name, run } of conversationStoreLifecycleContract((clock) =>
    memoryConversationStore({ clock }),
  )) {
    it(name, run)
  }
})

describe('check a managed store with the lifecycle contracts', () => {
  it('given a store that forgets to pass the tenant to its table, when the contract runs, then the isolation cases fail and name the rule', async () => {
    // An application's store whose reads drop the scope: every tenant reads the unscoped table.
    const forgetful = (inner: ManagedConversationStoreShape): ManagedConversationStoreShape => ({
      ...inner,
      load: (id, query) => inner.load(id, query),
    })
    const failed = await failing(
      conversationStoreLifecycleContract((clock) => forgetful(memoryConversationStore({ clock }))),
    )
    expect(failed).toContain(
      'isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own',
    )
    expect(failed.every((name) => name.startsWith('isolation:'))).toBe(true)

    // The lifecycle methods every managed store adds, with their queries and summaries.
    expectTypeOf<ManagedConversationStoreShape>().toExtend<LifecycleShape>()
    expectTypeOf<Parameters<LifecycleShape['list']>[0]>().toEqualTypeOf<ListQueryShape>()
    expectTypeOf<Parameters<LifecycleShape['prune']>[0]>().toEqualTypeOf<PruneQueryShape>()
    expectTypeOf<Parameters<LifecycleShape['delete']>[1]>().toEqualTypeOf<ScopeShape | undefined>()
    expectTypeOf<
      Awaited<ReturnType<LifecycleShape['list']>>['items'][number]
    >().toEqualTypeOf<SummaryShape>()
  })
})
