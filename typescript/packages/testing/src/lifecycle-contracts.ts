// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runner-agnostic contract suites for managed stores (ADR 0017, sections 3 to 5): deletion,
// pruning, listing and tenant isolation, one shared set of cases over a fixture per kind, and
// the opaque-field contract. Cases throw an Error naming the broken rule; they import no runner.
import type { Clock, JsonValue, RunRecord } from '@lugos/core'
import type { ContractCase } from './contracts.ts'
import type {
  LifecycleShape,
  ListQueryShape,
  ManagedApprovalStoreShape,
  ManagedConversationStoreShape,
  ManagedRunStoreShape,
  ScopeShape,
  SummaryShape,
} from './managed.ts'
import { canonical, expectSame, request, runState } from './store-contracts.ts'

/** How the shared cases write and read one unit of a store kind. */
type Fixture<Store> = {
  /** Writes unit `id`, holding `mark`, through every write method; `variant` picks a status. */
  write(store: Store, id: string, mark: string, scope?: ScopeShape, variant?: number): Promise<void>
  /** Reads unit `id` through every read method. */
  read(store: Store, id: string, scope?: ScopeShape): Promise<unknown>
  /** Claims unit `id` (`acquire`, `claimRun`) and returns the outcome's kind. */
  claim?(store: Store, id: string, scope?: ScopeShape): Promise<string>
  /** The status of each `variant`, for run stores. */
  statuses?: readonly RunRecord['status'][]
}

const A = { tenant: 'A' }
const B = { tenant: 'B' }
const FAR = 1e12

function ok(what: string, kind: string): void {
  if (kind !== 'ok') throw new Error(`${what} gave ${kind}, not ok`)
}

async function rejects(what: string, call: () => Promise<unknown>): Promise<void> {
  const resolved = await call()
    .then(() => true)
    .catch(() => false)
  if (resolved) throw new Error(`${what} resolved instead of rejecting`)
}

/** Calls the method `key` of `target`, which must reject; then a value any fixture step takes. */
async function refused(target: object, key: string | symbol, ...args: unknown[]) {
  await rejects(String(key), async () => Reflect.apply(Reflect.get(target, key), target, args))
  return Object.assign([], { kind: 'ok' })
}

/** A store built with a clock the case moves with `at`. */
async function fresh<Store>(make: (clock: Clock) => Store | Promise<Store>) {
  let time = 0
  const store = await make({ now: () => time })
  return { store, at: (next: number) => (time = next) }
}

/** Every summary of a scope, page after page. */
async function listAll(store: LifecycleShape, scope?: ScopeShape): Promise<SummaryShape[]> {
  const items: SummaryShape[] = []
  let cursor: string | undefined
  do {
    const page = await store.list({ limit: 1_000, ...(cursor && { cursor }) }, scope)
    items.push(...page.items)
    cursor = page.cursor
  } while (cursor !== undefined)
  return items
}

const ids = async (store: LifecycleShape, scope?: ScopeShape) =>
  (await listAll(store, scope)).map((item) => item.id)
const sorted = (values: readonly string[]) => [...values].sort()

/** The shared cases of the three lifecycle contracts. */
function lifecycleCases<Store extends LifecycleShape>(
  make: (clock: Clock) => Store | Promise<Store>,
  fixture: Fixture<Store>,
): ContractCase[] {
  /** 25 units at distinct and equal times, 10 labelled `subject: u1`; their summaries in order. */
  async function twentyFive() {
    const { store, at } = await fresh(make)
    const expected: SummaryShape[] = []
    for (let index = 0; index < 25; index++) {
      const id = `r${String(24 - index).padStart(2, '0')}`
      const updatedAt = at(100 + 10 * Math.floor(index / 3))
      const labels = index % 5 < 2 ? { subject: 'u1' } : {}
      await fixture.write(store, id, id, { labels }, index)
      const status = fixture.statuses?.[index % fixture.statuses.length]
      expected.push({ id, updatedAt, labels, ...(status && { status }) })
    }
    expected.sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1))
    return { store, at, expected }
  }
  const idsOf = (items: readonly SummaryShape[]) => items.map((item) => item.id)

  return [
    {
      name: 'delete: gives ok, then missing; no method reads or lists the deleted unit, and the others are unchanged',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        await fixture.write(store, 'a', 'a')
        await fixture.write(store, 'b', 'b')
        const absent = await fixture.read(store, 'never-written')
        const other = await fixture.read(store, 'b')
        expectSame('delete', await store.delete('a'), { kind: 'ok' })
        expectSame('second delete', await store.delete('a'), { kind: 'missing' })
        expectSame('reads of the deleted unit', await fixture.read(store, 'a'), absent)
        expectSame('reads of the other unit', await fixture.read(store, 'b'), other)
        expectSame('listed ids', await ids(store), ['b'])
      },
    },
    {
      name: 'prune: deletes the units last written before `before` and returns their ids; a second identical prune deletes nothing',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        await fixture.write(store, 'a', 'a')
        await fixture.write(store, 'b', 'b')
        at(300)
        await fixture.write(store, 'c', 'c')
        const { deleted } = await store.prune({ before: 200 })
        expectSame('deleted ids', sorted(deleted), ['a', 'b'])
        expectSame('ids left', await ids(store), ['c'])
        expectSame('second prune', await store.prune({ before: 200 }), { deleted: [] })
      },
    },
    {
      name: 'prune: `limit` bounds the units one prune deletes',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        for (const id of ['a', 'b', 'c']) await fixture.write(store, id, id)
        const deleted: string[] = []
        for (let call = 0; call < 3; call++) {
          const page = await store.prune({ before: 200, limit: 1 })
          if (page.deleted.length !== 1)
            throw new Error(`prune with limit 1 deleted ${page.deleted}`)
          deleted.push(...page.deleted)
        }
        expectSame('deleted ids', sorted(deleted), ['a', 'b', 'c'])
        expectSame('fourth prune', await store.prune({ before: 200, limit: 1 }), { deleted: [] })
      },
    },
    {
      name: 'list: pages hold `limit` summaries ordered by (updatedAt, id), each unit once, the last page without a cursor, and each summary only id, updatedAt, labels and a run status',
      async run() {
        const { store, expected } = await twentyFive()
        const pages: (readonly SummaryShape[])[] = []
        let cursor: string | undefined
        do {
          const page = await store.list({ limit: 7, ...(cursor && { cursor }) })
          pages.push(page.items)
          cursor = page.cursor
        } while (cursor !== undefined && pages.length < 10)
        expectSame(
          'page sizes',
          pages.map((page) => page.length),
          [7, 7, 7, 4],
        )
        expectSame('summaries', pages.flat(), expected)
        for (const item of pages.flat()) {
          const keys = ['id', 'labels', 'updatedAt', ...(fixture.statuses ? ['status'] : [])]
          expectSame(`keys of ${item.id}`, Object.keys(item).sort(), keys.sort())
        }
      },
    },
    {
      name: 'list: each filter (labels, updatedBefore, updatedAfter, a run status) returns exactly the matching units',
      async run() {
        const { store, expected } = await twentyFive()
        type Filter = [Omit<ListQueryShape, 'limit'>, (item: SummaryShape) => boolean]
        const filters: Filter[] = [
          [{ labels: { subject: 'u1' } }, (item) => item.labels.subject === 'u1'],
          [{ updatedBefore: 130 }, (item) => item.updatedAt < 130],
          [{ updatedAfter: 130 }, (item) => item.updatedAt >= 130],
        ]
        if (fixture.statuses) {
          filters.push([{ status: ['interrupted'] }, (item) => item.status === 'interrupted'])
          filters.push([{ status: ['ended', 'running'] }, (item) => item.status !== 'interrupted'])
        }
        for (const [filter, keep] of filters) {
          const page = await store.list({ limit: 1_000, ...filter })
          expectSame(
            `ids for ${canonical(filter)}`,
            idsOf(page.items),
            idsOf(expected.filter(keep)),
          )
        }
      },
    },
    {
      name: 'list: a unit written during a traversal is returned at least once, and every other exactly once',
      async run() {
        const { store, at, expected } = await twentyFive()
        const first = await store.list({ limit: 7 })
        at(1_000)
        await fixture.write(store, 'new', 'new')
        const seen = [...idsOf(first.items)]
        let cursor = first.cursor
        while (cursor !== undefined && seen.length < 100) {
          const page = await store.list({ limit: 7, cursor })
          seen.push(...idsOf(page.items))
          cursor = page.cursor
        }
        const others = seen.filter((id) => id !== 'new')
        expectSame('every other unit once', sorted(others), sorted(idsOf(expected)))
        if (!seen.includes('new'))
          throw new Error('the unit written during the traversal is missing')
      },
    },
    {
      name: 'list and prune: an invalid limit, cursor or time rejects and changes nothing',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        await fixture.write(store, 'a', 'a')
        const lists = [
          { limit: 0 },
          { limit: 1_001 },
          { limit: 1.5 },
          { limit: 7, cursor: 'forged' },
          { limit: 7, updatedBefore: Number.NaN },
          { limit: 7, updatedAfter: Number.POSITIVE_INFINITY },
        ]
        for (const query of lists)
          await rejects(`list(${canonical(query)})`, () => store.list(query))
        const prunes = [
          { before: 200, limit: 0 },
          { before: Number.NaN },
          { before: Number.POSITIVE_INFINITY },
        ]
        for (const query of prunes)
          await rejects(`prune(${canonical(query)})`, () => store.prune(query))
        expectSame('ids after the invalid queries', await ids(store), ['a'])
      },
    },
    {
      name: 'isolation: the same id under tenants A, B and none names three units, and every read under one tenant returns only its own',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        const absent = await fixture.read(store, 'never-written')
        const snapshots = new Map<string, unknown>()
        for (const [name, scope] of [
          ['B', B],
          ['A', A],
          ['none', undefined],
        ] as const) {
          await fixture.write(store, 'x', name, scope)
          snapshots.set(name, await fixture.read(store, 'x', scope))
        }
        await fixture.write(store, 'only-a', 'A', A)
        expectSame('x under B', await fixture.read(store, 'x', B), snapshots.get('B'))
        expectSame('x under A', await fixture.read(store, 'x', A), snapshots.get('A'))
        expectSame('x unscoped', await fixture.read(store, 'x'), snapshots.get('none'))
        expectSame('only-a under B', await fixture.read(store, 'only-a', B), absent)
        expectSame('only-a unscoped', await fixture.read(store, 'only-a'), absent)
        const claimed = await fixture.claim?.(store, 'only-a', B)
        if (claimed !== undefined) expectSame('a claim of only-a under B', claimed, 'missing')
      },
    },
    {
      name: 'isolation: list, prune and delete under tenant A see and change only its units, and an unscoped list returns only the unscoped units',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        for (const [id, scope] of [
          ['a1', A],
          ['b1', B],
          ['n1', undefined],
        ] as const) {
          await fixture.write(store, id, id, scope)
          await fixture.write(store, 'p', id, scope)
        }
        const reads = async () =>
          canonical([
            await fixture.read(store, 'b1', B),
            await fixture.read(store, 'p', B),
            await fixture.read(store, 'n1'),
            await fixture.read(store, 'p'),
          ])
        const others = await reads()
        expectSame('ids under A', await ids(store, A), ['a1', 'p'])
        expectSame('unscoped ids', await ids(store), ['n1', 'p'])
        expectSame("delete of B's unit under A", await store.delete('b1', A), { kind: 'missing' })
        // A delete that drops the tenant removes the unscoped `p` instead of A's.
        expectSame("delete of A's p", await store.delete('p', A), { kind: 'ok' })
        expectSame('ids under A after the delete', await ids(store, A), ['a1'])
        expectSame('units of B and unscoped after the delete', await reads(), others)
        await fixture.write(store, 'p', 'a1', A)
        expectSame('prune under A', sorted((await store.prune({ before: 200 }, A)).deleted), [
          'a1',
          'p',
        ])
        expectSame('ids of B', await ids(store, B), ['b1', 'p'])
        expectSame('units of B and unscoped', await reads(), others)
      },
    },
    {
      name: 'isolation: the empty tenant rejects',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        const empty = { tenant: '' }
        // Every method alone: each call must reject, and a rejected one lets the sequence go on.
        const alone = new Proxy(store, { get: (target, key) => refused.bind(null, target, key) })
        await fixture.write(alone, 'a', 'a', empty)
        await fixture.read(alone, 'a', empty)
        await alone.list({ limit: 1 }, empty)
        await alone.prune({ before: 200 }, empty)
        await alone.delete('a', empty)
      },
    },
  ]
}

const RUN_STATUSES = ['ended', 'interrupted', 'running'] as const

const runFixture: Fixture<ManagedRunStoreShape> = {
  statuses: RUN_STATUSES,
  async write(store, id, mark, scope, variant = 0) {
    const state = { ...runState(id, 1), agent: mark }
    const record = { runId: id, state, status: 'interrupted', version: 0, journal: [] } as const
    ok(`create(${id})`, (await store.create(record, scope)).kind)
    ok(
      `acquire(${id})`,
      (await store.acquire(id, 0, { owner: 'o', expiresAt: FAR }, 0, scope)).kind,
    )
    const status = RUN_STATUSES[variant % 3] ?? 'ended'
    const update = {
      status,
      state,
      entry: { key: 'k', outcome: { type: 'returned', value: mark } },
      expiresAt: status === 'running' ? FAR : null,
      ...(status === 'ended' && { end: { stopReason: 'end' as const, output: mark } }),
    } as const
    ok(`write(${id})`, (await store.write(id, { owner: 'o', version: 1 }, update, scope)).kind)
  },
  read: (store, id, scope) => store.load(id, scope),
  claim: async (store, id, scope) =>
    (await store.acquire(id, 0, { owner: 'q', expiresAt: 1 }, 0, scope)).kind,
}

/**
 * The lifecycle cases of a managed run store. `makeStore(clock)` returns a fresh, empty store
 * whose `updatedAt` reads `clock`; each case calls it once and moves the clock.
 */
export function runStoreLifecycleContract(
  make: (clock: Clock) => ManagedRunStoreShape | Promise<ManagedRunStoreShape>,
): ContractCase[] {
  return [
    ...lifecycleCases(make, runFixture),
    {
      name: "delete: a run deleted under a live lease gives ok; its holder's write then gives lost, and acquire gives missing",
      async run() {
        const store = await make({ now: () => 100 })
        const lease = { owner: 'o', expiresAt: FAR }
        const record = {
          runId: 'b',
          state: runState('b', 1),
          status: 'running',
          version: 0,
          lease,
          journal: [],
        } as const
        ok('create(b)', (await store.create(record)).kind)
        expectSame('delete(b)', await store.delete('b'), { kind: 'ok' })
        const write = await store.write('b', { owner: 'o', version: 0 }, { expiresAt: FAR })
        expectSame("the holder's write", write, { kind: 'lost' })
        expectSame('acquire', await store.acquire('b', 0, lease, 200), { kind: 'missing' })
      },
    },
    {
      name: 'prune: deletes only records whose status is in `status` (default ended), never a running one',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        for (const [id, variant] of [
          ['e1', 0],
          ['i1', 1],
          ['r1', 2],
        ] as const) {
          await runFixture.write(store, id, id, undefined, variant)
        }
        at(300)
        await runFixture.write(store, 'e3', 'e3')
        expectSame('prune', await store.prune({ before: 200 }), { deleted: ['e1'] })
        const interrupted = await store.prune({ before: 200, status: ['interrupted'] })
        expectSame('prune of interrupted runs', interrupted, { deleted: ['i1'] })
        await store.prune({ before: FAR, status: ['ended', 'interrupted'] })
        expectSame('ids left', await ids(store), ['r1'])
      },
    },
  ]
}

const approvalFixture: Fixture<ManagedApprovalStoreShape> = {
  async write(store, id, mark, scope) {
    await store.saveRun(id, { ...runState(id, 1), agent: mark }, scope)
    const version = (await store.loadRun(id, scope))?.version ?? -1
    ok(`claimRun(${id})`, (await store.claimRun(id, version, scope)).kind)
    for (const suffix of ['p', 'a']) {
      const record = request({ requestId: `${id}/${suffix}`, runId: id, input: mark, expiresAt: 1 })
      ok(`put(${id}/${suffix})`, (await store.put(record, scope)).kind)
    }
    const answer = { status: 'approved', answeredBy: mark } as const
    ok(`answer(${id}/a)`, (await store.answer(`${id}/a`, 0, answer, scope)).kind)
  },
  read: async (store, id, scope) => ({
    run: await store.loadRun(id, scope),
    requests: [await store.get(`${id}/p`, scope), await store.get(`${id}/a`, scope)],
    forRun: [...(await store.forRun(id, scope))].sort((a, b) =>
      a.requestId < b.requestId ? -1 : 1,
    ),
    pending: (await store.pendingFor({}, scope)).filter((record) => record.runId === id),
  }),
  claim: async (store, id, scope) => (await store.claimRun(id, 1, scope)).kind,
}

/**
 * The lifecycle cases of a managed approval store, whose unit is a run id: its stored run and
 * every approval record of the run. `makeStore(clock)` as for `runStoreLifecycleContract`.
 */
export function approvalStoreLifecycleContract(
  make: (clock: Clock) => ManagedApprovalStoreShape | Promise<ManagedApprovalStoreShape>,
): ContractCase[] {
  return [
    ...lifecycleCases(make, approvalFixture),
    {
      name: 'prune: a unit goes only when it holds a stored run and no pending request still answerable at `before`',
      async run() {
        const { store, at } = await fresh(make)
        at(100)
        const units = [
          ['x', 'approved', 150, true],
          ['y', 'pending', 150, true],
          ['z', 'pending', 1_000, true],
          ['w', 'approved', 150, false],
        ] as const
        for (const [runId, status, expiresAt, stored] of units) {
          if (stored) await store.saveRun(runId, runState(runId, 1))
          const record = request({ requestId: `${runId}/1`, runId, status, expiresAt })
          ok(`put(${runId}/1)`, (await store.put(record)).kind)
        }
        expectSame('pruned units', sorted((await store.prune({ before: 200 })).deleted), ['x', 'y'])
        expectSame('units left', await ids(store), ['w', 'z'])
      },
    },
  ]
}

const conversationFixture: Fixture<ManagedConversationStoreShape> = {
  write: (store, id, mark, scope) =>
    store.append(id, { runId: `${id}/1`, input: mark, output: mark }, scope),
  read: (store, id, scope) => store.load(id, { last: 10 }, scope),
}

/**
 * The lifecycle cases of a managed conversation store, whose unit is a conversation.
 * `makeStore(clock)` as for `runStoreLifecycleContract`.
 */
export function conversationStoreLifecycleContract(
  make: (clock: Clock) => ManagedConversationStoreShape | Promise<ManagedConversationStoreShape>,
): ContractCase[] {
  return [
    ...lifecycleCases(make, conversationFixture),
    {
      name: 'delete: an append to a deleted conversation starts a conversation of one exchange',
      async run() {
        const store = await make({ now: () => 100 })
        await conversationFixture.write(store, 'c', 'one')
        await store.append('c', { runId: 'c/2', input: 'two', output: 'two' })
        await store.delete('c')
        const exchange = { runId: 'c/3', input: 'three', output: 'three' }
        await store.append('c', exchange)
        expectSame('load after delete and append', await store.load('c', { last: 10 }), [exchange])
      },
    },
  ]
}

/**
 * The opaque-field cases: a store whose state and ask slots are `JsonValue` keeps any JSON
 * there, an object or a string, deep-equal after a JSON round trip. An adapter that maps a state
 * to typed columns fails them, and cannot be the inner store of an encrypting wrapper.
 */
export function opaqueFieldContract(stores: {
  readonly runs?: () => ManagedRunStoreShape<JsonValue> | Promise<ManagedRunStoreShape<JsonValue>>
  readonly approvals?: () =>
    | ManagedApprovalStoreShape<JsonValue, JsonValue>
    | Promise<ManagedApprovalStoreShape<JsonValue, JsonValue>>
}): ContractCase[] {
  const values: readonly JsonValue[] = [{ v: 1, kid: 'k', iv: 'aaaa', ct: 'bbbb' }, 'sealed']
  const same = (what: string, actual: unknown, value: JsonValue) =>
    expectSame(what, actual, JSON.parse(JSON.stringify(value)))
  const { runs, approvals } = stores
  return [
    ...(runs
      ? [
          {
            name: 'opaque fields: a run store keeps any JSON in its state slot, through create, write and load',
            async run() {
              const store = await runs()
              const lease = { owner: 'o', expiresAt: FAR }
              for (const [index, state] of values.entries()) {
                const runId = `run-${index}`
                ok(
                  'create',
                  (
                    await store.create({
                      runId,
                      state,
                      status: 'running',
                      version: 0,
                      lease,
                      journal: [],
                    })
                  ).kind,
                )
                same('state after create', (await store.load(runId))?.state, state)
                const rewritten = values[1 - index] ?? null
                ok(
                  'write',
                  (
                    await store.write(
                      runId,
                      { owner: 'o', version: 0 },
                      { state: rewritten, expiresAt: FAR },
                    )
                  ).kind,
                )
                same('state after write', (await store.load(runId))?.state, rewritten)
              }
            },
          },
        ]
      : []),
    ...(approvals
      ? [
          {
            name: 'opaque fields: an approval store keeps any JSON in its state and ask slots, through saveRun, loadRun, claimRun, put, get and answer',
            async run() {
              const store = await approvals()
              const elicitation: JsonValue = ['a', 1, { b: null }]
              for (const [index, state] of values.entries()) {
                const runId = `run-${index}`
                await store.saveRun(runId, state)
                const stored = await store.loadRun(runId)
                same('state after saveRun', stored?.state, state)
                const claim = await store.claimRun(runId, stored?.version ?? -1)
                same('state after claimRun', claim.kind === 'ok' ? claim.run.state : null, state)
                const record = { ...request({ requestId: `req-${index}`, runId }), elicitation }
                ok('put', (await store.put(record)).kind)
                same(
                  'elicitation after get',
                  (await store.get(record.requestId))?.elicitation,
                  elicitation,
                )
                const answer = await store.answer(record.requestId, 0, { status: 'approved' })
                same(
                  'elicitation after answer',
                  answer.kind === 'ok' ? answer.record.elicitation : null,
                  elicitation,
                )
              }
            },
          },
        ]
      : []),
  ]
}
