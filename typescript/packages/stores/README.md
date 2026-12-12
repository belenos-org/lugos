# @lugos/stores

> **Status: pre-alpha, not on npm yet: it is published with the next release.** Milestone M24, in progress: runs and approvals are kept in JSON files, or in your database through a small port. SQLite, PostgreSQL, conversations, tenants and purges are not here yet.

**Guide:** [Write a storage for your own database](https://github.com/belenos-org/lugos/blob/main/docs/guides/stores.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/stores/test/usage), one complete, runnable program per task, each run offline in CI.

## Purpose

A run that waits for a human, or that a crash stops, resumes only if its record outlives the process. This package keeps the runs and the approvals of lugos in files, or in your database ([ADR 0030](../../../docs/decisions/0030-persistent-stores.md), [M24](../../../docs/context/plan.md#m24--specification)).

- **Nothing to choose.** `openStores({ app: 'desk' })` gives the two stores that `createApprovals` of `@lugos/hitl` takes, in JSON files that a person can read.
- **Several processes of one machine can share them.** A change names the version it starts from. Of several processes that resume one run, one wins; of several answers to one request, one is kept.
- **Rules and storage are apart.** Versions, leases and the one final answer are written once, above a small port that knows none of them, `RecordStorage`. Any database can implement it, and a contract tells you whether it is right.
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

Give the two stores to the approval desk. A run that waits for a human then survives a restart: the next process calls `desk.resumeOptions(runId)`.

```ts
import { createApprovals } from '@lugos/hitl'
import { openStores } from '@lugos/stores'

// JSON files in ~/.local/state/desk/lugos; openStores(jsonStorage(folder)) picks the folder.
const { runs, approvals } = openStores({ app: 'desk' })
export const desk = createApprovals({
  store: approvals,
  clock: { now: () => Date.now() },
  runs: { store: runs, ids: { next: () => crypto.randomUUID() }, leaseMs: 30_000 },
})
```

[`keep-approvals-across-restarts.test.ts`](https://github.com/belenos-org/lugos/blob/main/typescript/packages/stores/test/usage/keep-approvals-across-restarts.test.ts) is the whole program: one process asks, a second one answers, a third one finishes the run.

## API surface

### `openStores(place, options?)`

Gives `Stores`: `{ runs, approvals }`, a `RunStore` and an `ApprovalStore` of `@lugos/core`, for `createApprovals({ store: approvals, runs: { store: runs, … } })`.

| `place` | Where the records go |
|---|---|
| `{ app: 'desk' }` | JSON files in the state folder of the user: `$XDG_STATE_HOME/desk/lugos`, or `~/.local/state/desk/lugos` when the variable is unset, empty or relative. Without a home directory it fails and asks for a folder |
| a `RecordStorage` | Where you decide: `jsonStorage(folder)`, or a storage of yours |

`StoresOptions`, all optional:

| Option | Default | What it does |
|---|---|---|
| `clock` | the system's | Dates the changes |
| `ids` | random | Names the changes, so that a store recognises its own when the storage cannot tell. Never the same id twice in one `openStores`; each one adds a random part, so ids in sequence may start again with the process |
| `onDamaged(records)` | nothing | Receives each `DamagedRecord` that `pendingFor` or `forRun` left out. An approval may wait there: tell a person |

A conflict, a lost lease or a missing record is an ordinary answer of the stores. These are errors:

| Error | `code` | What it means |
|---|---|---|
| `StoreBusy` | `store_busy` | Others changed the record at each of the 50 attempts. Nothing was changed: try later |
| `StoreUnknownOutcome` | `store_unknown_outcome` | Nobody can tell whether the change is done. Treat the run as after a crash: load it again, and recover it once its lease has expired |
| `StoreDamaged` | `store_damaged` | A record cannot be read. `file` names it, and with `key` and `revision` the storage can delete it. A store never gives an older state in its place |

### `jsonStorage(folder)`

A `RecordStorage` in JSON files. It creates the folder, readable by its owner only. It refuses at once a file system without hard links, a folder that belongs to another user than yours or root, or where others can write, since they could forge an answer (`chmod go-w`), and one where a link stands in the place of a `kind=…` folder.

- **One record is one folder**, and each change a new file, `12.json`. The last 8 stay: count 8 times the size of a record on the disk. A person can read the files; only lugos should write there. It ignores the files it did not write, and removes those in the folder of a record that it creates.
- **When an erasure is complete.** When `delete` answers `ok`, every file of the record is gone, and every draft there at that moment. If the process dies on the way, delete again: the mark's revision finishes the work and answers `moved`. One more step is needed: a process killed while it saved can leave a draft with the text of the record, even of a record that never existed or that was being deleted. `purgeMarks(kind, …)` removes the drafts that are more than one hour old, whatever the date given. Erasure is complete after such a call, made one hour after the last process that could save the record has stopped.
- **`ok` means that the file and its folder were flushed to the disk.** The tests kill processes at each step of a save. They do not cut the power, so what the disk itself promises is not tested.
- **Each call blocks the process** while the disk works: a few milliseconds for a record of 20 KB.
- **The files hold your records in clear**, messages and tool inputs included. Keep the folder out of your repository and of shared folders.
- **Several processes can purge at once.** None counts a mark twice, and none removes a record made since under the same id. A count can be one short when a new record replaces the mark at that moment, and `delete` can answer `unknown` when a purge removes its new mark at once, which an old purge date prevents.
- **Keep the folder in a volume**, not in a layer of a container image: an overlay file system cannot rename a folder that comes from a lower layer (`EXDEV`), so purges would fail there.
- **One machine only.** A network folder is not supported. Linux is tested; macOS and Windows are not.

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
- **A mark refuses late saves.** Without it, a process that was asleep brings purged content back. `purgeMarks` ends that protection, so its date must be older than any save still under way: revisions start again from 1, and a save older than the purge is accepted if the new record is at the revision it names.
- **The body is JSON text, kept as given.** Use a text column: a JSON column can refuse `\u0000` or change numbers.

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

### `RecordKey` and `RecordIndex`

A `RecordKey` is `{ kind, tenant?, id }`, compared byte for byte. An absent `tenant` is a partition of its own, never "every tenant". A `RecordIndex` is what can be searched: `status`, an optional `group` (such as the run of an approval), `labels`, `createdAt` and `updatedAt`, both any finite number.

### `RecordQuery`, `RecordPageOptions`, `RecordPage`, `FoundRecord` and `DamagedRecord`

- **Filters.** `status` (one of a list), `group`, `labels` (all equal), `updatedBefore` (exclusive) and `updatedAfter` (inclusive). A record must pass all that are given.
- **Order.** By `createdAt`, or by `updatedAt` with `order: 'updated'`; then by id, in the order of its UTF-8 bytes (`collate "C"` in PostgreSQL).
- **Pages.** At most `limit` records. `cursor` gives the next page of the same query and is absent on the last one; a cursor of another query is refused.
- **Content.** Each `FoundRecord` has its key, its revision and its index, and its body only with `bodies: true`.
- **Damage.** `damaged` lists the records that could not be read, each a `DamagedRecord`: `file` (a file or a row that a person can look for), `revision`, and `key` unless nothing readable names it. The others are still returned. `delete(key, revision, at)` removes a damaged one, unless its revision is 0: nothing is left but its folder, which you remove by hand.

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
