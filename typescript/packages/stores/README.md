# @lugos/stores

> **Status: pre-alpha, not on npm yet: it is published with the next release.** Milestone M24, in progress: this version holds the `RecordStorage` port, which any database can implement, and its contract ships in `@lugos/testing`. The stores themselves (JSON files, SQLite, PostgreSQL, behind `openStores`) are not here yet.

**Guide:** [Write a storage for your own database](https://github.com/belenos-org/lugos/blob/main/docs/guides/stores.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/stores/test/usage), one complete, runnable program per task, each run offline in CI.

## Purpose

A run that waits for a human, or that a crash stops, resumes only if its record outlives the process. This package will keep the runs, the approvals and the conversations of lugos in files or in your database ([ADR 0030](../../../docs/decisions/0030-persistent-stores.md), [M24](../../../docs/context/plan.md#m24--specification)).

- **Rules and storage are apart.** What an author gets wrong is the rules: versions, leases, one final answer. They will be written once, above a small port that knows none of them, `RecordStorage`.
- **Any database can hold the records.** A storage reads, replaces under a condition, deletes, searches and removes old marks: five methods, and a contract that tells you whether they are right.
- **It depends on `@lugos/core` only.** lugos opens no connection: you pass the storage your application built.

## Install

Not on npm yet: it is published with the next release. Until then, use it from a clone of the repository, where the Bun workspace links `@lugos/stores` and the packages it depends on:

```sh
git clone https://github.com/belenos-org/lugos
cd lugos
bun install
bun run build
```

## Minimal example

A change names the revision it starts from. The second one below started from a revision that is no longer the last, so it is refused.

```ts runnable
import type { RecordStorage, StoredRecord } from '@lugos/stores'

const rows = new Map<string, StoredRecord>()
/** The two methods that decide; the guide gives a complete storage. */
const storage: Pick<RecordStorage, 'read' | 'replace'> = {
  read: async ({ id }) => rows.get(id),
  async replace({ id }, revision, body, index) {
    if ((rows.get(id)?.revision ?? 0) !== revision) return 'moved'
    rows.set(id, { revision: revision + 1, index, body })
    return 'ok'
  },
}

const key = { kind: 'run', id: 'run-1' }
const index = { status: 'running', labels: {}, createdAt: 1, updatedAt: 1 }
const created = await storage.replace(key, 0, '{"step":1}', index)
const late = await storage.replace(key, 0, '{"step":9}', index)
if (created !== 'ok' || late !== 'moved') throw new Error('one of the two must be refused')
const held = await storage.read(key)
if (held?.revision !== 1) throw new Error('the record is at its first revision')
```

## API surface

### `RecordStorage`

| Method | What it does |
|---|---|
| `read(key)` | The last acknowledged revision of a record, `{ revision, index, body }`; or the mark that a deletion left, `{ revision, deleted: true }`; or `undefined` |
| `replace(key, revision, body, index)` | Replaces body and index together if the record is still at `revision`, and adds 1 to it. `0` means that it never existed; over a mark, the mark's revision starts a new record |
| `delete(key, revision, at)` | Replaces the record with a mark dated `at`, which keeps its key and its revision and no content |
| `find(kind, query, options)` | One page of records of a kind, in one partition |
| `purgeMarks(kind, before)` | Removes the marks dated before `before`, in every partition, and returns their number |

`replace` and `delete` answer a `ChangeOutcome`:

| Outcome | Meaning |
|---|---|
| `ok` | The change is done, and durable: it survives the death of the process, and a power cut if your database does |
| `moved` | The change is not done: the record is not at the revision given |
| `unknown` | The storage cannot tell, for example because the connection was lost during the commit. Never answer `moved` in that case |

What a storage must keep:

- **`replace` is one atomic step.** Looking, then writing, lets another process write in between. In SQL it is one `update … where revision = …`.
- **A read is never old.** Read from the primary, not from a replica.
- **A mark refuses late saves.** Without it, a process that was asleep brings purged content back. `purgeMarks` ends that protection, so its date must be older than any save still under way.
- **The body is JSON text, kept as given.** Use a text column: a JSON column can refuse `\u0000` or change numbers.

### `RecordKey` and `RecordIndex`

A `RecordKey` is `{ kind, tenant?, id }`, compared byte for byte. An absent `tenant` is a partition of its own, never "every tenant". A `RecordIndex` is what can be searched: `status`, an optional `group` (such as the run of an approval), `labels`, `createdAt` and `updatedAt`, both any finite number.

### `RecordQuery`, `RecordPageOptions`, `RecordPage` and `FoundRecord`

- **Filters.** `status` (one of a list), `group`, `labels` (all equal), `updatedBefore` (exclusive) and `updatedAfter` (inclusive). A record must pass all that are given.
- **Order.** By `createdAt`, or by `updatedAt` with `order: 'updated'`; then by id, in the order of its UTF-8 bytes (`collate "C"` in PostgreSQL).
- **Pages.** At most `limit` records. `cursor` gives the next page of the same query and is absent on the last one; a cursor of another query is refused.
- **Content.** Each `FoundRecord` has its key, its revision and its index, and its body only with `bodies: true`.
- **Damage.** `damaged` names the records that could not be read; the others are still returned.

`StoredRecord` is what `read` gives.

### Check your storage

`@lugos/testing/contracts` checks an implementation in two parts:

- `recordStorageContract(make)` gives the rules as test cases, in one process.
- `recordStorageRace(seed)` gives what each of several processes does, and the check of their common log. Most faults of a storage show only there.

## Non-goals

- No connection, client, ORM, server or dashboard.
- No rule of lugos in a storage: it never reads a body.
- No search in the content of records.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
