// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runner-agnostic contract suites for VectorPort and ApprovalStore adapters (ADR 0004, sections
// 1, 3 and 4), ConversationStore adapters (ADR 0007, section 3; ADR 0008, section 6) and RunStore
// adapters (ADR 0008, section 1). Cases throw an Error naming the broken rule; they import no test
// runner.
import type {
  ApprovalRecord,
  ApprovalStore,
  ConversationExchange,
  ConversationStore,
  Filter,
  JournalEntry,
  RunRecord,
  RunStore,
  SerializedRunState,
  VectorPort,
  VectorRecord,
} from '@lugos/core'
import { LugosError } from '@lugos/core'
import type { ContractCase } from './contracts.ts'
import type { ListableVectorPortShape } from './vectors.ts'

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** JSON with sorted keys, so that values compare whatever the adapter's key order. */
export const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => byName(a, b)))
      : item,
  )

export function expectSame(what: string, actual: unknown, expected: unknown): void {
  if (canonical(actual) !== canonical(expected)) {
    throw new Error(`${what}: expected ${canonical(expected)}, got ${canonical(actual)}`)
  }
}

const chunk = (
  id: string,
  vector: readonly number[],
  metadata: VectorRecord['metadata'] = {},
  content = `content of ${id}`,
): VectorRecord => ({ id, documentId: id.split('#')[0] ?? id, content, metadata, vector })

async function store(port: VectorPort, records: readonly VectorRecord[]): Promise<void> {
  const documents = new Map<string, VectorRecord[]>()
  for (const record of records) {
    documents.set(record.documentId, [...(documents.get(record.documentId) ?? []), record])
  }
  for (const [documentId, chunks] of documents) {
    await port.replaceDocument({ documentId, fingerprint: `${documentId}-v1`, chunks })
  }
}

const X = [1, 0, 0]

async function ids(port: VectorPort, filter: Filter, topK = 100): Promise<string[]> {
  return (await port.query({ vector: X, topK, filter })).map((hit) => hit.id)
}

/**
 * The VectorPort contract cases. `makePort()` returns a fresh, empty port of 3-dimensional
 * vectors; each case calls it once.
 */
export function vectorPortContract(
  makePort: () => VectorPort | Promise<VectorPort>,
): ContractCase[] {
  const tenants = [
    chunk('pub-a#0', X, { status: 'published', tenant: 'a' }),
    chunk('draft-a#0', X, { status: 'draft', tenant: 'a' }),
    chunk('pub-b#0', X, { status: 'published', tenant: 'b' }),
  ]
  const filterCases: readonly [string, readonly VectorRecord[], Filter, string[]][] = [
    [
      'filter: a query returns only hits whose metadata satisfies every clause',
      tenants,
      [{ status: 'published' }, { tenant: 'a' }],
      ['pub-a#0'],
    ],
    [
      'filter: conflicting clauses on one key return nothing',
      tenants,
      [{ status: 'published' }, { status: 'draft' }],
      [],
    ],
  ]
  const cases = filterCases.map(
    ([name, records, filter, expected]): ContractCase => ({
      name,
      async run() {
        const port = await makePort()
        await store(port, records)
        expectSame(`ids for ${canonical(filter)}`, await ids(port, filter), expected)
        expectSame('ids for an empty filter', (await ids(port, [])).sort(byName), [
          'draft-a#0',
          'pub-a#0',
          'pub-b#0',
        ])
      },
    }),
  )
  return [
    ...cases,
    {
      name: 'filter: a missing key never matches, not even null, and values compare strictly',
      async run() {
        const port = await makePort()
        await store(port, [
          chunk('none#0', X),
          chunk('null#0', X, { reviewer: null }),
          chunk('rank#0', X, { rank: 1 }),
          chunk('flag#0', X, { flag: false }),
        ])
        const expected: [Filter, string[]][] = [
          [[{ reviewer: null }], ['null#0']],
          [[{ rank: '1' }], []],
          [[{ rank: 1 }], ['rank#0']],
          [[{ flag: null }], []],
          [[{ flag: false }], ['flag#0']],
          [[{ toString: null }], []],
        ]
        for (const [filter, want] of expected) {
          expectSame(`ids for ${canonical(filter)}`, await ids(port, filter), want)
        }
      },
    },
    {
      name: 'replaceDocument: the old chunks disappear and the new ones appear together',
      async run() {
        const port = await makePort()
        const old = [0, 1, 2].map((index) => chunk(`doc#${index}`, X, {}, `old ${index}`))
        await store(port, [...old, chunk('other#0', X)])
        const contents = async () =>
          (await port.query({ vector: X, topK: 100, filter: [] }))
            .filter((hit) => hit.documentId === 'doc')
            .map((hit) => hit.content)
            .sort(byName)
        const replacing = port.replaceDocument({
          documentId: 'doc',
          fingerprint: 'doc-v2',
          chunks: [chunk('doc#0', X, {}, 'new 0')],
        })
        const during = canonical(await contents())
        await replacing
        if (during !== canonical(['old 0', 'old 1', 'old 2']) && during !== canonical(['new 0'])) {
          throw new Error(`a query during replaceDocument saw ${during}, neither version`)
        }
        expectSame('contents after replaceDocument', await contents(), ['new 0'])
        expectSame('ids of the other document', (await ids(port, [])).sort(byName), [
          'doc#0',
          'other#0',
        ])
      },
    },
    {
      name: 'fingerprint: is the last one stored, and undefined for an unknown or deleted document',
      async run() {
        const port = await makePort()
        expectSame('unknown fingerprint', await port.fingerprint('doc'), undefined)
        await store(port, [chunk('doc#0', X)])
        expectSame('first fingerprint', await port.fingerprint('doc'), 'doc-v1')
        await port.replaceDocument({ documentId: 'doc', fingerprint: 'doc-v2', chunks: [] })
        expectSame('replaced fingerprint', await port.fingerprint('doc'), 'doc-v2')
        await port.deleteDocument('doc')
        expectSame('deleted fingerprint', await port.fingerprint('doc'), undefined)
      },
    },
    {
      name: 'deleteDocument: removes every chunk of the document, and only those',
      async run() {
        const port = await makePort()
        await store(port, [chunk('doc#0', X), chunk('doc#1', X), chunk('other#0', X)])
        await port.deleteDocument('doc')
        await port.deleteDocument('unknown')
        expectSame('ids after deleteDocument', await ids(port, []), ['other#0'])
      },
    },
    {
      name: 'query: returns at most topK hits, filtered first, by similarity descending, equal similarities by id',
      async run() {
        const port = await makePort()
        const published = { status: 'published' }
        const records = [
          chunk('b#0', X, published),
          chunk('c#0', [0, 1, 0], published),
          chunk('d#0', [0.6, 0.8, 0], published),
          chunk('a#0', X, published),
          chunk('z#0', X, { status: 'draft' }),
        ]
        await store(port, records)
        const hits = await port.query({ vector: X, topK: 10, filter: [published] })
        expectSame(
          'ids by similarity',
          hits.map((hit) => hit.id),
          ['a#0', 'b#0', 'd#0', 'c#0'],
        )
        for (const [index, hit] of hits.entries()) {
          const record = records.find((candidate) => candidate.id === hit.id)
          if (record === undefined) throw new Error(`unknown hit ${hit.id}`)
          const { vector: _, ...stored } = record
          const { similarity, ...fields } = hit
          expectSame(`fields of ${hit.id}`, fields, stored)
          if (index > 0 && similarity > (hits[index - 1]?.similarity ?? 0)) {
            throw new Error(`similarity increases at ${hit.id}`)
          }
        }
        expectSame('ids for topK 3', await ids(port, [published], 3), ['a#0', 'b#0', 'd#0'])
        expectSame('ids for topK 1 of drafts', await ids(port, [{ status: 'draft' }], 1), ['z#0'])
      },
    },
  ]
}

export const runState = (runId: string, step: number): SerializedRunState => ({
  version: 1,
  runId,
  agent: 'contract',
  messages: [{ role: 'user', content: [{ type: 'text', text: `step ${step}` }] }],
  step,
  usage: { inputTokens: step, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
})

export const request = (fields: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  requestId: 'req-1',
  runId: 'run-1',
  callId: 'call-1',
  toolName: 'send_email',
  input: { to: 'a@example.invalid' },
  effect: 'external',
  assignees: ['ana'],
  createdAt: 1_000,
  expiresAt: 61_000,
  status: 'pending',
  version: 0,
  ...fields,
})

/** Puts `records`, failing unless each put is accepted. */
async function putAll(store: ApprovalStore, records: readonly ApprovalRecord[]): Promise<void> {
  for (const record of records)
    expectSame(`put ${record.requestId}`, (await store.put(record)).kind, 'ok')
}

async function version(store: ApprovalStore, runId: string): Promise<number> {
  const run = await store.loadRun(runId)
  if (run === undefined) throw new Error(`loadRun(${runId}) is undefined after saveRun`)
  return run.version
}

/**
 * The ApprovalStore contract cases. `makeStore()` returns a fresh, empty store; each case calls
 * it once. Expiry is not the store's: it lists a pending record whatever its `expiresAt`.
 */
export function approvalStoreContract(
  makeStore: () => ApprovalStore | Promise<ApprovalStore>,
): ContractCase[] {
  return [
    {
      name: 'put: stores a new record, and returns conflict with the stored record for an existing requestId, without overwriting it',
      async run() {
        const store = await makeStore()
        const record = request()
        expectSame('first put', await store.put(record), { kind: 'ok', record })
        expectSame('second put', await store.put({ ...record, toolName: 'other' }), {
          kind: 'conflict',
          record,
        })
        expectSame('get', await store.get('req-1'), record)
        expectSame('get of an unknown requestId', await store.get('unknown'), undefined)
      },
    },
    {
      name: 'put: keeps the effect and the requestReason, through answer and every read, apart from the answer reason',
      async run() {
        const store = await makeStore()
        const record = request({ requestReason: 'send_email needs approval' })
        await putAll(store, [record])
        expectSame('get', await store.get('req-1'), record)
        expectSame('pendingFor', await store.pendingFor({}), [record])
        const update = {
          status: 'denied',
          answeredBy: 'ana',
          answeredAt: 2_000,
          reason: 'Not today.',
        } as const
        const answered = { ...record, ...update, version: 1 }
        expectSame('answer', await store.answer('req-1', 0, update), {
          kind: 'ok',
          record: answered,
        })
        const forRun = [...(await store.forRun('run-1'))].sort((a, b) =>
          byName(a.requestId, b.requestId),
        )
        expectSame('forRun', forRun, [answered])
      },
    },
    {
      name: 'answer: keeps the elicitation, and the content and action of the answer, through put, answer and every read',
      async run() {
        const store = await makeStore()
        const elicitation = {
          message: 'Which Ana do you mean?',
          requestedSchema: {
            type: 'object',
            properties: { person: { type: 'string', enum: ['Ana Lima', 'Ana Ruiz'] } },
            required: ['person'],
          },
        }
        const record = request({ toolName: 'ask', effect: 'read', elicitation })
        const declined = request({ requestId: 'req-2', toolName: 'ask', elicitation })
        await putAll(store, [record, declined])
        expectSame('get', await store.get('req-1'), record)
        expectSame('pendingFor', await store.pendingFor({}), [record, declined])
        const update = {
          status: 'approved',
          answeredBy: 'ana',
          answeredAt: 2_000,
          content: { person: 'Ana Lima' },
          action: 'accept',
        } as const
        const answered = { ...record, ...update, version: 1 }
        expectSame('answer', await store.answer('req-1', 0, update), {
          kind: 'ok',
          record: answered,
        })
        const decline = { status: 'denied', reason: 'declined', action: 'decline' } as const
        await store.answer('req-2', 0, decline)
        expectSame('get after answer', await store.get('req-1'), answered)
        const forRun = [...(await store.forRun('run-1'))].sort((a, b) =>
          byName(a.requestId, b.requestId),
        )
        expectSame('forRun', forRun, [answered, { ...declined, ...decline, version: 1 }])
      },
    },
    {
      name: 'put: keeps outcomeUnknown, through answer and every read',
      async run() {
        const store = await makeStore()
        const record = request({ effect: 'write', outcomeUnknown: { key: 'run-1:1:0' } })
        await putAll(store, [record])
        expectSame('get', await store.get('req-1'), record)
        expectSame('pendingFor', await store.pendingFor({}), [record])
        const update = { status: 'approved', answeredBy: 'ana' } as const
        const answered = { ...record, ...update, version: 1 }
        const answer = await store.answer('req-1', 0, update)
        expectSame('answer', answer, { kind: 'ok', record: answered })
        expectSame('forRun', await store.forRun('run-1'), [answered])
      },
    },
    {
      name: 'answer: keeps the approver and the authorization of the answer, through every read',
      async run() {
        const store = await makeStore()
        await putAll(store, [request()])
        const update = {
          status: 'approved',
          answeredBy: 'ana',
          approver: { kind: 'user', issuer: 'https://id.example.org', subject: 'u-2' },
          authorization: { type: 'grant', reference: 'g-1', validUntil: 9_000 },
        } as const
        const record = { ...request(), ...update, version: 1 }
        expectSame('answer', await store.answer('req-1', 0, update), { kind: 'ok', record })
        expectSame('get', await store.get('req-1'), record)
        expectSame('forRun', await store.forRun('run-1'), [record])
      },
    },
    {
      name: 'answer: with the current version, applies the update and increments the version',
      async run() {
        const store = await makeStore()
        await putAll(store, [request({ version: 3 })])
        const update = {
          status: 'edited',
          answeredBy: 'ana',
          answeredAt: 2_000,
          editedInput: { to: 'b@example.invalid' },
        } as const
        const record = { ...request(), ...update, version: 4 }
        expectSame('answer', await store.answer('req-1', 3, update), { kind: 'ok', record })
        expectSame('get after answer', await store.get('req-1'), record)
      },
    },
    {
      name: 'answer: compare-and-set: a stale version returns conflict with the stored record and changes nothing',
      async run() {
        const store = await makeStore()
        await putAll(store, [request()])
        await store.answer('req-1', 0, { status: 'approved', answeredBy: 'ana', answeredAt: 2 })
        const record = await store.get('req-1')
        const stale = { status: 'denied', answeredBy: 'bob', reason: 'no' } as const
        expectSame('stale answer', await store.answer('req-1', 0, stale), {
          kind: 'conflict',
          record,
        })
        expectSame('get after a stale answer', await store.get('req-1'), record)
      },
    },
    {
      name: 'answer: an unknown requestId returns missing',
      async run() {
        const store = await makeStore()
        const answer = await store.answer('unknown', 0, { status: 'approved' })
        expectSame('answer to an unknown requestId', answer, { kind: 'missing' })
      },
    },
    {
      name: 'saveRun: loadRun returns the latest state, unclaimed, with a new version on each save',
      async run() {
        const store = await makeStore()
        expectSame('loadRun of an unknown run', await store.loadRun('run-1'), undefined)
        await store.saveRun('run-1', runState('run-1', 1))
        const first = await version(store, 'run-1')
        await store.saveRun('run-1', runState('run-1', 2))
        const second = await version(store, 'run-1')
        if (second === first) throw new Error(`saveRun kept version ${first}`)
        const run = { state: runState('run-1', 2), version: second, claimed: false }
        expectSame('loadRun', await store.loadRun('run-1'), run)
      },
    },
    {
      name: 'claimRun: a second claimRun on the same version returns conflict, and an unknown run returns missing',
      async run() {
        const store = await makeStore()
        expectSame('claim of an unknown run', await store.claimRun('run-1', 0), { kind: 'missing' })
        await store.saveRun('run-1', runState('run-1', 1))
        const current = await version(store, 'run-1')
        const run = { state: runState('run-1', 1), version: current, claimed: true }
        expectSame('first claim', await store.claimRun('run-1', current), { kind: 'ok', run })
        expectSame('loadRun after the claim', await store.loadRun('run-1'), run)
        expectSame('second claim', await store.claimRun('run-1', current), {
          kind: 'conflict',
          run,
        })
        await store.saveRun('run-1', runState('run-1', 2))
        const next = await version(store, 'run-1')
        expectSame('claim after a new saveRun', (await store.claimRun('run-1', next)).kind, 'ok')
      },
    },
    {
      name: 'claimRun: compare-and-set: a stale version returns conflict, and the current version claims the run',
      async run() {
        const store = await makeStore()
        await store.saveRun('run-1', runState('run-1', 1))
        const stale = await version(store, 'run-1')
        await store.saveRun('run-1', runState('run-1', 2))
        const current = await version(store, 'run-1')
        const run = { state: runState('run-1', 2), version: current, claimed: false }
        expectSame('stale claim', await store.claimRun('run-1', stale), { kind: 'conflict', run })
        expectSame('current claim', await store.claimRun('run-1', current), {
          kind: 'ok',
          run: { ...run, claimed: true },
        })
      },
    },
    {
      name: 'pendingFor: lists pending records by createdAt, for one assignee or all, expired or not',
      async run() {
        const store = await makeStore()
        const records = [
          request({ requestId: 'r30', createdAt: 30 }),
          request({ requestId: 'r10', createdAt: 10, assignees: ['bob', 'ana'] }),
          request({ requestId: 'r20', createdAt: 20, assignees: ['bob'], runId: 'run-2' }),
          request({ requestId: 'r5', createdAt: 5 }),
          request({ requestId: 'r15', createdAt: 15, expiresAt: 1 }),
        ]
        await putAll(store, records)
        await store.answer('r5', 0, { status: 'denied', answeredBy: 'ana' })
        const pending = async (assignee?: string) =>
          (await store.pendingFor(assignee === undefined ? {} : { assignee })).map(
            (r) => r.requestId,
          )
        expectSame('pendingFor ana', await pending('ana'), ['r10', 'r15', 'r30'])
        expectSame('pendingFor all', await pending(), ['r10', 'r15', 'r20', 'r30'])
        expectSame('pendingFor nobody', await pending('nobody'), [])
      },
    },
    {
      name: 'forRun: lists every record of the run, and only those',
      async run() {
        const store = await makeStore()
        await putAll(store, [
          request({ requestId: 'b' }),
          request({ requestId: 'c', runId: 'run-2' }),
          request({ requestId: 'a', status: 'approved' }),
        ])
        const forRun = async (runId: string) =>
          (await store.forRun(runId)).map((record) => record.requestId).sort(byName)
        expectSame('forRun run-1', await forRun('run-1'), ['a', 'b'])
        expectSame('forRun of an unknown run', await forRun('unknown'), [])
      },
    },
  ]
}

const exchange = (
  runId: string,
  output: ConversationExchange['output'] = `answer to ${runId}`,
) => ({
  runId,
  input: `question of ${runId}`,
  output,
})

/** Appends `exchanges` to `conversationId`, one after the other. */
async function appendAll(
  store: ConversationStore,
  conversationId: string,
  exchanges: readonly ConversationExchange[],
): Promise<void> {
  for (const item of exchanges) await store.append(conversationId, item)
}

/**
 * The ConversationStore contract cases. `makeStore()` returns a fresh, empty store; each case
 * calls it once. `last` is always a positive integer, as the core passes it.
 */
export function conversationStoreContract(
  makeStore: () => ConversationStore | Promise<ConversationStore>,
): ContractCase[] {
  return [
    {
      name: 'load: returns the exchanges whole, in append order',
      async run() {
        const store = await makeStore()
        // An input of parts, media included, is kept whole too (ADR 0025 §5).
        const input: ConversationExchange['input'] = [
          { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=' },
          { type: 'file', mediaType: 'application/pdf', url: 'https://example.test/a.pdf' },
          { type: 'text', text: 'question of run-4' },
        ]
        const exchanges = [
          exchange('run-1'),
          exchange('run-2', { answer: 'Paris', sources: ['doc#0'], score: 0.5, final: true }),
          exchange('run-3', null),
          { ...exchange('run-4'), input },
        ]
        await appendAll(store, 'conv-1', exchanges)
        expectSame('load', await store.load('conv-1', { last: 10 }), exchanges)
      },
    },
    {
      name: 'load: returns the last `last` exchanges, in append order',
      async run() {
        const store = await makeStore()
        const exchanges = ['run-1', 'run-2', 'run-3', 'run-4'].map((runId) => exchange(runId))
        await appendAll(store, 'conv-1', exchanges)
        expectSame(
          'load of the last 2',
          await store.load('conv-1', { last: 2 }),
          exchanges.slice(2),
        )
        expectSame('load of the last 4', await store.load('conv-1', { last: 4 }), exchanges)
      },
    },
    {
      name: 'load: ids are isolated: each id returns only the exchanges appended to it',
      async run() {
        const store = await makeStore()
        await appendAll(store, 'conv-a', [exchange('a-1')])
        await appendAll(store, 'conv-b', [exchange('b-1')])
        await appendAll(store, 'conv-a', [exchange('a-2')])
        expectSame('load of conv-a', await store.load('conv-a', { last: 10 }), [
          exchange('a-1'),
          exchange('a-2'),
        ])
        expectSame('load of conv-b', await store.load('conv-b', { last: 10 }), [exchange('b-1')])
      },
    },
    {
      name: 'load: an unknown id returns [], in an empty store and beside other conversations',
      async run() {
        const store = await makeStore()
        expectSame('load from an empty store', await store.load('unknown', { last: 10 }), [])
        await appendAll(store, 'conv-1', [exchange('run-1')])
        expectSame('load of an unknown id', await store.load('unknown', { last: 10 }), [])
      },
    },
    {
      name: 'append: an exchange with the same runId as a stored one stores nothing, and the first is kept',
      async run() {
        const store = await makeStore()
        const first = [exchange('run-1'), exchange('run-2')]
        await appendAll(store, 'conv-1', [...first, exchange('run-1', 'answer of a retry')])
        expectSame('load', await store.load('conv-1', { last: 10 }), first)
      },
    },
  ]
}

/** Whether `value` is JSON data, and so equal to itself after a JSON round trip. */
const isJson = (value: unknown): boolean =>
  typeof value === 'object' && value !== null
    ? Object.getPrototypeOf(value) === (Array.isArray(value) ? Array : Object).prototype &&
      Object.values(value).every(isJson)
    : value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)

/** Loads a record, failing unless it is JSON data. */
async function load(store: RunStore, runId = 'run-1'): Promise<RunRecord | undefined> {
  const record = await store.load(runId)
  if (!isJson(record ?? null)) throw new Error(`load(${runId}) changes in a JSON round trip`)
  return record
}

const runRecord = (fields: Partial<RunRecord> = {}): RunRecord => ({
  runId: 'run-1',
  state: runState('run-1', 1),
  status: 'running',
  version: 0,
  lease: { owner: 'a', expiresAt: 100 },
  journal: [],
  ...fields,
})

const returned = (key: string, attempt?: string): JournalEntry => ({
  key,
  ...(attempt === undefined ? {} : { attempt }),
  outcome: { type: 'returned', value: { id: key, sent: [1, 2] } },
})

async function journal(store: RunStore): Promise<JournalEntry[]> {
  return [...((await load(store))?.journal ?? [])].sort((a, b) => byName(a.key, b.key))
}

/**
 * The RunStore contract cases. `makeStore()` returns a fresh, empty store; each case calls it
 * once. Every loaded record must equal itself after a JSON round trip; journal order is free.
 */
export function runStoreContract(makeStore: () => RunStore | Promise<RunStore>): ContractCase[] {
  const lease = { owner: 'a', version: 0 }
  const lost = { kind: 'lost' }
  return [
    {
      name: 'create: stores a new record, which load returns whole, unchanged by a JSON round trip; an existing runId gives conflict and is not overwritten',
      async run() {
        const store = await makeStore()
        expectSame('load of an unknown run', await load(store), undefined)
        const record = runRecord({ journal: [returned('k1', 'req-1'), { key: 'k2' }] })
        expectSame('create', await store.create(record), { kind: 'ok' })
        expectSame('load', await load(store), record)
        const other = runRecord({ state: runState('run-1', 2), version: 5 })
        expectSame('create of an existing runId', await store.create(other), { kind: 'conflict' })
        expectSame('load after a conflict', await load(store), record)
      },
    },
    {
      name: 'acquire: with the current version and a free or expired lease, increments the version, sets the lease and the status running; an unknown run gives missing',
      async run() {
        const store = await makeStore()
        const { lease: _, ...free } = runRecord({ status: 'interrupted', version: 3 })
        await store.create(free)
        const b = { ...free, version: 4, status: 'running', lease: { owner: 'b', expiresAt: 200 } }
        const acquired = await store.acquire('run-1', 3, b.lease, 50)
        expectSame('acquire', acquired, { kind: 'ok', record: b })
        expectSame('load after acquire', await load(store), b)
        const c = { ...b, version: 5, lease: { owner: 'c', expiresAt: 300 } }
        const expired = await store.acquire('run-1', 4, c.lease, 200)
        expectSame('acquire at expiresAt', expired, { kind: 'ok', record: c })
        const missing = await store.acquire('run-2', 0, c.lease, 0)
        expectSame('acquire of an unknown run', missing, { kind: 'missing' })
      },
    },
    {
      name: 'acquire: compare-and-set: a live lease or a stale version gives conflict with the stored record and changes nothing',
      async run() {
        const store = await makeStore()
        const record = runRecord({ version: 2 })
        await store.create(record)
        const conflict = { kind: 'conflict', record }
        const b = { owner: 'b', expiresAt: 300 }
        expectSame('acquire of a live lease', await store.acquire('run-1', 2, b, 99), conflict)
        const stale = await store.acquire('run-1', 1, b, 100)
        expectSame('acquire with a stale version', stale, conflict)
        expectSame('load after the conflicts', await load(store), record)
      },
    },
    {
      name: 'write: under the lease, applies the update and renews or releases the lease without changing the version',
      async run() {
        const store = await makeStore()
        await store.create(runRecord())
        const state = runState('run-1', 2)
        const update = { state, status: 'interrupted', expiresAt: 150 } as const
        expectSame('write', await store.write('run-1', lease, update), { kind: 'ok' })
        const renewed = runRecord({ state, status: update.status })
        expectSame('load', await load(store), { ...renewed, lease: { owner: 'a', expiresAt: 150 } })
        const release = await store.write('run-1', lease, { expiresAt: null })
        expectSame('release', release, { kind: 'ok' })
        const { lease: _, ...released } = renewed
        expectSame('load after release', await load(store), released)
        const late = await store.write('run-1', lease, { expiresAt: 200 })
        expectSame('write after release', late, lost)
      },
    },
    {
      name: 'write: fencing: after a takeover, a write with the old owner or version gives lost and changes nothing',
      async run() {
        const store = await makeStore()
        await store.create(runRecord())
        const taken = await store.acquire('run-1', 0, { owner: 'b', expiresAt: 300 }, 100)
        if (taken.kind !== 'ok') throw new Error(`acquire of an expired lease gave ${taken.kind}`)
        const update = { status: 'ended', end: { stopReason: 'end' }, expiresAt: null } as const
        const olds = [lease, { owner: 'a', version: 1 }, { owner: 'b', version: 0 }]
        const writes = await Promise.all(olds.map((old) => store.write('run-1', old, update)))
        expectSame('writes with an old owner or version', writes, [lost, lost, lost])
        expectSame('load after the fenced writes', await load(store), taken.record)
        const unknown = await store.write('run-2', lease, update)
        expectSame('write of an unknown run', unknown, lost)
      },
    },
    {
      name: 'ended: an ended record never changes: write gives lost, even under its lease, and acquire gives conflict',
      async run() {
        const store = await makeStore()
        await store.create(runRecord())
        const end = { stopReason: 'end', output: { answer: 'Paris', sources: ['doc#0'] } } as const
        await store.write('run-1', lease, { status: 'ended', end, expiresAt: 100 })
        const ended = runRecord({ status: 'ended', end })
        expectSame('load', await load(store), ended)
        const write = await store.write('run-1', lease, { status: 'running', expiresAt: 200 })
        expectSame('write of an ended run', write, lost)
        const acquire = await store.acquire('run-1', 0, { owner: 'b', expiresAt: 300 }, 1_000)
        expectSame('acquire of an ended run', acquire, { kind: 'conflict', record: ended })
        expectSame('load after the refusals', await load(store), ended)
      },
    },
    {
      name: 'write: a journal entry replaces the one with the same key, or is added, whole with its attempt and outcome',
      async run() {
        const store = await makeStore()
        await store.create(runRecord())
        const coded = { type: 'coded', code: 'tool_failed', message: 'quota' } as const
        const threw = { type: 'threw', error: { name: 'Error', message: 'down' } } as const
        const entries = [
          { key: 'k1', attempt: 'req-1' },
          returned('k1', 'req-1'),
          { key: 'k2', outcome: coded },
          { key: 'k3', outcome: threw },
        ]
        for (const entry of entries) await store.write('run-1', lease, { entry, expiresAt: 100 })
        expectSame('journal', await journal(store), entries.slice(1))
        expectSame('state', (await load(store))?.state, runState('run-1', 1))
      },
    },
    {
      name: 'parties: the parties a record was created with survive every write and the next acquire',
      async run() {
        const store = await makeStore()
        const parties = {
          agent: { kind: 'agent', subject: 'spiffe://example.org/agent' },
          user: { kind: 'user', issuer: 'https://id.example.org', subject: 'u-1' },
        } as const
        await store.create(runRecord({ parties }))
        await store.write('run-1', lease, { entry: returned('k1'), expiresAt: 100 })
        const state = runState('run-1', 2)
        await store.write('run-1', lease, { state, status: 'interrupted', expiresAt: null })
        expectSame('load', (await load(store))?.parties, parties)
        const taken = await store.acquire('run-1', 0, { owner: 'b', expiresAt: 300 }, 200)
        expectSame('acquire', 'record' in taken && taken.record.parties, parties)
      },
    },
    {
      name: 'write: concurrent writes of distinct journal entries under one lease both persist',
      async run() {
        const store = await makeStore()
        await store.create(runRecord())
        const entries = [returned('k1'), returned('k2')]
        const all = entries.map((entry) => store.write('run-1', lease, { entry, expiresAt: 100 }))
        expectSame('writes', await Promise.all(all), [{ kind: 'ok' }, { kind: 'ok' }])
        expectSame('journal', await journal(store), entries)
      },
    },
  ]
}

const STORED = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
const STORED_CHUNKS = STORED.map((id) => chunk(`${id}#0`, X))

/**
 * The listable vector port contract cases (ADR 0020, section 7). Each case stores seven
 * documents, `d` twice, and pages through them with `limit` 2 (one case with 1, then 3); after
 * the first page it deletes the last document listed, which the cursor may name, and one not
 * listed yet. Every other document is listed exactly once, with the fingerprint it was last
 * stored with, and the one deleted before its page is not. A page holds at most `limit`
 * documents, every page but the last has a cursor, and a limit of 0, 1,001 or 1.5 rejects with
 * `config_invalid`, on an empty port and on a full one. `makePort()` returns a fresh, empty port
 * of 3-dimensional vectors; each case calls it once.
 */
export function listableVectorPortContract(
  makePort: () => ListableVectorPortShape | Promise<ListableVectorPortShape>,
): ContractCase[] {
  async function paging(limit = 2, made = makePort()) {
    const port = await made
    await store(port, STORED_CHUNKS)
    await port.replaceDocument({ documentId: 'd', fingerprint: 'd-v2', chunks: [chunk('d#0', X)] })
    const pages = [await port.listDocuments({ limit })]
    const first = pages[0]?.items.map((item) => item.documentId) ?? []
    const gone = STORED.find((id) => !first.includes(id)) ?? ''
    for (const id of [first.at(-1) ?? '', gone]) await port.deleteDocument(id)
    for (let cursor = pages[0]?.cursor; cursor !== undefined && pages.length < 20; ) {
      pages.push(await port.listDocuments({ limit, cursor }))
      cursor = pages.at(-1)?.cursor
    }
    const items = pages.flatMap((page) => page.items)
    const listed = STORED.filter((id) => id !== gone)
    // At most `limit` per page, and a cursor on every page but the last, so the paging ended.
    const shape = pages.map((page) => [page.items.length <= limit, page.cursor !== undefined])
    const want = shape.map((_, index) => [true, index < shape.length - 1])
    const bounded = () => expectSame(`pages (within limit ${limit}, cursor)`, shape, want)
    return { items, ids: items.map((item) => item.documentId), listed, bounded }
  }
  async function refused(port: ListableVectorPortShape, cursor?: string) {
    for (const limit of [0, 1_001, 1.5]) {
      const error = await port.listDocuments({ limit, cursor }).then(canonical, (e: unknown) => e)
      if (!(error instanceof LugosError && error.code === 'config_invalid'))
        throw new Error(`limit ${limit}: gave ${String(error)}`)
    }
  }
  const cases: [string, () => Promise<void>][] = [
    [
      'a page holds at most limit documents, and only the last page has no cursor',
      async () => (await paging()).bounded(),
    ],
    [
      'no document is listed twice across the pages',
      async () => {
        const { ids } = await paging()
        expectSame('listed ids', ids.length, new Set(ids).size)
      },
    ],
    [
      'every document present for the whole paging is listed, and one deleted before its page is not',
      async () => {
        const { ids, listed } = await paging()
        expectSame('listed ids', [...new Set(ids)].sort(byName), listed)
      },
    ],
    [
      'each document is listed with the fingerprint it was last stored with',
      async () => {
        const { items, listed } = await paging()
        const got = items.map((item) => `${item.documentId}:${item.fingerprint}`)
        const want = listed.map((id) => `${id}:${id}-v${id === 'd' ? 2 : 1}`)
        expectSame('fingerprints', got.sort(byName), want)
      },
    ],
    [
      'with limits 1 and 3 too, a page holds at most limit documents, only the last page has no cursor, and every document is listed once',
      async () => {
        const port = await makePort()
        for (const limit of [1, 3]) {
          const { ids, listed, bounded } = await paging(limit, port)
          bounded()
          expectSame(`listed ids at limit ${limit}`, ids.sort(byName), listed)
        }
      },
    ],
    [
      'a limit of 0, 1,001 or 1.5 rejects with a LugosError coded config_invalid before any read',
      async () => {
        const port = await makePort()
        await refused(port)
        await store(port, STORED_CHUNKS)
        await refused(port, 'a')
      },
    ],
  ]
  return cases.map(([name, run]) => ({ name: `listDocuments: ${name}`, run }))
}
