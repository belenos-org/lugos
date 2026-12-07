// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep the runs and approvals of several tenants in one process, delete or prune them, and
// list what is stored. Pass a clock to `memoryRunStore` or `memoryApprovalStore` to get the
// managed store: the same store port, plus `delete`, `prune` and `list`, and an optional trailing
// scope `{ tenant, labels }` on every method. Your durable store runs the same lifecycle
// contracts from `@lugos/testing/contracts` as the memory stores do below.
import type { JsonValue, SerializedRunState } from '@lugos/core'
import {
  type ApprovalRecordOf,
  type ManagedApprovalStoreShape as HitlApprovalShape,
  type ManagedRunStoreShape as HitlRunShape,
  type LabelsShape,
  type LifecycleShape,
  type ListQueryShape,
  type ManagedMemoryApprovalStore,
  memoryApprovalStore,
  memoryRunStore,
  type PruneQueryShape,
  type RunRecordOf,
  type ScopeShape,
  type StoredRunOf,
  type SummaryShape,
} from '@lugos/hitl'
import {
  approvalStoreLifecycleContract,
  type ManagedApprovalStoreShape,
  type ManagedRunStoreShape,
  opaqueFieldContract,
  runStoreLifecycleContract,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

describe('given the managed memory stores, when each lifecycle case is registered as a test, then each passes', () => {
  for (const { name, run } of [
    ...runStoreLifecycleContract((clock) => memoryRunStore({ clock })),
    ...approvalStoreLifecycleContract((clock) => memoryApprovalStore({ clock })),
    ...opaqueFieldContract({
      runs: () => memoryRunStore<JsonValue>({ clock: { now: () => 0 } }),
      approvals: () => memoryApprovalStore<JsonValue, JsonValue>({ clock: { now: () => 0 } }),
    }),
  ]) {
    it(name, run)
  }
})

describe('keep runs and approvals per tenant', () => {
  it('given two tenants saving the same run id, when one deletes it and the other lists, then only the deleter lost it and the labels survive a restart', async () => {
    let now = 1000
    const clock = { now: () => now }
    const store: ManagedMemoryApprovalStore = memoryApprovalStore({ clock })
    const acme: ScopeShape = { tenant: 'acme', labels: { team: 'support' } }
    const globex: ScopeShape = { tenant: 'globex' }
    // A run state as the desk saves it; any serialized state works the same.
    const state: SerializedRunState = {
      version: 1,
      runId: 'run-1',
      agent: 'support',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Refund order 42' }] }],
      step: 1,
      usage: { inputTokens: 1, outputTokens: 0 },
      pendingToolCalls: [],
      toolResults: [],
      approvals: [],
    }
    await store.saveRun('run-1', state, acme)
    now = 2000
    await store.saveRun('run-1', state, globex)

    expect(await store.delete('run-1', acme)).toEqual({ kind: 'ok' })
    expect(await store.loadRun('run-1', acme)).toBeUndefined()
    const query: ListQueryShape = { limit: 10 }
    const page = await store.list(query, globex)
    expect(page.items.map(({ id, updatedAt }) => ({ id, updatedAt }))).toEqual([
      { id: 'run-1', updatedAt: 2000 },
    ])

    // The JSON form keeps each unit's tenant, labels and last write; fromJSON with a clock
    // restores the managed store.
    now = 3000
    await store.saveRun('run-2', state, acme)
    const restored = memoryApprovalStore.fromJSON(JSON.parse(JSON.stringify(store.toJSON())), {
      clock,
    })
    const labels: LabelsShape = { team: 'support' }
    const summaries: readonly SummaryShape[] = (await restored.list({ limit: 10, labels }, acme))
      .items
    expect(summaries.map(({ id }) => id)).toEqual(['run-2'])
    const prune: PruneQueryShape = { before: 2500 }
    expect(await restored.prune(prune, globex)).toEqual({ deleted: ['run-1'] })

    // The runs side: a managed run store keeps a record per tenant, with the same lifecycle.
    const runs = memoryRunStore({ clock })
    expectTypeOf(runs).toExtend<LifecycleShape>()
    expectTypeOf(runs).toEqualTypeOf<HitlRunShape>()
    expectTypeOf(store).toExtend<HitlApprovalShape>()
    // The hitl shapes and the contracts' shapes describe the same stores.
    expectTypeOf<HitlRunShape>().toExtend<ManagedRunStoreShape>()
    expectTypeOf<HitlApprovalShape>().toExtend<ManagedApprovalStoreShape>()
    expectTypeOf<Awaited<ReturnType<HitlRunShape['load']>>>().toEqualTypeOf<
      RunRecordOf<SerializedRunState> | undefined
    >()
    expectTypeOf<Awaited<ReturnType<HitlApprovalShape['loadRun']>>>().toExtend<
      StoredRunOf<unknown> | undefined
    >()
    expectTypeOf<Awaited<ReturnType<HitlApprovalShape['get']>>>().toExtend<
      ApprovalRecordOf<unknown> | undefined
    >()
  })
})
