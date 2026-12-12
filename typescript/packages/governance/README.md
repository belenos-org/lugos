# @lugos/governance

> **Status: pre-alpha, not on npm yet: it is published with the next release.** Milestone M14: this package holds the types of managed stores (stores that also delete, prune and list their records under a tenant scope), of the audit sink and of the key ring, scoped views (`scoped`), erasure by subject (`forget`), audited stores (`audited`), the audited agent (`auditedAgent`), the audited desk (`auditedDesk`) and encrypting stores (`encrypted`); M20 seals inputs of content parts and tool content outcomes.

**Guide:** [Governing what lugos stores and decides](https://github.com/belenos-org/lugos/blob/main/docs/guides/governance.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/governance/test/usage), one complete, runnable program per task (type a store adapter as a managed store, keep tenants apart and forget a subject, audit who decided what, write audit entries as JSON lines, keep your keys in a key ring, seal stored content with your keys), each run offline in CI.

## Purpose

Gives an application that embeds lugos the mechanisms its governance needs ([ADR 0017](../../../docs/decisions/0017-governance-mechanisms.md)): delete a record, prune records by age, list them with closed filters, separate tenants, record who decided what, and keep stored content unreadable without the caller's keys.

- **Outside the core.** A managed store is an adapter of a core store port (`RunStore`, `ApprovalStore`, `ConversationStore`) that also implements `delete`, `prune` and `list`, each method taking an optional last `scope`. With its default type arguments it is assignable to its core port, so it goes wherever a store goes today. The core and its ports do not change.
- **Mechanisms, not policies.** lugos ships no retention period, sweep, timer, role, key or default tenant: when to prune, what to keep, who may delete and which key seals what are yours.
- **No claim of compliance.** lugos is a library. The obligations of a regulation fall on whoever controls, provides or deploys a system, who chooses the periods, holds and roles; lugos makes no claim of compliance or certification.
- **Depends on `@lugos/core`, and on `@lugos/hitl` for types only.**

## Install

Not on npm yet: it is published with the next release. Until then, use it from a clone of the repository, where the Bun workspace links `@lugos/governance` and the packages it depends on:

```sh
git clone https://github.com/belenos-org/lugos
cd lugos
bun install
bun run build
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
| `audited(store, options)` | The same managed store, whose `delete` gives a `store.deleted` entry (`id`, `outcome` `ok` or `missing`) and whose `prune` a `store.pruned` entry (`count`, `before`), with the tenant of the call's scope (none for an unscoped call, whatever the options' `tenant`: an absent tenant is its own partition) and the options' `actor`; every other method passes through and gives no entry |

- **A deleted running run ends with `lease_lost`.** Erasure is your explicit act and wins over an execution in progress: the lease holder's next write is lost. `prune` never touches a `running` record.
- **The deletion order.** A durable run's approvals go only after its run record: sweep with `runs.prune(…)`, then `approvals.delete(id)` for each id it returned, under the same scope, then `approvals.prune(…)` for desks without durable runs, then `conversations.prune(…)`. `forget` follows the same order. After either, a desk's `resumeOptions` for a removed run answers `missing`, never `unrecorded`, so no answered or expired request can be decided again; a durable desk then refuses to re-record the run's interrupts. Deleting in another order breaks that guarantee. Re-recording a non-durable run's interrupts after a sweep is your explicit act.
- **`forget` is not atomic with runs in flight**: a run of the subject that ends afterwards appends to, and so re-creates, a deleted conversation. Stop the subject's runs first. It reaches only what lugos stores: your logs, traces, backups, vector store and model cache are outside it.
- **Fail-closed.** When the sink fails, `delete` and `prune` reject with `LugosError` code `audit_failed` (its `cause` the sink's error) after the deletion took effect: the caller learns that the entry is missing.

### Audit

`AuditEntry` (one JSON-safe shape, with `type`, `at`, `actor`, `tenant` and the run, request and tool call ids), `AuditSink` (`(entry) => void | Promise<void>`) and `AuditOptions` (`sink`, `clock`, required, `actor`, `tenant`, `content`). Entries hold no tool input, message, output, key or credential; free-text reasons (an answer's, a request's, a hook's reason or feedback) only with `content: 'entry'`, in `reason`. The entries of the agent carry the `parties` of a durable run; `approval.answered` and `approval.applied` carry the `approver` and the `authorization`; a refusal of `authorize` is a `hook.decision` that names the `requestId`. These references are always written, and are personal data when a subject names a person: give your issuer's identifier, not a name or an address. An approval applied after its authorization has lapsed has the code `lapsed`.

| Function | Entries |
|---|---|
| `auditedAgent(agent, options)` | `run.started` (`resumed`), one `approval.applied` per request a resume answers (`approved`, `edited` or `denied`, `code` `decline` or `cancel`), `hook.decision` per hook decision other than `proceed` (`hook`, `outcome` its kind), `approval.raised` per interrupt (`code: 'outcome_unknown'` for an unknown outcome), `run.ended` (`outcome` the stop reason, or `error` with `code`). It owns the iteration, as `tracedAgent` does, so a consumer that breaks out or reads only `result` is still audited. Build it per request: `actor` is who starts or resumes the run |
| `auditedDesk(desk, options)` | `approval.requested` per record `record` writes (`outcome` `ok` or `conflict`, `actor` the asker), `approval.answered` for every answer, refused ones included (`outcome` the status written, or `expired`, `forbidden`, `invalid`, `missing`, `conflict`; `actor` the answering actor), `run.claimed` when `resumeOptions` is ready, `resume.refused` otherwise (`code` `pending`, `claimed`, `missing`, `unrecorded` or `ended`), `run.released` per `release`. A durable desk stays durable; `get`, `queue` and `runAgent` pass through |

- **Ordering.** Each wrapper awaits the sink before going on: `auditedAgent` accepts an entry before it yields the event that caused it and before it pulls again. A resume's `run.started` and `approval.applied` entries are written before the inner run is first pulled, as a run is lazy. Across wrappers there is no total order: correlate entries by run, request and tool call ids, and by `at`.
- **Fail-closed.** A sink that throws or rejects stops what it audits. Before a resume's first pull, the inner run is never pulled: the outer stream is `run.started` then `run.error` coded `audit_failed`, and the run stays claimed or leased, as the desk left it: release it (`desk.release`) and resume again when nothing can have run, that is when the resume is durable or approves no tool call (`@lugos/ag-ui`'s handler applies this rule to the `release` you give it). A non-durable resume that approved a tool call may have run it before the refusal: release its claim only after checking that it did not. During a run, the inner run is aborted and drained, so it saves its end (`aborted`; a durable run so aborted ends for good), and the outer stream ends with `run.error` coded `audit_failed` instead of the events after the refused entry. `auditedDesk.resumeOptions` releases the claim it just made, then rejects with `LugosError` code `audit_failed` (its `cause` the sink's error); if the sink also fails on that release, nothing records it. `answer` and `record` reject with `audit_failed` after the operation took effect: the approval record (`answeredBy`, `answeredAt`) remains the durable trail. To fail open instead, wrap your sink in a `try`/`catch`.
- **Not covered, by design.** Refusals in your own hooks before the desk (an HTTP plugin's 403 and 404); expiry, which is computed when read (an expired request is audited when an answer to it is refused, `expired`, and when a resume applies it as `denied`); a resume whose answers do not fit its requests, which `agent.run` refuses synchronously before any entry; and the tool call a tool hook decided about: a `decision` event does not name its tool call, so `hook.decision` has no `callId` (the denied call's later `tool.result` carries it).
- **Export.** One JSON line per entry is `JSON.stringify(entry) + '\n'`, which escapes line breaks.

### Keys and encryption

`KeyRing` (`current(scope)` gives the AES-GCM 256-bit key that seals and its id, `byId(id, scope)` the key that opens) and `Envelope` (`{ v: 1, kid, iv, ct }`, the form of a sealed value). Keys are yours, read at every operation: choose them by tenant or key id, never by record labels.

| Function | What it does |
|---|---|
| `encrypted(store, { keys })` | The same managed store over an inner store whose state and ask slots are `JsonValue` (`memoryRunStore<JsonValue>`, `memoryApprovalStore<JsonValue, JsonValue>`, a conversation store), returning a store of the default types (`EncryptOptions` is `{ keys }`). It seals on the way in and opens on the way out: a run's state, its journal outcomes (value or message) and its end (output or error message); a run's `parties`; a request's `input`, `editedInput`, `content`, `reason`, `requestReason`, `elicitation`, `approver` and `authorization`, and the stored run's state; an exchange's input (a text, or its parts with any image or PDF bytes and URLs) and output; a journal outcome of tool content (`attached`) is sealed whole, value and parts. Ids, statuses, versions, times, leases, `answeredBy`, assignees, labels and tenants stay clear, so the inner store still compares, filters and orders. A sealed party is stored as `{ kind: 'service', subject: <envelope> }` and a sealed authorization as `{ type: 'sealed', reference: <envelope> }`: their clear `kind` and `type` say nothing. To search by one of them, copy an opaque reference to a label. A record without them opens as before; one that holds them in clear is refused (`store_decrypt_failed`), like any clear value where a sealed one is expected Lifecycle methods pass through |

- **The cipher.** AES-GCM with a 256-bit key through WebCrypto, a random 96-bit IV per sealed value and the full 128-bit tag. The associated data binds each ciphertext to its key id, store kind, tenant, record id and field: a sealed value moved to another record, field, tenant or store kind does not open. A sealed value is an `Envelope`, or its JSON text in a string slot.
- **Refusals.** A value that does not open (changed, moved, clear where a sealed one is expected, an IV that is not 12 bytes) rejects with `LugosError` code `store_decrypt_failed`, never a plaintext; a key id `byId` does not know rejects with `store_key_unavailable`. A key that is not AES-GCM 256-bit with the usage needed rejects with `LugosConfigError`. A ring that rejects at a durable run's save point ends the run with `run_store_failed`.
- **Rotation.** Each write seals the fields it writes with `current(scope)`; reads open each value with `byId(kid, scope)`, so older values open as long as their key does, and a decrypt-only key is enough to read. Nothing is cached: deleting a tenant's keys makes its records unreadable.
- **Order.** Wrap as `scoped(audited(encrypted(store)))`: views bind the scope, the audit sees the clear ids, and only the inner store holds sealed values.
- **What stays visible.** What the store compares stays clear (ids, statuses, versions, times, leases, assignees, labels, tenants), and a ciphertext's length follows its plaintext's: a short answer and a long one can be told apart.
- **Key limits.** Choose keys by tenant or key id only: a key chosen by record labels may be asked for through a view of another subject. Retire a key (stop returning it from `current`, keep it in `byId` while its values must open) before it seals 2^32 values, the limit of random 96-bit IVs under one AES-GCM key.
- **Not covered.** A model cache and a vector store are not wrapped; your logs, traces and backups are outside it.

## Non-goals

- No database adapter or driver; no default retention period, sweep, timer or scheduler; no role, key or tenant of its own.
- No full-text or semantic search: listing has closed filters on clear fields.
- No hash chain or signature on audit entries; no log library.
- No change to the core or its published ports.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
