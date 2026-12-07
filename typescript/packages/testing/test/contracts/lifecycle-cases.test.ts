// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// The lifecycle contracts and the opaque-field contract (ADR 0017, sections 3 to 5): the managed
// memoryConversationStore and reference managed run and approval stores pass every case, and a
// planted store fails the cases of the rule it breaks. @lugos/hitl runs the same contracts
// against its memory run and approval stores.
import type { Clock, JsonValue } from '@lugos/core'
import { memoryConversationStore } from '@lugos/testing'
import {
  approvalStoreLifecycleContract,
  type ContractCase,
  conversationStoreLifecycleContract,
  type ManagedApprovalStoreShape,
  type ManagedConversationStoreShape,
  type ManagedRunStoreShape,
  opaqueFieldContract,
  runStoreLifecycleContract,
} from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import {
  referenceManagedApprovalStore,
  referenceManagedRunStore,
} from './support/managed-stores.ts'

/** The names of the cases whose name starts with `prefix`, and of those among them that fail. */
async function outcomes(cases: readonly ContractCase[], prefix: string) {
  const named = cases.filter((c) => c.name.startsWith(prefix))
  const failed: string[] = []
  for (const { name, run } of named) await run().catch(() => failed.push(name))
  return { names: named.map((c) => c.name), failed }
}

const contracts = () => [
  conversationStoreLifecycleContract((clock) => memoryConversationStore({ clock })),
  runStoreLifecycleContract((clock) => referenceManagedRunStore(clock)),
  approvalStoreLifecycleContract((clock) => referenceManagedApprovalStore(clock)),
]

/** A memory conversation store with some methods replaced. */
const planted =
  (edit: (inner: ManagedConversationStoreShape) => Partial<ManagedConversationStoreShape>) =>
  (clock: Clock): ManagedConversationStoreShape => {
    const inner = memoryConversationStore({ clock })
    return { ...inner, ...edit(inner) }
  }

/** Expects every case of `prefix` to pass for each contract, and the planted store to fail one. */
async function capability(prefix: string, plant: ReturnType<typeof planted>, count: number) {
  for (const cases of contracts()) {
    const { names, failed } = await outcomes(cases, prefix)
    expect(names.length).toBeGreaterThan(0)
    expect(failed).toEqual([])
  }
  const { names, failed } = await outcomes(conversationStoreLifecycleContract(plant), prefix)
  expect(names).toHaveLength(count)
  expect(failed.length).toBeGreaterThan(0)
}

describe('the lifecycle contracts', () => {
  it("FR-GOV2: given a managed memory conversation store and reference managed run and approval stores, when delete is called twice on a unit and once on a leased run, then the delete cases pass: ok then missing, nothing of the unit read or listed, the others unchanged, the leased run's holder lost and acquire missing, an append after delete starting anew; a store whose delete keeps the unit fails them", async () => {
    await capability(
      'delete:',
      planted(() => ({ delete: async () => ({ kind: 'ok' }) })),
      2,
    )
  })

  it('FR-GOV3: given the managed stores with a clock the cases move, when prune runs with before, status and limit, then the prune cases pass: the units last written before the cut and their ids, ended runs by default and never running ones, approval units with a stored run and no answerable request, limit bounding each call, nothing the second time; a store whose prune ignores before fails them', async () => {
    await capability(
      'prune:',
      planted((inner) => ({
        prune: (query, scope) => inner.prune({ ...query, before: 1e15 }, scope),
      })),
      2,
    )
  })

  it('FR-GOV4: given 25 units at distinct and equal times, 10 labelled subject u1, when list is paged, filtered, written during a traversal and given invalid queries, then the list cases pass: pages of 7, 7, 7 and 4 by (updatedAt, id), each summary exactly id, updatedAt, labels and a run status, exact filters, each unit once, and rejections that change nothing; a store whose list ignores the cursor fails them', async () => {
    await capability(
      'list',
      planted((inner) => ({
        list: ({ cursor: _, ...query }, scope) => inner.list(query, scope),
      })),
      4,
    )
  })

  it("FR-GOV5: given one managed store of each kind and the scopes A, B, none and the empty tenant, when the same ids are written under each and every method is called under A, then the isolation cases pass: each tenant reads, lists, prunes and deletes only its own units, a claim under B of A's run gives missing, and the empty tenant rejects; a store that ignores the scope fails them", async () => {
    await capability(
      'isolation:',
      planted((inner) => ({
        load: (id, query) => inner.load(id, query),
        append: (id, exchange) => inner.append(id, exchange),
        list: (query) => inner.list(query),
        prune: (query) => inner.prune(query),
        delete: (id) => inner.delete(id),
      })),
      3,
    )
    // A store whose later write method accepts the empty tenant fails, though its first refuses.
    const lenient = (clock: Clock): ManagedApprovalStoreShape => {
      const inner = referenceManagedApprovalStore(clock)
      return {
        ...inner,
        put: (record, scope) => inner.put(record, scope?.tenant === '' ? undefined : scope),
      }
    }
    const empty = 'isolation: the empty tenant rejects'
    expect(await outcomes(approvalStoreLifecycleContract(lenient), empty)).toEqual({
      names: [empty],
      failed: [empty],
    })
  })

  it('FR-GOV6: given opaqueFieldContract, reference run and approval stores with JsonValue slots, and a run store that rebuilds its state from typed fields, when the contract runs against each, then an envelope object, a string and a JSON array read back deep-equal through create, write, load, saveRun, loadRun, claimRun, put, get and answer, and the rebuilding store fails', async () => {
    const passing = opaqueFieldContract({
      runs: () => referenceManagedRunStore<JsonValue>({ now: () => 0 }),
      approvals: () => referenceManagedApprovalStore<JsonValue, JsonValue>({ now: () => 0 }),
    })
    const { names, failed } = await outcomes(passing, 'opaque fields:')
    expect(names).toHaveLength(2)
    expect(failed).toEqual([])

    /** A store that keeps only the object fields of a state, as typed columns would. */
    const columns = (): ManagedRunStoreShape<JsonValue> => {
      const inner = referenceManagedRunStore<JsonValue>({ now: () => 0 })
      const rebuild = (state: JsonValue): JsonValue =>
        typeof state === 'object' && state !== null && !Array.isArray(state)
          ? { ...state, v: 1 }
          : {}
      return {
        ...inner,
        create: (record, scope) => inner.create({ ...record, state: rebuild(record.state) }, scope),
      }
    }
    const rebuilding = await outcomes(opaqueFieldContract({ runs: columns }), 'opaque fields:')
    expect(rebuilding.failed).toHaveLength(1)
  })

  it('given a managed memory conversation store whose clock gives negative times or times that String writes in exponent form, when every conversation is listed one per page, then each page accepts the cursor the store issued and every conversation is listed once', async () => {
    for (const time of [-5, -1.5, 1e21, 1.5e-7, 0]) {
      const store = memoryConversationStore({ clock: { now: () => time } })
      for (const id of ['a', 'b', 'c'])
        await store.append(id, { runId: id, input: 'i', output: 'o' })
      const listed: string[] = []
      let cursor: string | undefined
      do {
        const page = await store.list({ limit: 1, ...(cursor && { cursor }) })
        listed.push(...page.items.map((item) => item.id))
        cursor = page.cursor
      } while (cursor !== undefined)
      expect({ time, listed }).toEqual({ time, listed: ['a', 'b', 'c'] })
    }
  })
})
