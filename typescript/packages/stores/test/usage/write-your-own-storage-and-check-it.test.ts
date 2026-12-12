// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// Task: keep lugos's records in a database lugos has no storage for. Write the five methods of
// `RecordStorage`, then run the two parts of its contract: the rules, in one process, and a race
// between several. Here the database is a Map, and the several processes are several storages over
// it; with a real database, start real processes that append to one file and check its lines.
import type {
  ChangeOutcome,
  FoundRecord,
  RecordIndex,
  RecordKey,
  RecordPage,
  RecordPageOptions,
  RecordQuery,
  RecordStorage,
  StoredRecord,
} from '@lugos/stores'
import {
  type ChangeOutcomeShape,
  type RecordIndexShape,
  type RecordKeyShape,
  type RecordPageOptionsShape,
  type RecordPageShape,
  type RecordQueryShape,
  type RecordStorageRace,
  type RecordStorageShape,
  recordStorageContract,
  recordStorageRace,
  type StoredRecordShape,
} from '@lugos/testing/contracts'
import { describe, expect, expectTypeOf, it } from 'vitest'

type Row = { key: RecordKey; revision: number; index?: RecordIndex; body?: string; at: number }
const bytes = new TextEncoder()
/** Ids compare by their UTF-8 bytes, which is not what `<` does in JavaScript. */
const byId = (a: Row, b: Row) => {
  const [left, right] = [bytes.encode(a.key.id), bytes.encode(b.key.id)]
  const n = left.findIndex((byte, i) => byte !== right[i])
  return n === -1 ? left.length - right.length : (left[n] ?? 0) - (right[n] ?? -1)
}

/** A storage over `rows`, which stands for the table of your database. */
function tableStorage(rows: Map<string, Row>): RecordStorage {
  const nameOf = ({ kind, tenant, id }: RecordKey) => JSON.stringify([kind, tenant ?? null, id])
  /** Compares and writes with nothing in between: in a database, one conditional statement. */
  const change = (revision: number, next: Row) => {
    const held = rows.get(nameOf(next.key))
    if ((held?.revision ?? 0) !== revision) return 'moved'
    if (next.index === undefined && held?.index === undefined) return 'moved' // nothing to delete
    rows.set(nameOf(next.key), next)
    return 'ok'
  }
  return {
    async read(key) {
      const row = rows.get(nameOf(key))
      if (row === undefined) return undefined
      const { revision, index, body = '' } = row
      return index === undefined ? { revision, deleted: true } : { revision, index, body }
    },
    replace: async (key, revision, body, index) =>
      change(revision, { key, revision: revision + 1, index, body, at: index.updatedAt }),
    delete: async (key, revision, at) => change(revision, { key, revision: revision + 1, at }),
    async find(kind, query, { limit, order = 'created', cursor, bodies }) {
      const { tenant, status, group, labels = {}, updatedBefore, updatedAfter } = query
      const date = ({ index }: Row) =>
        (order === 'created' ? index?.createdAt : index?.updatedAt) ?? 0
      const matching = [...rows.values()]
        .filter(({ key }) => key.kind === kind && key.tenant === tenant)
        .filter(
          ({ index }) =>
            index !== undefined &&
            (status?.includes(index.status) ?? true) &&
            (group === undefined || index.group === group) &&
            Object.entries(labels).every(([name, value]) => index.labels[name] === value) &&
            index.updatedAt < (updatedBefore ?? Infinity) &&
            index.updatedAt >= (updatedAfter ?? -Infinity),
        )
        .sort((a, b) => date(a) - date(b) || byId(a, b))
      const scope = JSON.stringify([kind, query, order])
      const [of, last] = cursor === undefined ? [scope, undefined] : JSON.parse(cursor)
      if (of !== scope) throw new Error('this cursor is of another query')
      const rest = last
        ? matching.filter((row) => (date(row) - date(last) || byId(row, last)) > 0)
        : matching
      const page = rest.slice(0, limit)
      return {
        found: page.flatMap(({ key, revision, index, body = '' }) =>
          index ? [{ key, revision, index, ...(bodies && { body }) }] : [],
        ),
        damaged: [],
        ...(rest.length > limit && {
          cursor: JSON.stringify([scope, { ...page.at(-1), body: '' }]),
        }),
      }
    },
    async purgeMarks(kind, before) {
      const old = [...rows].filter(
        ([, row]) => row.key.kind === kind && row.index === undefined && row.at < before,
      )
      for (const [name] of old) rows.delete(name)
      return old.length
    },
  }
}

/** Runs a race: each worker opens its own storage, and all append to one log. */
async function run({ workers, work, check }: RecordStorageRace, open: () => RecordStorage) {
  const log: string[] = []
  const append = (line: string) => void log.push(line)
  await Promise.all(Array.from({ length: workers }, (_, n) => work(open(), n, append)))
  await check(open(), log)
}

describe('given a storage of your own, when each rule of the contract is registered as a test, then each passes', () => {
  for (const { name, run } of recordStorageContract(() => tableStorage(new Map()))) it(name, run)
})

describe('check a storage of your own', () => {
  it('given several storages over one database, when they race over a record, then the log of each race has an order that explains every answer', async () => {
    const rows = new Map<string, Row>()
    for (let seed = 0; seed < 10; seed++) {
      await run(recordStorageRace(seed), () => tableStorage(rows))
    }
    expect(rows.size).toBeGreaterThan(0)
  })

  it('given a storage that looks, then writes in a second step, when both parts run, then each refuses it and names the broken rule', async () => {
    // The mistake an author makes most: another process writes between the two steps.
    const inTwoSteps = (rows: Map<string, Row>): RecordStorage => {
      const right = tableStorage(rows)
      return {
        ...right,
        async replace(key, revision, body, index): Promise<ChangeOutcome> {
          const held = await right.read(key)
          if ((held?.revision ?? 0) !== revision) return 'moved'
          await new Promise((resolve) => setTimeout(resolve, 1))
          const now = (await right.read(key))?.revision ?? 0
          return right.replace(key, now, body, index)
        },
      }
    }
    const broken: string[] = []
    for (const { name, run } of recordStorageContract(() => inTwoSteps(new Map()))) {
      await run().catch(() => broken.push(name))
    }
    expect(broken).toEqual(['replace: of eight changes at once from one revision, one is accepted'])
    const rows = new Map<string, Row>()
    await expect(run(recordStorageRace(1), () => inTwoSteps(rows))).rejects.toThrow(
      /^one change per revision: /,
    )
  })

  it('given the types of the port, when the contract names them, then they are the same types', async () => {
    const { found, cursor }: RecordPage = await tableStorage(new Map()).find(
      'run',
      {},
      { limit: 1 },
    )
    expect<readonly FoundRecord[]>(found).toEqual([])
    expect(cursor).toBeUndefined()
    expectTypeOf<RecordStorageShape>().toEqualTypeOf<RecordStorage>()
    expectTypeOf<RecordKeyShape>().toEqualTypeOf<RecordKey>()
    expectTypeOf<RecordIndexShape>().toEqualTypeOf<RecordIndex>()
    expectTypeOf<StoredRecordShape>().toEqualTypeOf<StoredRecord>()
    expectTypeOf<ChangeOutcomeShape>().toEqualTypeOf<ChangeOutcome>()
    expectTypeOf<RecordQueryShape>().toEqualTypeOf<RecordQuery>()
    expectTypeOf<RecordPageOptionsShape>().toEqualTypeOf<RecordPageOptions>()
    expectTypeOf<RecordPageShape>().toEqualTypeOf<RecordPage>()
  })
})
