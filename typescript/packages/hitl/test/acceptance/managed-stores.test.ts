// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV2 to FR-GOV7 for runs and approvals (ADR 0017, section 5): the managed memory run and
// approval stores pass the lifecycle contracts and the opaque-field contract, the plain stores
// still pass the existing contracts, and the approval store's JSON form carries tenants, labels
// and times while a JSON form written before M14 still loads.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Clock, JsonValue, SerializedRunState } from '@lugos/core'
import { memoryConversationStore } from '@lugos/testing'
import {
  approvalStoreContract,
  approvalStoreLifecycleContract,
  type ContractCase,
  conversationStoreContract,
  opaqueFieldContract,
  runStoreContract,
  runStoreLifecycleContract,
} from '@lugos/testing/contracts'
import { describe, expect, it } from 'vitest'
import {
  type MemoryApprovalStoreJSON,
  memoryApprovalStore,
  memoryRunStore,
} from '../../src/index.ts'

/** The names of the cases that start with `prefix`, and of those among them that fail. */
async function outcomes(cases: readonly ContractCase[], prefix = '') {
  const named = cases.filter((c) => c.name.startsWith(prefix))
  const failed: string[] = []
  for (const { name, run } of named) await run().catch(() => failed.push(name))
  return { count: named.length, failed }
}

const lifecycle = () => [
  runStoreLifecycleContract((clock) => memoryRunStore({ clock })),
  approvalStoreLifecycleContract((clock) => memoryApprovalStore({ clock })),
]

const runState = (runId: string): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'assistant',
  messages: [],
  step: 1,
  usage: { inputTokens: 0, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})

async function capability(prefix: string) {
  for (const cases of lifecycle()) {
    const { count, failed } = await outcomes(cases, prefix)
    expect(count).toBeGreaterThan(0)
    expect(failed).toEqual([])
  }
}

describe('the managed memory run and approval stores', () => {
  it("FR-GOV2: given memoryRunStore and memoryApprovalStore with a clock, when delete is called on a unit, again, and on a leased running run, then the delete cases of their lifecycle contracts pass: ok then missing, nothing of the unit read by load, get, loadRun, forRun, pendingFor or list, the others unchanged, the holder's write lost and acquire missing", async () => {
    await capability('delete:')
  })

  it('FR-GOV3: given the managed memory stores and a clock the cases move, when prune runs with before, status and limit, then the prune cases pass: ended runs by default and interrupted ones on request, never running ones; approval units with a stored run and no pending request answerable after the cut; at most limit per call; nothing the second time', async () => {
    await capability('prune:')
  })

  it('FR-GOV4: given 25 records at distinct and equal times, 10 labelled subject u1, runs in all three statuses, when list is paged, filtered, written during a traversal and given invalid queries, then the list cases pass and the invalid queries reject with LugosConfigError', async () => {
    await capability('list')
    const store = memoryRunStore({ clock: { now: () => 0 } })
    await expect(store.list({ limit: 0 })).rejects.toMatchObject({ code: 'config_invalid' })
  })

  it('FR-GOV5: given one managed memory store of each kind and the scopes A, B, none and the empty tenant, when the same ids are written under each, then the isolation cases pass and the empty tenant rejects with LugosConfigError', async () => {
    await capability('isolation:')
    const approvals = memoryApprovalStore({ clock: { now: () => 0 } })
    await expect(approvals.forRun('r', { tenant: '' })).rejects.toMatchObject({
      code: 'config_invalid',
    })
  })

  it('FR-GOV6: given opaqueFieldContract and the memory run and approval stores with JsonValue slots, when the contract runs, then any JSON object or string in the state slot and an array in the ask slot read back deep-equal', async () => {
    const clock: Clock = { now: () => 0 }
    const cases = opaqueFieldContract({
      runs: () => memoryRunStore<JsonValue>({ clock }),
      approvals: () => memoryApprovalStore<JsonValue, JsonValue>({ clock }),
    })
    expect(await outcomes(cases)).toEqual({ count: 2, failed: [] })
  })

  it('FR-GOV7: given the memory stores with and without a clock, a JSON form written at badfabc and a store holding two tenants, when the existing contracts run, the fixture loads and the two-tenant store goes through JSON, then every existing case passes, the fixture loads as unscoped records with no labels and updatedAt 0, and the reloaded store keeps each tenant apart', async () => {
    const clock: Clock = { now: () => 7 }
    for (const cases of [
      runStoreContract(() => memoryRunStore()),
      runStoreContract(() => memoryRunStore({ clock })),
      approvalStoreContract(() => memoryApprovalStore()),
      approvalStoreContract(() => memoryApprovalStore({ clock })),
      conversationStoreContract(() => memoryConversationStore()),
      conversationStoreContract(() => memoryConversationStore({ clock })),
    ]) {
      expect((await outcomes(cases)).failed).toEqual([])
    }

    const old: MemoryApprovalStoreJSON = JSON.parse(
      readFileSync(join(import.meta.dirname, '../fixtures/approval-store-badfabc.json'), 'utf8'),
    )
    const loaded = memoryApprovalStore.fromJSON(old, { clock })
    expect(await loaded.list({ limit: 10 })).toEqual({
      items: [{ id: 'run-1', updatedAt: 0, labels: {} }],
    })
    expect((await loaded.forRun('run-1')).map((r) => r.requestId).sort()).toEqual([
      'req-1',
      'req-2',
    ])
    const { runId: _, ...stored } = old.runs[0] ?? { runId: '' }
    expect(await loaded.loadRun('run-1')).toEqual(stored)
    expect(await memoryApprovalStore.fromJSON(old).get('req-1')).toEqual(old.records[0])

    const store = memoryApprovalStore({ clock })
    const state = old.runs[0]?.state
    const record = old.records[0]
    if (state === undefined || record === undefined) throw new Error('empty fixture')
    for (const tenant of ['A', 'B']) {
      await store.saveRun(
        'run-1',
        { ...state, agent: tenant },
        { tenant, labels: { subject: tenant } },
      )
      await store.put({ ...record, requestId: 'req-1', input: tenant }, { tenant })
    }
    const read = async (s: typeof store, tenant?: string) => {
      const scope = tenant === undefined ? undefined : { tenant }
      return [
        await s.loadRun('run-1', scope),
        await s.get('req-1', scope),
        await s.list({ limit: 10 }, scope),
      ]
    }
    const reloaded = memoryApprovalStore.fromJSON(JSON.parse(JSON.stringify(store.toJSON())), {
      clock,
    })
    for (const tenant of ['A', 'B', undefined]) {
      expect(await read(reloaded, tenant)).toEqual(await read(store, tenant))
    }
    expect((await read(reloaded, 'A'))[2]).toEqual({
      items: [{ id: 'run-1', updatedAt: 7, labels: { subject: 'A' } }],
    })
    expect(await reloaded.get('req-1')).toBeUndefined()
  })

  it('given a managed memory approval store, when its prune is called detached from the store, then it deletes what it would as a method', async () => {
    const store = memoryApprovalStore({ clock: { now: () => 100 } })
    await store.saveRun('run-1', runState('run-1'))
    const { prune } = store
    await expect(prune({ before: 200 })).resolves.toEqual({ deleted: ['run-1'] })
    expect(await store.loadRun('run-1')).toBeUndefined()
  })

  it('given managed memory stores whose clock gives negative times or times that String writes in exponent form, when every unit is listed one per page, then each page accepts the cursor the store issued and every unit is listed once', async () => {
    for (const time of [-5, -1.5, 1e21, 1.5e-7, 0]) {
      const clock = { now: () => time }
      const runs = memoryRunStore({ clock })
      const approvals = memoryApprovalStore({ clock })
      for (const id of ['a', 'b', 'c']) {
        const state = runState(id)
        await runs.create({ runId: id, state, status: 'ended', version: 0, journal: [] })
        await approvals.saveRun(id, state)
      }
      for (const store of [runs, approvals]) {
        const listed: string[] = []
        let cursor: string | undefined
        do {
          const page = await store.list({ limit: 1, ...(cursor && { cursor }) })
          listed.push(...page.items.map((item) => item.id))
          cursor = page.cursor
        } while (cursor !== undefined)
        expect({ time, listed }).toEqual({ time, listed: ['a', 'b', 'c'] })
      }
    }
  })
})
