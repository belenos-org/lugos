# Guide: write a storage for your own database with `@lugos/stores`

This guide writes a `RecordStorage`, the small port behind the persistent stores of lugos, and checks it. The reference for each method is the [`@lugos/stores` README](../../typescript/packages/stores/README.md).

> To keep runs and approvals in files, you need no storage of your own: `openStores({ app: 'desk' })`, described in the README. SQLite and PostgreSQL come with milestone M24, in progress. This guide grows with them.

## The problem

Your team keeps everything in one database, and lugos has no storage for it. A run that waits for an approval must survive a restart there, and two instances must never both resume it. An adapter of a hundred lines looks easy, and the mistakes do not show: a storage that looks, then writes, passes every test that runs in one process, then loses a change the day two processes meet.

`RecordStorage` asks for five methods and no rule of lugos. `@lugos/testing` tells you whether they are right, including when several processes race.

## A complete program

The table is a `Map` here, so that the program runs alone. Its workers are several storages over the same table.

```ts runnable
import type { RecordIndex, RecordKey, RecordStorage } from '@lugos/stores'
import { recordStorageContract, recordStorageRace } from '@lugos/testing/contracts'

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

// 1. The rules, in one process. In your tests, register each case with your runner.
for (const { name, run } of recordStorageContract(() => tableStorage(new Map()))) {
  await run().catch((error) => {
    throw new Error(`broken rule: ${name}`, { cause: error })
  })
}

// 2. The races. Each worker has its own storage; all append to one log.
const rows = new Map<string, Row>()
for (let seed = 0; seed < 10; seed++) {
  const { workers, work, check } = recordStorageRace(seed)
  const log: string[] = []
  const append = (line: string) => void log.push(line)
  await Promise.all(Array.from({ length: workers }, (_, n) => work(tableStorage(rows), n, append)))
  await check(tableStorage(rows), log)
}
```

## The steps

1. **Store one row per record**: the key, the revision, the index, the body, and whether the row is a mark. Keep the body in a text column.
2. **Write `replace` as one conditional statement**, `update … where revision = …`, and count the rows it changed: one is `ok`, none is `moved`. A creation is an insertion that does nothing when the key exists.
3. **Leave a mark in `delete`.** Empty the index and the body, add 1 to the revision, keep the date.
4. **Sort ids by their bytes** in `find`, and continue a page after the last date and id, not after a number of rows: records change between two pages.
5. **Run the rules** with `recordStorageContract`. `make` returns an empty storage for each case.
6. **Run the races between real processes.** Start `workers` processes with the same seed; each opens its own connection and calls `work(storage, n, log)`, where `log` appends a line to one file that all share (`appendFileSync`). When they have ended, read the file and pass its lines to `check`. Give each race another seed, and run many: 120 is the number lugos uses before a release.
7. **Give it to the stores**: `openStores(yourStorage)` gives the run store and the approval store for `createApprovals`, with every rule already written.

## Failure cases

| What the contract says | What it usually means |
|---|---|
| `one change per revision` | `replace` looks, then writes in a second step, or ignores the revision; or a deletion leaves no mark |
| `a read gives the last acknowledged change` | A cache, a read replica, or a transaction opened before the read |
| `a refused change is not done` | The change was made, then its author was told `moved`. Answer `unknown` when you cannot tell; never let the driver repeat a write by itself |
| `the index changes with the body` | The two are written in two steps, or an index column is missing from the `update` |
| `records come by creation … in the order of its UTF-8 bytes` | The database sorts text by a language. In PostgreSQL, `collate "C"` |

## Next guide

[Govern what lugos stores and decides](governance.md): tenants, retention, erasure and encryption of the records.
