// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-GOV9 to FR-GOV12, FR-GOV24 and FR-GOV29's rejections (ADR 0017, sections 2 to 4 and 6):
// the managed store types, scoped views, `forget`, audited stores and the deletion order.
import {
  type ApprovalStore,
  type Clock,
  type ConversationStore,
  type JsonValue,
  LugosConfigError,
  type RunStore,
  type SerializedRunState,
} from '@lugos/core'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'
import { fixedClock, memoryConversationStore, seededRandom } from '@lugos/testing'
import {
  approvalStoreContract,
  approvalStoreLifecycleContract,
  conversationStoreContract,
  conversationStoreLifecycleContract,
  runStoreContract,
  runStoreLifecycleContract,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  type AuditEntry,
  audited,
  encrypted,
  forget,
  type KeyRing,
  type Lifecycle,
  type ManagedApprovalStore,
  type ManagedConversationStore,
  type ManagedRunStore,
  type Scope,
  scoped,
} from '../../src/index.ts'
import {
  approvedRun,
  callTurn,
  collect,
  DAY,
  interruptsIn,
  LEASE_MS,
  movableClock,
  scripted,
  writeTool,
} from '../support/runs.ts'

const state = (runId: string, agent: string): SerializedRunState => ({
  version: 1,
  runId,
  agent,
  messages: [{ role: 'user', content: [{ type: 'text', text: agent }] }],
  step: 1,
  usage: { inputTokens: 1, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})

/** A fresh memory store of each kind over `clock`. */
const memoryStores = (clock: Clock) => ({
  runs: memoryRunStore({ clock }),
  approvals: memoryApprovalStore({ clock }),
  conversations: memoryConversationStore({ clock }),
})

/** Every summary of `store` under `scope`, with `labels` when given. */
async function listed(store: Lifecycle, scope?: Scope, labels?: Record<string, string>) {
  return (await store.list({ limit: 1_000, ...(labels && { labels }) }, scope)).items
}

describe('managed store types, scoped views and forget', () => {
  it('FR-GOV9: given type tests in @lugos/governance, when they compile, then the memory stores are managed stores and core stores, each managed type fits its lifecycle contract, and a view refuses a scope argument and is refused by scoped', () => {
    const clock = fixedClock(0)
    const { runs, approvals, conversations } = memoryStores(clock)
    expectTypeOf(runs).toExtend<ManagedRunStore>()
    expectTypeOf(runs).toExtend<RunStore>()
    expectTypeOf(approvals).toExtend<ManagedApprovalStore>()
    expectTypeOf(approvals).toExtend<ApprovalStore>()
    expectTypeOf(conversations).toExtend<ManagedConversationStore>()
    expectTypeOf(conversations).toExtend<ConversationStore>()
    const managedRuns = (): ManagedRunStore => runs
    const managedApprovals = (): ManagedApprovalStore => approvals
    const managedConversations = (): ManagedConversationStore => conversations
    expect(runStoreLifecycleContract(managedRuns).length).toBeGreaterThan(0)
    expect(approvalStoreLifecycleContract(managedApprovals).length).toBeGreaterThan(0)
    expect(conversationStoreLifecycleContract(managedConversations).length).toBeGreaterThan(0)

    const keys: KeyRing = {
      current: () => Promise.reject(new Error('unused')),
      byId: () => undefined,
    }
    expectTypeOf(
      encrypted(memoryRunStore<JsonValue>({ clock }), { keys }),
    ).toEqualTypeOf<ManagedRunStore>()
    expectTypeOf(
      encrypted(memoryApprovalStore<JsonValue, JsonValue>({ clock }), { keys }),
    ).toEqualTypeOf<ManagedApprovalStore>()

    const view = scoped(runs, { tenant: 'A' })
    expectTypeOf(view).toExtend<RunStore>()
    const misuse = [
      // @ts-expect-error a view has no kind: it cannot be encrypted
      () => encrypted(view, { keys }),
      // @ts-expect-error a view is bound to its scope: it takes none
      () => view.load('r', { tenant: 'B' }),
      // @ts-expect-error a view has no kind: it cannot be scoped again
      () => scoped(view, { tenant: 'B' }),
      // @ts-expect-error a view of approvals has no kind either
      () => scoped(scoped(approvals, {}), { tenant: 'B' }),
    ]
    expect(misuse).toHaveLength(4)
  })

  it('FR-GOV10: given scoped views of tenant A with labels subject u1 over a memory store of each kind, and 200 seeded interleavings over views of A, B, C and the unscoped store, when the store contracts run against the views, a durable run with an approval goes through them, and the interleavings run, then every case passes, the run, its approvals and its exchange are in tenant A with the labels, and each tenant matches its own model', async () => {
    const scope = { tenant: 'A', labels: { subject: 'u1' } }
    const clock = fixedClock(0)
    for (const { name, run } of [
      ...runStoreContract(() => scoped(memoryRunStore({ clock }), scope)),
      ...approvalStoreContract(() => scoped(memoryApprovalStore({ clock }), scope)),
      ...conversationStoreContract(() => scoped(memoryConversationStore({ clock }), scope)),
    ]) {
      await run().catch((error: unknown) => expect.fail(`${name}: ${String(error)}`))
    }

    const backing = memoryStores(movableClock(1_000))
    const { runId, result } = await approvedRun({
      runs: scoped(backing.runs, scope),
      approvals: scoped(backing.approvals, scope),
      conversations: scoped(backing.conversations, scope),
      clock: movableClock(1_000),
      prefix: 'run-',
      conversationId: 'c1',
    })
    expect(result.stopReason).toBe('end')
    for (const store of [backing.runs, backing.approvals]) {
      expect(await listed(store, { tenant: 'A' })).toMatchObject([
        { id: runId, labels: scope.labels },
      ])
      expect(await listed(store)).toEqual([])
    }
    expect(await listed(backing.conversations, { tenant: 'A' })).toMatchObject([
      { id: 'c1', labels: scope.labels },
    ])
    expect(await backing.conversations.load('c1', { last: 10 })).toEqual([])

    await interleavings()
  })

  it('FR-GOV11: given views of subjects u1 and u2 in tenant A and of u1 in tenant B, each with a durable run, its approval and an exchange, and stores that record their deletes, when forget runs for u1 in A, then with empty labels, then every record of u1 in A is gone, runs first, the ids are returned per kind, the others are unchanged, and empty labels reject and delete nothing', async () => {
    const clock = movableClock(1_000)
    const order: string[] = []
    const backing = memoryStores(clock)
    const stores = {
      runs: { ...backing.runs, delete: recorded('run', backing.runs, order) },
      approvals: { ...backing.approvals, delete: recorded('approval', backing.approvals, order) },
      conversations: {
        ...backing.conversations,
        delete: recorded('conversation', backing.conversations, order),
      },
    }
    const subjects = [
      { tenant: 'A', subject: 'u1' },
      { tenant: 'A', subject: 'u2' },
      { tenant: 'B', subject: 'u1' },
    ]
    const runIds: string[] = []
    for (const [index, { tenant, subject }] of subjects.entries()) {
      const scope = { tenant, labels: { subject } }
      const { runId } = await approvedRun({
        runs: scoped(stores.runs, scope),
        approvals: scoped(stores.approvals, scope),
        conversations: scoped(stores.conversations, scope),
        clock,
        prefix: `run${index}-`,
        conversationId: `c-${subject}`,
      })
      runIds.push(runId)
    }
    const others = () =>
      Promise.all(
        [
          { tenant: 'A', labels: { subject: 'u2' } },
          { tenant: 'B', labels: { subject: 'u1' } },
        ].flatMap(({ tenant, labels }) =>
          [stores.runs, stores.approvals, stores.conversations].map((store) =>
            listed(store, { tenant }, labels),
          ),
        ),
      )
    const before = await others()

    const forgotten = await forget(stores, { labels: { subject: 'u1' }, scope: { tenant: 'A' } })

    expect(forgotten).toEqual({
      runs: [runIds[0]],
      approvals: [runIds[0]],
      conversations: ['c-u1'],
    })
    expect(order).toEqual(['run', 'approval', 'conversation'])
    for (const store of [stores.runs, stores.approvals, stores.conversations]) {
      expect(await listed(store, { tenant: 'A' }, { subject: 'u1' })).toEqual([])
    }
    expect(await stores.runs.load(String(runIds[0]), { tenant: 'A' })).toBeUndefined()
    expect(await others()).toEqual(before)

    await expect(forget(stores, { labels: {}, scope: { tenant: 'A' } })).rejects.toThrow(
      LugosConfigError,
    )
    await expect(forget(stores, { labels: {} })).rejects.toThrow(LugosConfigError)
    expect(order).toEqual(['run', 'approval', 'conversation'])
    expect(await others()).toEqual(before)
  })

  it('FR-GOV12: given audited stores of each kind under a view of tenant A, with a recording sink and then a rejecting one, when delete, prune and every other method are called, then the sink receives store.deleted ok then missing and store.pruned with its count and before, nothing else, each method returns what the store returns, and a rejecting sink makes delete reject with audit_failed after the deletion', async () => {
    const clock = fixedClock(500)
    const entries: AuditEntry[] = []
    const options = { sink: (entry: AuditEntry) => void entries.push(entry), clock, actor: 'ops' }
    const backing = memoryStores(fixedClock(100))
    const A = { tenant: 'A' }
    const runs = scoped(audited(backing.runs, options), A)
    const approvals = scoped(audited(backing.approvals, options), A)
    const conversations = scoped(audited(backing.conversations, options), A)

    for (const id of ['x', 'y']) {
      expect(
        await runs.create({
          runId: id,
          state: state(id, id),
          status: 'ended',
          version: 0,
          journal: [],
        }),
      ).toEqual({ kind: 'ok' })
      await approvals.saveRun(id, state(id, id))
      await conversations.append(id, { runId: id, input: id, output: id })
    }
    expect(await runs.load('y')).toEqual(await backing.runs.load('y', A))
    expect(await approvals.loadRun('y')).toEqual(await backing.approvals.loadRun('y', A))
    expect(await approvals.forRun('y')).toEqual([])
    expect(await approvals.pendingFor({})).toEqual([])
    expect(await conversations.load('y', { last: 5 })).toEqual(
      await backing.conversations.load('y', { last: 5 }, A),
    )
    expect(await runs.list({ limit: 10 })).toEqual(await backing.runs.list({ limit: 10 }, A))
    expect(entries).toEqual([])

    for (const [store, view] of [
      ['run', runs],
      ['approval', approvals],
      ['conversation', conversations],
    ] as const) {
      entries.length = 0
      expect(await view.delete('x')).toEqual({ kind: 'ok' })
      expect(await view.delete('x')).toEqual({ kind: 'missing' })
      expect(await view.prune({ before: 200 })).toEqual({ deleted: ['y'] })
      const who = { at: 500, actor: 'ops', tenant: 'A', store }
      expect(entries).toEqual([
        { type: 'store.deleted', ...who, id: 'x', outcome: 'ok' },
        { type: 'store.deleted', ...who, id: 'x', outcome: 'missing' },
        { type: 'store.pruned', ...who, count: 1, before: 200 },
      ])
    }

    // An unscoped call touches the unscoped partition: its entry names no tenant, even when the
    // wrapper's options name one.
    entries.length = 0
    const acme = audited(backing.runs, { ...options, tenant: 'acme' })
    expect(await acme.delete('x')).toEqual({ kind: 'missing' })
    await acme.prune({ before: 200 })
    expect(entries.map((entry) => 'tenant' in entry)).toEqual([false, false])
    entries.length = 0
    await acme.delete('x', A)
    expect(entries.map((entry) => entry.tenant)).toEqual(['A'])

    const outage = new Error('sink down')
    const failing = scoped(
      audited(backing.runs, { ...options, sink: () => Promise.reject(outage) }),
      A,
    )
    await failing.create({
      runId: 'z',
      state: state('z', 'z'),
      status: 'ended',
      version: 0,
      journal: [],
    })
    const refused = await failing.delete('z').catch((error: unknown) => error)
    expect(refused).toMatchObject({ name: 'LugosError', code: 'audit_failed', cause: outage })
    expect(await backing.runs.load('z', A)).toBeUndefined()
  })

  it("FR-GOV24: given a durable and a non-durable desk over managed memory stores, each with an interrupted run whose requests are answered, one approved and one expired, when (a) the documented sweep runs, (b) forget runs by the runs' labels, (c) the approval store alone is pruned, then after (a) and (b) resumeOptions answers missing, never unrecorded, and the durable desk's record rejects and writes nothing; after (c) the durable run is intact and ready", async () => {
    const before = 10_000
    const A = { tenant: 'A' }

    const swept = await deskWorld()
    const pruned = await swept.stores.runs.prune({ before, status: ['interrupted'] }, A)
    expect(pruned.deleted).toEqual([swept.durableRun])
    for (const id of pruned.deleted) await swept.stores.approvals.delete(id, A)
    expect((await swept.stores.approvals.prune({ before }, A)).deleted).toEqual([swept.plainRun])
    await swept.stores.conversations.prune({ before }, A)

    const forgotten = await deskWorld()
    await forget(forgotten.stores, { labels: { subject: 'u1' }, scope: A })

    for (const world of [swept, forgotten]) {
      for (const [desk, runId] of [
        [world.durable, world.durableRun],
        [world.plain, world.plainRun],
      ] as const) {
        expect(await desk.resumeOptions(runId)).toEqual({ ready: false, reason: 'missing' })
      }
      await expect(
        world.durable.record(world.durableAsked, { assignees: ['ana'], ttlMs: DAY }),
      ).rejects.toThrow(LugosConfigError)
      for (const store of [world.stores.runs, world.stores.approvals]) {
        expect(await listed(store, A)).toEqual([])
      }
    }

    const approvalsOnly = await deskWorld()
    await approvalsOnly.stores.approvals.prune({ before }, A)
    expect(await approvalsOnly.stores.approvals.forRun(approvalsOnly.durableRun, A)).toHaveLength(2)
    expect(await approvalsOnly.stores.runs.load(approvalsOnly.durableRun, A)).toMatchObject({
      status: 'interrupted',
    })
    expect(await approvalsOnly.durable.resumeOptions(approvalsOnly.durableRun)).toMatchObject({
      ready: true,
    })
  })

  it('FR-GOV29: given the memory stores, the audited and encrypted wrappers and forget, when prune is called with no before, NaN or Infinity, and forget with empty labels, then each rejects with LugosConfigError and deletes nothing', async () => {
    const entries: AuditEntry[] = []
    const options = { sink: (entry: AuditEntry) => void entries.push(entry), clock: fixedClock(0) }
    const unusedKeys: KeyRing = {
      current: () => Promise.reject(new Error('unused')),
      byId: () => undefined,
    }
    const plain = memoryStores(fixedClock(0))
    const stores = [
      plain.runs,
      plain.approvals,
      plain.conversations,
      audited(memoryRunStore({ clock: fixedClock(0) }), options),
      audited(memoryApprovalStore({ clock: fixedClock(0) }), options),
      audited(memoryConversationStore({ clock: fixedClock(0) }), options),
      encrypted(memoryRunStore<JsonValue>({ clock: fixedClock(0) }), { keys: unusedKeys }),
      encrypted(memoryApprovalStore<JsonValue, JsonValue>({ clock: fixedClock(0) }), {
        keys: unusedKeys,
      }),
      encrypted(memoryConversationStore({ clock: fixedClock(0) }), { keys: unusedKeys }),
    ]
    await plain.conversations.append('c', { runId: 'r', input: 'i', output: 'o' })
    for (const store of stores) {
      // @ts-expect-error before is required: lugos has no default retention period
      await expect(store.prune({})).rejects.toThrow(LugosConfigError)
      await expect(store.prune({ before: Number.NaN })).rejects.toThrow(LugosConfigError)
      await expect(store.prune({ before: Number.POSITIVE_INFINITY })).rejects.toThrow(
        LugosConfigError,
      )
    }
    await expect(forget(plain, { labels: {} })).rejects.toThrow(LugosConfigError)
    expect(entries).toEqual([])
    expect(await listed(plain.conversations)).toHaveLength(1)
  })
})

/** A `delete` that records its kind in `order` before deleting. */
function recorded(kind: string, store: Lifecycle, order: string[]): Lifecycle['delete'] {
  return (id, scope) => {
    order.push(kind)
    return store.delete(id, scope)
  }
}

/**
 * Managed memory stores with two interrupted runs of subject u1 in tenant A, one under a durable
 * desk and one under a non-durable desk, each with two requests: one approved, one expired.
 */
async function deskWorld() {
  const clock = movableClock(1_000)
  const stores = memoryStores(clock)
  const scope = { tenant: 'A', labels: { subject: 'u1' } }
  const views = {
    runs: scoped(stores.runs, scope),
    approvals: scoped(stores.approvals, scope),
    conversations: scoped(stores.conversations, scope),
  }
  const durable = createApprovals({
    store: views.approvals,
    clock,
    runs: { store: views.runs, ids: { next: () => 'lease' }, leaseMs: LEASE_MS },
  })
  const plain = createApprovals({ store: views.approvals, clock })
  const tools = [writeTool('send'), writeTool('publish')]
  const interrupted = async (prefix: string, durableRun: boolean, desk: typeof plain) => {
    const agent = scripted(tools, [callTurn(['send', 'publish'])], clock, prefix)
    const asked = interruptsIn(
      await collect(
        agent.run('Send and publish.', {
          ...(durableRun && { durable: durable.durableRun() }),
          conversation: { store: views.conversations, id: `${prefix}c` },
        }),
      ),
    )
    expect(asked).toHaveLength(2)
    await desk.record(asked, { assignees: ['ana'], ttlMs: 1_000 })
    const answered = await desk.answer(String(asked[0]?.request.requestId), {
      actor: 'ana',
      answer: 'approved',
    })
    expect(answered.kind).toBe('ok')
    return { runId: String(asked[0]?.state.runId), asked }
  }
  const durableRun = await interrupted('d-', true, durable)
  const plainRun = await interrupted('p-', false, plain)
  clock.set(5_000)
  return {
    stores,
    durable,
    plain,
    durableRun: durableRun.runId,
    durableAsked: durableRun.asked,
    plainRun: plainRun.runId,
  }
}

type Kind = 'run' | 'approval' | 'conversation'
type Held = { at: number; marks: string[] }

/**
 * 200 seeded interleavings of writes, reads, lists, deletes and prunes over views of tenants A, B
 * and C and the unscoped store, for each kind; after each operation, every partition of the kind
 * reads exactly what its own model holds.
 */
async function interleavings() {
  const random = seededRandom(1414)
  const tenants = ['A', 'B', 'C', undefined] as const
  for (let round = 0; round < 200; round++) {
    let now = 0
    const stores = memoryStores({ now: () => now })
    const surfaces = (tenant: string | undefined) => {
      const views =
        tenant === undefined
          ? stores
          : {
              runs: scoped(stores.runs, { tenant }),
              approvals: scoped(stores.approvals, { tenant }),
              conversations: scoped(stores.conversations, { tenant }),
            }
      const record = (id: string, mark: string) => ({
        runId: id,
        state: state(id, mark),
        status: 'ended' as const,
        version: 0,
        journal: [],
      })
      return {
        run: {
          store: views.runs,
          write: async (id: string, mark: string) =>
            (await views.runs.create(record(id, mark))).kind === 'ok',
          read: async (id: string) => {
            const found = await views.runs.load(id)
            return found ? [found.state.agent] : []
          },
        },
        approval: {
          store: views.approvals,
          write: async (id: string, mark: string) => {
            await views.approvals.saveRun(id, state(id, mark))
            return true
          },
          read: async (id: string) => {
            const found = await views.approvals.loadRun(id)
            return found ? [found.state.agent] : []
          },
        },
        conversation: {
          store: views.conversations,
          write: async (id: string, mark: string) => {
            await views.conversations.append(id, { runId: mark, input: mark, output: mark })
            return true
          },
          read: async (id: string) =>
            (await views.conversations.load(id, { last: 100 })).map(({ input }) => input),
        },
      }
    }
    const models = new Map<string, Map<string, Held>>()
    const model = (kind: Kind, tenant: string | undefined) => {
      const key = `${kind}/${tenant ?? '-'}`
      const held = models.get(key) ?? new Map<string, Held>()
      models.set(key, held)
      return held
    }
    for (let step = 0; step < 15; step++) {
      now += 1
      const kind = random.pick(['run', 'approval', 'conversation'] as const)
      const tenant = random.pick(tenants)
      const surface = surfaces(tenant)[kind]
      const held = model(kind, tenant)
      const id = random.pick(['x', 'y', 'z'])
      const operation = random.pick(['write', 'write', 'read', 'list', 'delete', 'prune'] as const)
      const where = `round ${round}, step ${step}: ${operation} ${kind} ${id} in ${tenant ?? '-'}`
      if (operation === 'write') {
        const mark = `${tenant ?? '-'}:${round}:${step}`
        const wrote = await surface.write(id, mark)
        const previous = held.get(id)
        if (kind === 'run' && previous !== undefined) expect(wrote, where).toBe(false)
        else if (kind === 'conversation')
          held.set(id, { at: now, marks: [...(previous?.marks ?? []), mark] })
        else held.set(id, { at: now, marks: [mark] })
      } else if (operation === 'read') {
        expect(await surface.read(id), where).toEqual(held.get(id)?.marks ?? [])
      } else if (operation === 'delete') {
        const expected = held.delete(id) ? 'ok' : 'missing'
        expect(await surface.store.delete(id), where).toEqual({ kind: expected })
      } else if (operation === 'prune') {
        const before = random.int(0, now + 1)
        const expected = [...held].filter(([, { at }]) => at < before).map(([key]) => key)
        for (const key of expected) held.delete(key)
        const { deleted } = await surface.store.prune({ before })
        expect([...deleted].sort(), where).toEqual(expected.sort())
      }
      for (const other of tenants) {
        const seen = surfaces(other)[kind]
        const expected = model(kind, other)
        const ids = (await listed(seen.store)).map((item) => item.id)
        expect(ids.sort(), `${where}; list of ${other ?? '-'}`).toEqual([...expected.keys()].sort())
        for (const key of ['x', 'y', 'z']) {
          expect(await seen.read(key), `${where}; read of ${other ?? '-'}`).toEqual(
            expected.get(key)?.marks ?? [],
          )
        }
      }
    }
  }
}
