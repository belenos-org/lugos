# @lugos/governance

> **Status: pre-alpha, not published.** Milestone M14, in progress: this package holds the types of managed stores (stores that also delete, prune and list their records under a tenant scope), of the audit sink and of the key ring. The wrappers that use them (`scoped`, `forget`, `audited`, `auditedAgent`, `auditedDesk` and `encrypted`) come with the next tasks of the milestone.

**Guide:** [Governing what lugos stores and decides](https://github.com/belenos-org/lugos/blob/main/docs/guides/governance.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/packages/governance/test/usage), one complete, runnable program per task (type a store adapter as a managed store, write audit entries as JSON lines, keep your keys in a key ring), each run offline in CI.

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

`updatedAt` is the time of a record's last write, read from a clock the adapter is given at construction; `prune({ before })` compares the caller's `before` with it, so the two clocks should agree.

### Audit

`AuditEntry` (one JSON-safe shape, with `type`, `at`, `actor`, `tenant` and the run, request and tool call ids), `AuditSink` (`(entry) => void | Promise<void>`) and `AuditOptions` (`sink`, `clock`, `actor`, `tenant`, `content`). Entries hold no tool input, message, output, key or credential; free-text reasons only with `content: 'entry'`.

### Keys

`KeyRing` (`current(scope)` gives the AES-GCM 256-bit key that seals and its id, `byId(id, scope)` the key that opens) and `Envelope` (`{ v: 1, kid, iv, ct }`, the form of a sealed value). Keys are yours, read at every operation: choose them by tenant or key id, never by record labels.

## Non-goals

- No database adapter or driver; no default retention period, sweep, timer or scheduler; no role, key or tenant of its own.
- No full-text or semantic search: listing has closed filters on clear fields.
- No hash chain or signature on audit entries; no log library.
- No change to the core or its published ports.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
