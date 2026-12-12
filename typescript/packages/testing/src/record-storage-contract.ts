// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Runner-agnostic contract suite for `RecordStorage` adapters (ADR 0030, section 12; plan.md, M24),
// first part: the rules, in one process. The races of several are in `record-storage-race.ts`.
import type { ContractCase } from './contracts.ts'
import type {
  RecordIndexShape,
  RecordKeyShape,
  RecordPageOptionsShape,
  RecordQueryShape,
  RecordStorageShape,
} from './record-storage.ts'
import { expectSame } from './store-contracts.ts'

type Storage = RecordStorageShape
const K = 'kind-1'
const key = (id: string, tenant?: string, kind = K): RecordKeyShape => ({
  kind,
  id,
  ...(tenant !== undefined && { tenant }),
})
const index = (fields: Partial<RecordIndexShape> = {}): RecordIndexShape => ({
  status: 'open',
  labels: {},
  createdAt: 100,
  updatedAt: 100,
  ...fields,
})
/** JSON that a typed column would change: key order, a zero character, a fraction, spaces. */
const body = (mark: string) => JSON.stringify({ mark, b: '\u0000 é', a: [1.5, null, '  '] })

async function write(storage: Storage, id: RecordKeyShape, fields?: Partial<RecordIndexShape>) {
  expectSame(`creation of ${id.id}`, await storage.replace(id, 0, body(id.id), index(fields)), 'ok')
}
/** Every id `find` gives, page after page. */
async function ids(
  storage: Storage,
  query: RecordQueryShape = {},
  options: RecordPageOptionsShape = { limit: 1_000 },
  kind = K,
): Promise<string[]> {
  const page = await storage.find(kind, query, options)
  expectSame('damaged records', page.damaged, [])
  if (page.found.length > options.limit) throw new Error(`a page holds ${page.found.length}`)
  const found = page.found.map((record) => record.key.id)
  if (page.cursor === undefined) return found
  if (found.length === 0) throw new Error('an empty page has a cursor')
  return [...found, ...(await ids(storage, query, { ...options, cursor: page.cursor }, kind))]
}

/** Ids in the order of their UTF-8 bytes, which is neither a language's nor UTF-16's. */
const ORDERED = ['%', '..', 'A', 'B', '_', 'a', 'a ', 'a/b', 'b', 'é', 'é', '～', '\u{1f600}']

const CASES: readonly (readonly [string, (storage: Storage) => Promise<void>])[] = [
  [
    'read: an id never written gives undefined; a record gives its revision, its index and its body as written',
    async (storage) => {
      expectSame('read of nothing', await storage.read(key('a')), undefined)
      const full = index({
        group: 'g',
        labels: { a: '1', 'b"\n': '' },
        createdAt: 1.5,
        updatedAt: -2,
      })
      expectSame('creation', await storage.replace(key('a'), 0, body('a'), full), 'ok')
      expectSame('read', await storage.read(key('a')), {
        revision: 1,
        index: full,
        body: body('a'),
      })
    },
  ],
  [
    'replace: a change from the stored revision is accepted, adds 1 to it and replaces index and body whole',
    async (storage) => {
      await write(storage, key('a'), { group: 'g', labels: { a: '1' } })
      const next = index({ status: 'closed', updatedAt: 200 })
      expectSame('change', await storage.replace(key('a'), 1, body('b'), next), 'ok')
      expectSame('read', await storage.read(key('a')), {
        revision: 2,
        index: next,
        body: body('b'),
      })
    },
  ],
  [
    'replace: a change from any other revision is refused and changes nothing',
    async (storage) => {
      expectSame(
        'change of nothing',
        await storage.replace(key('a'), 1, body('x'), index()),
        'moved',
      )
      expectSame('read of nothing', await storage.read(key('a')), undefined)
      await write(storage, key('a'))
      expectSame('change', await storage.replace(key('a'), 1, body('b'), index()), 'ok')
      for (const revision of [0, 1, 3]) {
        const late = await storage.replace(key('a'), revision, body('x'), index({ status: 'x' }))
        expectSame(`change from revision ${revision} of 2`, late, 'moved')
      }
      expectSame('deletion from revision 1 of 2', await storage.delete(key('a'), 1, 300), 'moved')
      const stored = { revision: 2, index: index(), body: body('b') }
      expectSame('read', await storage.read(key('a')), stored)
    },
  ],
  [
    'replace: of eight changes at once from one revision, one is accepted',
    async (storage) => {
      for (const revision of [0, 1]) {
        const marks = Array.from({ length: 8 }, (_, n) => `${revision}.${n}`)
        const outcomes = await Promise.all(
          marks.map((mark) => storage.replace(key('a'), revision, body(mark), index())),
        )
        const accepted = marks.filter((_, n) => outcomes[n] === 'ok')
        if (accepted.length !== 1) throw new Error(`accepted: ${accepted.join(', ') || 'none'}`)
        const stored = { revision: revision + 1, index: index(), body: body(accepted[0] ?? '') }
        expectSame('read', await storage.read(key('a')), stored)
      }
    },
  ],
  [
    'delete: leaves a mark one revision later, without index or body, which find never returns',
    async (storage) => {
      expectSame('deletion of nothing', await storage.delete(key('a'), 0, 200), 'moved')
      await write(storage, key('a'), { group: 'g', labels: { a: '1' } })
      await write(storage, key('b'))
      expectSame('deletion', await storage.delete(key('a'), 1, 200), 'ok')
      expectSame('read of the mark', await storage.read(key('a')), { revision: 2, deleted: true })
      expectSame('deletion of the mark', await storage.delete(key('a'), 2, 300), 'moved')
      expectSame('ids found', await ids(storage), ['b'])
    },
  ],
  [
    'delete: over a mark, a late save and a creation as new are refused, and a creation from its revision starts a new record',
    async (storage) => {
      await write(storage, key('a'), { labels: { a: '1' } })
      expectSame('deletion', await storage.delete(key('a'), 1, 200), 'ok')
      expectSame('late save', await storage.replace(key('a'), 1, body('a'), index()), 'moved')
      expectSame('creation as new', await storage.replace(key('a'), 0, body('a'), index()), 'moved')
      const next = index({ createdAt: 300, updatedAt: 300 })
      expectSame('creation', await storage.replace(key('a'), 2, body('b'), next), 'ok')
      expectSame('read', await storage.read(key('a')), {
        revision: 3,
        index: next,
        body: body('b'),
      })
      expectSame('ids found', await ids(storage), ['a'])
    },
  ],
  [
    'keys: kind, tenant and id name a record together, compared byte for byte, and no tenant is a partition of its own',
    async (storage) => {
      const long = 'x'.repeat(1_000)
      const same = [key('a'), key('a', 'T'), key('a', 't'), key('a', undefined, 'kind-2')]
      const keys = [...same, ...ORDERED.slice(0, 5).map((id) => key(id)), key(`${long}1`)]
      const all = [
        ...keys,
        ...ORDERED.slice(6).map((id) => key(id)),
        key(`${long}2`),
        key('T', 'a'),
      ]
      const mark = (of: RecordKeyShape) => body(JSON.stringify([of.kind, of.tenant, of.id]))
      for (const each of all) {
        const created = await storage.replace(each, 0, mark(each), index())
        expectSame(`creation of ${JSON.stringify(each)}`, created, 'ok')
      }
      expectSame('deletion under T', await storage.delete(key('a', 'T'), 1, 200), 'ok')
      for (const each of all.filter((other) => other.tenant !== 'T')) {
        const stored = { revision: 1, index: index(), body: mark(each) }
        expectSame(`read of ${JSON.stringify(each)}`, await storage.read(each), stored)
      }
      expectSame('ids under t', await ids(storage, { tenant: 't' }), ['a'])
      expectSame('ids under T', await ids(storage, { tenant: 'T' }), [])
      expectSame('ids of kind-2', await ids(storage, {}, { limit: 9 }, 'kind-2'), ['a'])
      const { found } = await storage.find(K, { tenant: 't' }, { limit: 9 })
      expectSame('key found', found[0]?.key, key('a', 't'))
    },
  ],
  [
    'find: each filter, and all of them together, give exactly the records that pass',
    async (storage) => {
      const labels = { subject: 'u_1', '%': 'A"' }
      await write(storage, key('1'), { group: 'g', labels, updatedAt: 100 })
      await write(storage, key('2'), { group: 'g', labels: { subject: 'uX1' }, updatedAt: 200 })
      await write(storage, key('3'), { group: 'G', status: 'closed', labels, updatedAt: 300 })
      await write(storage, key('4'), { status: 'Open', labels: { SUBJECT: 'u_1' }, updatedAt: 400 })
      const expected: readonly (readonly [RecordQueryShape, readonly string[]])[] = [
        [{ status: ['open'] }, ['1', '2']],
        [{ status: ['closed', 'Open', 'none'] }, ['3', '4']],
        [{ status: [] }, []],
        [{ group: 'g' }, ['1', '2']],
        [{ labels: { subject: 'u_1' } }, ['1', '3']],
        [{ labels: { '%': 'A"', subject: 'u_1' } }, ['1', '3']],
        [{ labels: { '%': 'A"', subject: 'uX1' } }, []],
        [{ labels: { subject: 'u' } }, []],
        [{ updatedBefore: 200 }, ['1']],
        [{ updatedAfter: 200 }, ['2', '3', '4']],
        [{ status: ['open', 'closed'], labels, updatedAfter: 150, updatedBefore: 400 }, ['3']],
        [{ group: 'G', status: ['open'] }, []],
      ]
      for (const [query, found] of expected) {
        expectSame(`ids for ${JSON.stringify(query)}`, await ids(storage, query), found)
      }
    },
  ],
  [
    'find: the filters read the index of the last change',
    async (storage) => {
      await write(storage, key('a'), { group: 'g', labels: { a: '1' } })
      const next = index({ status: 'closed', group: 'h', labels: { a: '2' }, updatedAt: 200 })
      expectSame('change', await storage.replace(key('a'), 1, body('b'), next), 'ok')
      for (const query of [{ status: ['open'] }, { group: 'g' }, { labels: { a: '1' } }]) {
        expectSame(`ids for ${JSON.stringify(query)}`, await ids(storage, query), [])
      }
      const query = { status: ['closed'], group: 'h', labels: { a: '2' }, updatedAfter: 200 }
      const { found } = await storage.find(K, query, { limit: 9 })
      expectSame('records found', found, [{ key: key('a'), revision: 2, index: next }])
    },
  ],
  [
    'find: records come by creation, or by last change when asked, then by id in the order of its UTF-8 bytes',
    async (storage) => {
      for (const id of ORDERED.toReversed()) await write(storage, key(id), { updatedAt: 300 })
      await write(storage, key('0-last'), { createdAt: 100.5, updatedAt: 200 })
      expectSame('ids by creation', await ids(storage), [...ORDERED, '0-last'])
      const updated = await ids(storage, {}, { limit: 1_000, order: 'updated' })
      expectSame('ids by last change', updated, ['0-last', ...ORDERED])
    },
  ],
  [
    'find: pages hold at most `limit` records, each once, and only the last has no cursor; a cursor of another query is refused',
    async (storage) => {
      for (let n = 0; n < 12; n++) {
        const at = 100 + Math.floor(n / 5)
        await write(storage, key(`r${n + 10}`), { createdAt: at, updatedAt: 200 - at })
      }
      const all = await ids(storage)
      for (const limit of [1, 5, 6, 12]) {
        expectSame(`ids in pages of ${limit}`, await ids(storage, {}, { limit }), all)
      }
      const updated = await ids(storage, {}, { limit: 1_000, order: 'updated' })
      expectSame(
        'pages by last change',
        await ids(storage, {}, { limit: 5, order: 'updated' }),
        updated,
      )
      const { cursor = '' } = await storage.find(K, {}, { limit: 5 })
      const forged = storage.find(K, {}, { limit: 5, cursor: 'forged' })
      const other = storage.find(K, {}, { limit: 5, cursor, order: 'updated' })
      for (const [what, page] of [
        ['forged', forged],
        ['another order', other],
      ] as const) {
        const refused = await page.then(
          () => false,
          () => true,
        )
        if (!refused) throw new Error(`a cursor was accepted: ${what}`)
      }
    },
  ],
  [
    'find: bodies come when asked for, and only then',
    async (storage) => {
      await write(storage, key('a'))
      const record = { key: key('a'), revision: 1, index: index() }
      expectSame('without bodies', (await storage.find(K, {}, { limit: 1 })).found, [record])
      const full = await storage.find(K, {}, { limit: 1, bodies: true })
      expectSame('with bodies', full.found, [{ ...record, body: body('a') }])
    },
  ],
  [
    'purgeMarks: removes the marks of one kind dated before the date, in every partition, and counts them; an id without its mark is new again',
    async (storage) => {
      const marks = [key('a'), key('a', 'T'), key('b'), key('a', undefined, 'kind-2')]
      for (const [n, each] of marks.entries()) {
        await write(storage, each)
        expectSame('deletion', await storage.delete(each, 1, 200 + n), 'ok')
      }
      await write(storage, key('live'))
      expectSame('marks before 200', await storage.purgeMarks(K, 200), 0)
      expectSame('marks before 202', await storage.purgeMarks(K, 202), 2)
      expectSame('marks before 202, again', await storage.purgeMarks(K, 202), 0)
      const reads = await Promise.all([...marks, key('live')].map((each) => storage.read(each)))
      const revisions = reads.map((held) => held?.revision ?? 0)
      expectSame('revisions left', revisions, [0, 0, 2, 2, 1])
      expectSame('late save', await storage.replace(key('a'), 1, body('a'), index()), 'moved')
      await write(storage, key('a'))
    },
  ],
]

/**
 * The first part of the `RecordStorage` contract: its rules, in one process. `make()` returns a
 * fresh, empty storage; each case calls it once. The second part, `recordStorageRace`, is for a
 * storage that several processes share: this one does not see most of its faults.
 */
export function recordStorageContract(
  make: () => RecordStorageShape | Promise<RecordStorageShape>,
): ContractCase[] {
  return CASES.map(([name, check]) => ({ name, run: async () => check(await make()) }))
}
