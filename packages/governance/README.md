# @lugos/governance

> **Status: pre-alpha, not published.** Milestone M14, in progress: this package holds the types of managed stores (stores that also delete, prune and list their records under a tenant scope), of the audit sink and of the key ring, scoped views (`scoped`), erasure by subject (`forget`) and audited stores (`audited`). `auditedAgent`, `auditedDesk` and `encrypted` come with the next tasks of the milestone.

**Guide:** [Governing what lugos stores and decides](https://github.com/belenos-org/lugos/blob/main/docs/guides/governance.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/packages/governance/test/usage), one complete, runnable program per task (type a store adapter as a managed store, keep tenants apart and forget a subject, write audit entries as JSON lines, keep your keys in a key ring), each run offline in CI.

## Purpose

Gives an application that embeds lugos the mechanisms its governance needs ([ADR 0017](../../docs/decisions/0017-governance-mechanisms.md)): delete a record, prune records by age, list them with closed filters, separate tenants, record who decided what, and keep stored content unreadable without the caller's keys.

- **Outside the core.** A managed store is an adapter of a core store port (`RunStore`, `ApprovalStore`, `ConversationStore`) that also implements `delete`, `prune` and `list`, each method taking an optional last `scope`. With its default type arguments it is assignable to its core port, so it goes wherever a store goes today. The core and its ports do not change.
- **Mechanisms, not policies.** lugos ships no retention period, sweep, timer, role, key or default tenant: when to prune, what to keep, who may delete and which key seals what are yours.
- **No claim of compliance.** lugos is a library. The obligations of a regulation fall on whoever controls, provides or deploys a system, who chooses the periods, holds and roles; lugos makes no claim of compliance or certification.
- **Depends on `@lugos/core`, and on `@lugos/hitl` for types only.**

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/governance
```

## Minimal example

An audit sink that keeps entries as JSON lines. The sink is awaited by the audit wrappers, and a sink that throws makes the audited operation fail (fail-closed).

```ts runnable
import type { AuditEntry, AuditSink } from '@lugos/governance'

const lines: string[] = []
const sink: AuditSink = async (entry) => {
  lines.push(`${JSON.stringify(entry)}\n`)
}
const entry: AuditEntry = {
  type: 'store.deleted',
  at: 1_000,
  actor: 'ops',
  tenant: 'A',
  store: 'run',
  id: 'run-1',
  outcome: 'ok',
}
await sink(entry)
if (JSON.parse(lines[0] ?? '').id !== 'run-1') throw new Error('entry not written')
```

## API surface

### Managed stores

| Type | What it is |
|---|---|
| `ManagedRunStore<State>` | `RunStore`'s methods with `scope?` last, `kind: 'run'` and the lifecycle methods |
| `ManagedApprovalStore<State, Ask>` | `ApprovalStore`'s eight methods with `scope?` last, `kind: 'approval'` and the lifecycle methods; its unit is a run id (the stored run and every approval record of the run) |
| `ManagedConversationStore` | `ConversationStore`'s methods with `scope?` last, `kind: 'conversation'` and the lifecycle methods |
| `Lifecycle` | `delete(id, scope?)` gives `ok` or `missing`; `prune(query, scope?)` returns the ids it deleted; `list(query, scope?)` returns a `ListPage` |
| `Scope` | `{ tenant?, labels? }`: the tenant partitions every method, and an absent tenant is its own partition, never a wildcard; the labels are written on the records a call creates |
| `RecordLabels` | The caller's metadata on a record: string keys and values, never read by lugos |
| `ListQuery`, `ListPage`, `StoreSummary` | A page of summaries (`id`, `updatedAt`, `labels`, and `status` for runs), ordered by `(updatedAt, id)`, with an opaque cursor; filters on labels, times and run status |
| `PruneQuery` | `{ before, limit?, status? }`: records last written before `before`; a `running` run is never pruned |
| `RunRecordOf<State>`, `RunWriteOf<State>`, `StoredRunOf<State>`, `RunClaimOf<State>`, `ApprovalRecordOf<Ask>`, `ApprovalWriteOf<Ask>` | The core's record shapes with a state or elicitation slot of another type: with `JsonValue`, an adapter can hold sealed values |

`updatedAt` is the time of a record's last write, read from a clock the adapter is given at construction; `prune({ before })` compares the caller's `before` with it, so the two clocks should agree, and `list`'s cursor assumes the adapter's clock never goes back.

### Views, erasure and the deletion order

| Function | What it does |
|---|---|
| `scoped(store, scope)` | A view of a managed store bound to one `scope`: the core port's methods and the lifecycle methods, without the `scope` argument, each forwarding to the store as a method of the store. One overload per kind; the views are `RunStoreView`, `ApprovalStoreView` and `ConversationStoreView`, whose lifecycle methods are `ScopedLifecycle`. Build one per request and hand it to `createApprovals`, `RunOptions.conversation` or a desk's `runs`. A view has no `kind`: the types refuse to scope it again |
| `forget(stores, { labels, scope? })` | Pages through `list({ labels })` of each given store (`ForgetStores`: `runs`, `approvals`, `conversations`) and deletes each listed id, runs first, then approvals, then conversations; returns the ids deleted per kind (`Forgotten`). Empty `labels` reject with `LugosConfigError`, so that a forgotten argument never erases a tenant |
| `audited(store, options)` | The same managed store, whose `delete` gives a `store.deleted` entry (`id`, `outcome` `ok` or `missing`) and whose `prune` a `store.pruned` entry (`count`, `before`), with the tenant of the call's scope and the options' `actor`; every other method passes through and gives no entry |

- **A deleted running run ends with `lease_lost`.** Erasure is your explicit act and wins over an execution in progress: the lease holder's next write is lost. `prune` never touches a `running` record.
- **The deletion order.** A durable run's approvals go only after its run record: sweep with `runs.prune(…)`, then `approvals.delete(id)` for each id it returned, under the same scope, then `approvals.prune(…)` for desks without durable runs, then `conversations.prune(…)`. `forget` follows the same order. After either, a desk's `resumeOptions` for a removed run answers `missing`, never `unrecorded`, so no answered or expired request can be decided again; a durable desk then refuses to re-record the run's interrupts. Deleting in another order breaks that guarantee. Re-recording a non-durable run's interrupts after a sweep is your explicit act.
- **`forget` is not atomic with runs in flight**: a run of the subject that ends afterwards appends to, and so re-creates, a deleted conversation. Stop the subject's runs first. It reaches only what lugos stores: your logs, traces, backups, vector store and model cache are outside it.
- **Fail-closed.** When the sink fails, `delete` and `prune` reject with `LugosError` code `audit_failed` (its `cause` the sink's error) after the deletion took effect: the caller learns that the entry is missing.

### Audit

`AuditEntry` (one JSON-safe shape, with `type`, `at`, `actor`, `tenant` and the run, request and tool call ids), `AuditSink` (`(entry) => void | Promise<void>`) and `AuditOptions` (`sink`, `clock`, required, `actor`, `tenant`, `content`). Entries hold no tool input, message, output, key or credential; free-text reasons only with `content: 'entry'`.

### Keys

`KeyRing` (`current(scope)` gives the AES-GCM 256-bit key that seals and its id, `byId(id, scope)` the key that opens) and `Envelope` (`{ v: 1, kid, iv, ct }`, the form of a sealed value). Keys are yours, read at every operation: choose them by tenant or key id, never by record labels.

## Non-goals

- No database adapter or driver; no default retention period, sweep, timer or scheduler; no role, key or tenant of its own.
- No full-text or semantic search: listing has closed filters on clear fields.
- No hash chain or signature on audit entries; no log library.
- No change to the core or its published ports.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
