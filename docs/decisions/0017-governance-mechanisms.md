# ADR 0017 — Governance mechanisms (M14)

- **Status:** Accepted (2026-12-03, by the agent under the delegation of 2026-12-03 for M12 to M14: independent review 1 "revise", all findings applied; delta review "approve with changes", D1 to D8 applied; no blocking finding remains). Proposed the same day; revised the same day after independent review 1 (verdict "revise": B1, I1 to I6, M1 to M18, all applied; disposition in the private review notes). The agent may approve it under the delegation of 2026-12-03 (M12 to M14), after an independent review with no blocking finding; the status line will then record that review. The placement, the size targets, the core cap, the dependency rule and the metric names are the maintainer's (decisions, 3 Dec, "M14 placement, size targets, dependencies and metric names"); after the re-derived estimates he raised the four targets they passed, kept the full scope and left the per-request factories a follow-up (decisions, 3 Dec, "M14 sizes raised; tenancy factories deferred"), and the agent chose a hand-written propagator in tests (decisions, 3 Dec, "M14 review-1 decisions"). Section 14 holds the decided sizes; section 15 records the settled questions.
- **Decider:** the maintainer for the numbers of the contract (core cap, package targets), the new package and dependencies; the agent, under the delegation, for the design.
- **Sources:**
  - **Plan and earlier ADRs:**
    - the roadmap row M14 in `plan.md`, and the M14 specification;
    - [ADR 0002](0002-core-runtime-and-provider-contract.md): ports, failures as values, results derived from events;
    - [ADR 0003](0003-code-and-test-architecture.md): layers, pure domain, test doubles for lugos ports;
    - [ADR 0008](0008-durable-runs.md): the run store, leases and fencing, save points, `run_store_failed`, the approval store's audit trail (`answeredBy`, `answeredAt`);
    - [ADR 0009](0009-core-size-target.md): the 2,300-line core target, caps and tripwires, "never met by compressing code";
    - [ADR 0010](0010-mcp-client-and-otel.md): `@lugos/otel`, conventions `v0.1.0`, content off by default, "no global" (section 5), no fake `Tracer`;
    - [ADR 0013](0013-one-point-zero.md): what the public API is and how changes are classed;
    - [ADR 0015](0015-prompts-and-model-resilience.md) and [ADR 0016](0016-request-hook-and-context-control.md): a new package per concern, structural types shared by two packages with a type test, tripwires at 90 % of each increase, red evidence, counts of packages and guides;
    - `@lugos/rag`'s mandatory filter (ADR 0004): the in-tree precedent of a tenant restriction the caller cannot forget.
  - **The code at `badfabc`:**
    - `packages/core/src/ports/run-store.ts` (`RunStore`: `create`, `load`, `acquire`, `write`; "the store never reads a clock"), `ports/conversation-store.ts` (`load`, `append`), `ports/approval-store.ts` (`saveRun`, `loadRun`, `claimRun`, `put`, `get`, `answer`, `pendingFor`, `forRun`), `ports/vector.ts` (`deleteDocument` exists);
    - `packages/core/src/domain/events.ts` (`run.started`, `decision`, `interrupt`, `run.finished`, `run.error`), `runtime/loop.ts:77-117` (commands run in order, each `emit` yielded before the next command), `runtime/agent.ts:61-82` (`RunOptions.resume`, `approvals`, `conversation.store`, `durable`);
    - `packages/hitl/src/runtime/approvals.ts` (`ApprovalDesk`: `record`, `answer` with outcomes `ok`, `conflict`, `expired`, `missing`, `invalid`, `forbidden`; `resumeOptions`; `release`), `runtime/memory-run-store.ts`, `runtime/memory-store.ts`; `packages/testing/src/conversations.ts`, `store-contracts.ts`;
    - `packages/otel/src/runtime/traced.ts` (`TraceOptions`, the agent wrapper that owns the iteration), `domain/spans.ts` (the span fold, `gen_ai.response.time_to_first_chunk` set by the first delta while the `chat` span is open);
    - `packages/mcp/src/runtime/connect.ts:30-53,99-118` (`headers`, the `tools/call` parameters), `packages/a2a/src/runtime/connect.ts:89-99` (`headers` read at each request), `packages/provider-http/src/transport/credentials.ts` (`headers` resolved at each attempt);
    - `dependency-graph.json`, `scripts/lib/size.ts`.
  - **Standards and references, read on 2026-12-03** (legal texts cited as context for the mechanisms, never as a claim of compliance):
    - OpenTelemetry GenAI semantic conventions `v0.1.0`: `docs/gen-ai/client-inference.md`, `gen-ai-token-metrics.md`, `gen-ai-metrics.md`, `execute-tool.md`, `mcp.md` (context in `params._meta`);
    - OpenTelemetry propagators API; W3C Trace Context Level 1 (`traceparent`, `tracestate`; no personal data in `tracestate`);
    - MCP SEP-414, "request `_meta`" (Final): `traceparent`, `tracestate` and `baggage` keys in `params._meta`;
    - NIST SP 800-38D (GCM): 96-bit IVs, at most 2^32 invocations of one key with random IVs, 128-bit tags; NIST SP 800-88 Rev. 2 (cryptographic erase);
    - OWASP Logging Cheat Sheet: when, where, who and what; an interaction identifier; no keys, tokens or sensitive personal data in entries; structured entries;
    - Regulation (EU) 2016/679, articles 5(1)(c), 5(1)(e), 5(2), 15, 17 and 20 (storage limitation, erasure, access); Regulation (EU) 2024/1689 as amended, articles 12, 19(1) and 26(6) (automatic recording of events, retention of logs by providers and deployers);
    - the research notes, private, in `docs/context/local/m14/`.

## Context

M14 gives an application that embeds lugos the mechanisms its governance needs: forget a person, keep data no longer than it decides, separate tenants, record who decided what, keep stored content unreadable without its keys, and measure and correlate model calls. Eleven facts constrain the design.

1. **The store ports can only grow outside the core.** The maintainer set the M14 core cap to 0 lines (tripwire 10) and ruled that the new store methods are separate extension types, not required members of the published ports (decisions, 3 Dec). A required member would also break every caller-written adapter.
2. **Records carry no time of their own.** `RunRecord` and `ConversationExchange` hold no timestamp; only approval records do (`createdAt`, `answeredAt`, `expiresAt`). Lease decisions take `now` from the caller.
3. **Records carry no tenant and no subject.** Ids are lugos's (run ids, request ids) or the application's (conversation ids). The core's shell writes records through the port methods, which take no scope.
4. **Every store is built by the caller and handed to lugos.** `createApprovals({ store, runs })`, `RunOptions.conversation.store` and `RunOptions.durable` take the caller's objects; building one per request is cheap. `@lugos/elysia` and `@lugos/ag-ui` take one static desk and one static conversation store.
5. **Approval facts are spread over three places.** The event stream carries hook decisions other than `proceed`, interrupts and run ends; the answers of a resume are only in `RunOptions.approvals`. The desk sees who answered and every refused answer (`forbidden`, `invalid`, `expired`, `missing`, `conflict`), claims and releases. The Elysia plugin's own refusals (403, 404) happen before the desk, in the caller's hooks.
6. **A `decision` event names its hook and its decision only** (`events.ts:26`), and `proceed` emits nothing. A batch's `tool.call` events all precede its consults (`transition.ts:717-731`), and calls refused before the hook (unknown name, not offered, invalid JSON) are not consulted, so an event consumer cannot tell which tool call a tool hook's decision is about.
7. **A run is lazy and runs one command at a time.** `RunHandle` runs nothing until it is pulled (`run-handle.ts:9`), and the loop yields each `emit` before running the next command (`loop.ts:86-95`): `run.started` is yielded before a batch's tools start, `step.started` before the model call. A resumed segment executes its approved calls without new `tool.call` events (`spans.ts:197-205` gives them zero-length spans).
8. **A durable desk keeps no run state in the approval store.** Its `resumeOptions` reads the run record; when the run is still `interrupted` and its approval records are gone, it answers `unrecorded`, and re-recording `put`s fresh `pending` requests (`approvals.ts`). An answered or expired request would then be answerable again.
9. **Structured fields have typed slots.** `RunRecord.state`, `RunWrite.state` and `StoredRun.state` are `SerializedRunState` and `ApprovalRecord.elicitation` is `Elicitation`, so an encrypting wrapper cannot put a ciphertext there without a type assertion, which the package rules forbid. Every other content field is `JsonValue` or `string`.
10. **WebCrypto is everywhere lugos runs**, with no import; `check-deps` forbids any reference to `crypto` outside a package's `ambient` files (`scripts/lib/deps.ts:50`).
11. **OpenTelemetry metrics and propagation need no SDK at run time.** `@opentelemetry/api` (a peer, `^1.9.0`) has `Meter`, histograms, counters, `advice.explicitBucketBoundaries` (since 1.7) and `TextMapPropagator`. `@lugos/otel` makes no context active and reads none (ADR 0010, "no global"). The outbound paths already read headers per request (`provider-http` at each attempt, `connectMcp` and `connectA2a` at each request); MCP puts trace context in `params._meta`, which `headers` does not reach.

## Decisions

### 1. Placement and the graph

| Piece | Package |
|---|---|
| Managed store types (section 2), `scoped`, `forget`, audit wrappers, encrypting wrappers | `@lugos/governance` (new, the 16th) |
| Managed memory run and approval stores | `@lugos/hitl` (`memoryRunStore`, `memoryApprovalStore`) |
| Managed memory conversation store; lifecycle contracts; the opaque-field contract | `@lugos/testing` |
| GenAI metrics; the trace carrier | `@lugos/otel` |
| `_meta` trace context on `tools/call` | `@lugos/mcp` |
| Nothing | `@lugos/core`, `provider-http`, `a2a`, `elysia`, `ag-ui` |

**`@lugos/governance`** depends on the core and on `@lugos/hitl`, whose `ApprovalDesk`, `DurableDesk` and `AnswerOutcome` types the desk wrapper needs (the maintainer allowed hitl types). Its `src/` imports hitl with `import type` only, so no hitl code runs from it; hitl is still a dependency in its `package.json`, because the types appear in its API. `@lugos/hitl` and `@lugos/testing` cannot import it, so they declare the managed shapes structurally, and a type test in `@lugos/governance` assigns their memory stores to its types and its types to the contracts' parameters, as ADR 0015 §2 and ADR 0016 §9 did. Its graph entry:

```json
"@lugos/governance": {
  "lugos": ["@lugos/core", "@lugos/hitl"],
  "external": [],
  "test": ["@lugos/testing"],
  "layers": ["domain", "runtime"],
  "pure": ["domain"],
  "ambient": ["runtime/cipher.ts"]
}
```

`runtime/cipher.ts` is the only file of the package that may reference `crypto` at all (fact 10): random IVs, key checks, `encrypt` and `decrypt` all live there, and the wrappers call its `seal` and `open`. Times come from a `Clock` option whose default is the core's `systemClock`. Sizes are in section 14.

### 2. Managed stores: extension types outside the core

A **managed store** is an adapter of a core store port that also implements the lifecycle methods. Each of its methods, core ones included, takes an optional last argument `scope`; the core's shell and the desk never pass it, so they work on the unscoped records, or on a scoped view (section 4). Every managed store names its kind.

```ts
type RecordLabels = Readonly<Record<string, string>>
type Scope = { readonly tenant?: string; readonly labels?: RecordLabels }

type ListQuery = {
  readonly limit: number // an integer from 1 to 1,000
  readonly cursor?: string // opaque, from the previous page
  readonly labels?: RecordLabels // every given label equal
  readonly updatedBefore?: number // updatedAt < this
  readonly updatedAfter?: number // updatedAt ≥ this
  readonly status?: readonly RunRecord['status'][] // run stores only
}
type StoreSummary = {
  readonly id: string
  readonly updatedAt: number
  readonly labels: RecordLabels
  readonly status?: RunRecord['status'] // run stores only
}
type ListPage = { readonly items: readonly StoreSummary[]; readonly cursor?: string }
type PruneQuery = {
  readonly before: number // finite
  readonly limit?: number // an integer from 1 to 1,000
  readonly status?: readonly ('ended' | 'interrupted')[] // run stores only; default ['ended']
}

interface Lifecycle {
  delete(id: string, scope?: Scope): Promise<{ readonly kind: 'ok' | 'missing' }>
  prune(query: PruneQuery, scope?: Scope): Promise<{ readonly deleted: readonly string[] }>
  list(query: ListQuery, scope?: Scope): Promise<ListPage>
}

interface ManagedRunStore<State = SerializedRunState> extends Lifecycle {
  readonly kind: 'run'
  create(record: RunRecordOf<State>, scope?: Scope): Promise<{ readonly kind: 'ok' | 'conflict' }>
  load(runId: string, scope?: Scope): Promise<RunRecordOf<State> | undefined>
  acquire(runId, version, lease, now, scope?): /* as RunStore, with RunRecordOf<State> */
  write(runId, lease, update: RunWriteOf<State>, scope?): Promise<{ readonly kind: 'ok' | 'lost' }>
}
interface ManagedApprovalStore<State = SerializedRunState, Ask = Elicitation> extends Lifecycle {
  readonly kind: 'approval'
  // the eight ApprovalStore methods, each with `scope?` last, over StoredRunOf<State>,
  // RunClaimOf<State>, ApprovalRecordOf<Ask> and ApprovalWriteOf<Ask>
}
interface ManagedConversationStore extends Lifecycle {
  readonly kind: 'conversation'
  load(conversationId: string, query: { readonly last: number }, scope?: Scope): Promise<readonly ConversationExchange[]>
  append(conversationId: string, exchange: ConversationExchange, scope?: Scope): Promise<void>
}
```

- **Assignable to the core ports.** With its default type arguments, `ManagedRunStore` is assignable to `RunStore` (the trailing `scope` is optional; `kind` and the lifecycle methods are extra members), and likewise for the other two, so a managed store goes wherever a store goes today. `RunRecordOf<State>` is `RunRecord` with `state: State`.
- **Why the type parameters.** They give an encrypting wrapper a typed slot for a ciphertext (fact 9): its inner store is `ManagedRunStore<JsonValue>` and `ManagedApprovalStore<JsonValue, JsonValue>`. An adapter written over the default types may map structured fields to columns; it cannot be the inner store of an encrypting wrapper, and the opaque-field contract (section 5) says so at run time. No type assertion is needed anywhere.
- **What the store keeps besides the record.** A managed store keeps, next to each record, its `tenant`, its record labels and its **`updatedAt`**: the time of its last write, read from a `Clock` given to the adapter at construction, as a database column with a default of the current time would. Every write (`create`, `acquire`, `write`, `saveRun`, `claimRun`, `put`, `answer`, `append`) stamps it. **No lease decision reads that clock**: `acquire` still decides with the caller's `now`. `prune({ before })` compares the caller's `before` with times of the adapter's clock, so the two clocks should agree, and `list`'s cursor guarantee (section 3) assumes the adapter's clock never goes back; the README says both.
- **Record labels** are the caller's metadata: string keys and string values, JSON-safe, never read by lugos (the name keeps them apart from a prompt's labels, ADR 0015). They are written when a record is created through a scope that has labels (a run's `create`, an approval's `put` and `saveRun`, a conversation's first `append`) and never change afterwards. They are not a partition: a read by id ignores them. They are how a caller finds "every record about subject `u1`".
- **Validation.** A `tenant` that is the empty string, a `limit` outside its range, a non-finite time, or a cursor the adapter did not issue rejects with `LugosConfigError` in lugos's adapters and wrappers; the contracts require a rejection.
- **"Search" means `list`.** A list takes a closed set of filters on clear fields and returns summaries, never states, inputs or outputs. Full-text and semantic search over content are not port methods: they need an index, and they cannot work over encrypted content (follow-up).
- **Other ports.** `VectorPort` already deletes by document, its tenant restriction is `@lugos/rag`'s mandatory filter, and a vector cannot be encrypted without losing similarity: no extension in M14. `PromptSource` and `ModelCache` are the caller's stores with the caller's lifetimes; the README says that a model cache holds model output, which is content.

### 3. Delete, prune and list, port by port

| | Run store | Approval store | Conversation store |
|---|---|---|---|
| **Unit** | one run record, its journal included | one run id: its stored run (`saveRun`) and every approval record whose `runId` it is | one conversation, every exchange |
| **`delete(id)`** | `ok`, or `missing`; also under a live lease (below) | `ok` when any part existed, else `missing` | `ok`, or `missing` |
| **`prune({ before })`** | records whose `updatedAt < before` and whose status is in `status` (default `['ended']`); a `running` record never | units **that hold a stored run**, whose last `updatedAt < before`, and that hold no `pending` record with `expiresAt > before` | conversations whose last append is before `before` |
| **`list`** | one summary per record, with `status` | one summary per run id | one summary per conversation |

- **`prune` returns the ids it deleted**, so that a caller can delete what depends on them (below).
- **A durable run's approvals go only after its run record** (fact 8). An approval store's `prune` skips a unit with no stored run, which is exactly a durable desk's unit; a durable run's approvals are deleted by `delete(runId)` once its run record is ended and pruned, or deleted. The documented sweep is: `runs.prune(…)`, then `approvals.delete(id)` for each id it returned, under the same scope, then `approvals.prune(…)` for the desks without durable runs, then `conversations.prune(…)`. `forget` follows the same order (section 4). After either, `resumeOptions` for a removed run answers `missing`, never `unrecorded`, so no answered or expired request can be decided again. A caller who deletes in another order breaks that guarantee, and the README says so.
- **Deleting a running run is allowed.** Erasure is the caller's explicit act and wins over an execution in progress: the lease holder's next `write` gives `lost` and its run ends with `lease_lost` (ADR 0008), and a recovery's `acquire` gives `missing`. `prune`, an automatic sweep, never touches a `running` record, so a stranded run is removed only by `delete`.
- **Approvals are deleted by run**, never one request alone: `answersFor` needs every request of a run.
- **A pending request that may still be answered is never pruned.** "Still answerable" is computed against `before`, not against a clock: a pending record whose `expiresAt ≤ before` had expired at the cut. Pruning a non-durable unit whose answers are all given but not yet resumed ends that resume (`missing`): the cut is the caller's.
- **`limit`** bounds the records one `prune` deletes; the caller loops until fewer than `limit` come back. Without it, the adapter deletes every match.
- **Order and cursor.** `list` orders by `(updatedAt, id)` ascending; the cursor is opaque and encodes the last pair returned. With a clock that never goes back, a traversal returns every record that exists and is not written during it exactly once; a record written during it moves forward and is returned at least once; a deleted one may be missing. Offsets are not offered: they skip or repeat under concurrent writes.
- **Idempotence.** `delete` twice gives `ok` then `missing`; `prune` twice deletes nothing the second time. A missing record is a value, never an error.

### 4. Tenant scope, scoped views, record labels and erasure by subject

- **The scope is explicit and optional.** `scope.tenant` partitions every method: a record written under tenant `A` is invisible under `B` and unscoped, the same id under two tenants names two records, and `list`, `prune`, `delete`, `pendingFor` and `forRun` see only their tenant. **An absent tenant is its own partition, never a wildcard**: no port method reads across tenants. A cross-tenant export is the caller's direct access to its own database.
- **`scoped(store, scope)`** returns a view of a managed store bound to one scope: the core port's methods plus the lifecycle methods, without the `scope` argument, each forwarding to the store with the bound scope and bound to the store, so an adapter written as a class keeps working. It has **one overload per kind** (run, approval, conversation), each with its own explicit forwarding, so no mapped type or type assertion is needed. **A view has no `kind`**: it cannot be scoped again or given to `encrypted`, and the types refuse both. A view is what the caller hands to `createApprovals`, `RunOptions.conversation` or a save port, once per request, where the tenant and the subject are known:

  ```ts
  const runs = scoped(runStore, { tenant, labels: { subject: user.id } })
  const desk = createApprovals({ store: scoped(approvalStore, { tenant, labels }), clock, runs: { store: runs, ids, leaseMs } })
  ```

  A tenant id is the caller's (the mandatory-filter pattern of `@lugos/rag`): lugos never derives it from a request.
- **Native scoping is allowed.** A database adapter implements `scope` as it likes (a column, row-level security, a schema per tenant); the contracts test isolation through the methods, not through a key layout.
- **`forget(stores, { labels, scope? })`** pages through `list({ labels })` of each given managed store and deletes each listed id, **runs first, then approvals, then conversations** (section 3), and returns the ids deleted per kind. Empty `labels` reject with `LugosConfigError`, so that a forgotten argument never erases a tenant. It is a mechanism: when to call it, and what to keep under a legal hold, are the caller's. It is not atomic with runs in flight: a run of the subject that ends afterwards appends to, and so re-creates, a deleted conversation; the README says to stop the subject's runs first. It reaches only what lugos stores: the caller's logs, traces, backups, vector store and model cache are outside it.
- **Per-request desks and stores in `@lugos/elysia` and `@lugos/ag-ui`** (a factory option instead of a static desk or conversation store) are a follow-up. Both packages already separate tenants through the caller's own ids and hooks (`canAnswer`, `assign`, the application's `conversationId`), and a static view per plugin instance works for a fixed tenant set; a factory touches the record, resume and queue paths of both packages (about 15 and 8 lines), and the maintainer left them a follow-up (section 15). The guide shows the direct path (`agent.run` with per-request views) and one plugin per tenant.

### 5. Memory adapters and contracts

- **`memoryRunStore(options?)`** and **`memoryApprovalStore(options?)`** (`@lugos/hitl`) and **`memoryConversationStore(options?)`** (`@lugos/testing`) take ~~`{ clock?: Clock }` (default `systemClock`)~~ `{ clock: Clock }`, required, and return managed stores; their behaviour is unchanged when no scope is passed. *Amended 2026-12-03 (decisions, 3 Dec, "M14: the memory stores' clock is required"): the core exports no system clock and hitl has no file allowed to read time, so a default would need a gate change; called without options, each function still returns the plain store it returned before M14, so existing callers are unchanged.* `memoryApprovalStore.toJSON` and `fromJSON` carry tenants, record labels and times; a JSON form written before M14 still loads, as unscoped records with no labels and `updatedAt` 0. The run and approval stores are generic in their state (and ask) slots, so that `memoryRunStore<JsonValue>()` can be the inner store of an encrypting wrapper.
- **Contracts in `@lugos/testing/contracts`**, new functions so that the existing contracts stay unchanged: `runStoreLifecycleContract`, `approvalStoreLifecycleContract`, `conversationStoreLifecycleContract`, each taking a factory of managed stores and returning `ContractCase`s for deletion, pruning, listing and tenant isolation (sections 3 and 4). One shared set of cases runs over a per-kind fixture (how to write a record, how to read it back through each method), so that the three contracts state one rule set; isolation is checked through every method of each port.
- **`opaqueFieldContract`**: an adapter whose state and ask slots hold `JsonValue` keeps any JSON object or string there, deep-equal after a JSON round trip. This is the contract case for adapters that map objects to columns: such an adapter fails it, and cannot hold sealed records.
- The cases of the existing `runStoreContract`, `approvalStoreContract` and `conversationStoreContract` do not change.

### 6. The audit sink

**Entry.** One shape for every source, JSON-safe (strings, numbers and booleans only, absent fields omitted), after OWASP's when, who, what and an interaction identifier:

```ts
type AuditEntry = {
  readonly type:
    | 'run.started' | 'approval.applied' | 'hook.decision' | 'approval.raised' | 'run.ended' // auditedAgent
    | 'approval.requested' | 'approval.answered' | 'run.claimed' | 'resume.refused' | 'run.released' // auditedDesk
    | 'store.deleted' | 'store.pruned' // audited stores
  readonly at: number // the wrapper's Clock, milliseconds
  readonly actor?: string // who: the wrapper's actor, the answering actor or the asker
  readonly tenant?: string
  readonly agent?: string
  readonly runId?: string // correlation: run, request and tool call ids
  readonly requestId?: string
  readonly callId?: string
  readonly toolName?: string
  readonly effect?: Effect
  readonly hook?: HookName // hook.decision only
  readonly store?: 'run' | 'approval' | 'conversation'
  readonly id?: string // the record a store entry is about
  readonly outcome?: string // approved, edited, denied, expired, forbidden, invalid, missing, conflict, deny, guide, interrupt, a stop reason, error, ok
  readonly code?: string // a reason code: an error code, a not-ready reason, decline or cancel, outcome_unknown
  readonly resumed?: boolean
  readonly count?: number
  readonly before?: number
  readonly reason?: string // free text, only with content: 'entry'
}
type AuditSink = (entry: AuditEntry) => void | Promise<void>
type AuditOptions = {
  readonly sink: AuditSink
  readonly clock?: Clock
  readonly actor?: string // who starts or resumes the runs, deletes or prunes: the wrapper is built per request
  readonly tenant?: string
  readonly content?: 'none' | 'entry'
}
```

- **No content and no secret by default.** An entry never holds a tool input, an edited input, an elicitation's message or content, a model message, an output, a key or a credential. Free-text reasons (an answer's reason, a request's reason, a hook's reason or feedback) are content: they are added as `reason` only with `content: 'entry'`. Codes are not content.
- **`auditedAgent(agent, options)`**, built like `tracedAgent`: it owns the iteration, so a consumer that breaks out or reads only `result` is still audited.
  - **A resume's entries are written before the first pull.** Because a run is lazy (fact 7), when `RunOptions.resume` is set the wrapper writes `run.started` (`resumed: true`, `runId` from the state, `agent`, `actor`) and one `approval.applied` per request of `resume.approvals`, with the answer `RunOptions.approvals` gives it (`outcome` `approved`, `edited` when an input is given, or `denied`; `code` an elicitation's `decline` or `cancel`), before it pulls the inner run once. Keys of `RunOptions.approvals` that name no request of the state are not audited: the core ignores them.
  - **A new run's `run.started`** (`resumed: false`) is written when the inner `run.started` event is pulled, before it is yielded: nothing has run yet (fact 7).
  - Then one `hook.decision` per `decision` event, with `hook` and `outcome` (its kind). **The tool call is not named**: the event does not say which call a tool hook decided about (fact 6), and naming it would take core lines under a cap of 0. A model hook's decision has no call anyway. The README states the limit; the denied call's later `tool.result` carries its id.
  - One `approval.raised` per `interrupt` request (request id, tool call id and name, effect, `code: 'outcome_unknown'` for an unknown-outcome request), and `run.ended` (`outcome` the stop reason, or `error` with `code` the error's code).
- **`auditedDesk(desk, options)`**, returning a desk of the same type (a durable desk stays durable): `approval.requested` per record `record` writes (`outcome` `ok` or `conflict`, `actor` the asker); `approval.answered` for **every** `answer`, refused ones included (`outcome` the status written, or `expired`, `forbidden`, `invalid`, `missing`, `conflict`; `actor` the answering actor); `run.claimed` when `resumeOptions` is ready, `resume.refused` with `code` `pending`, `claimed`, `missing`, `unrecorded` or `ended` otherwise; `run.released` for `release`. `get`, `queue` and `runAgent` pass through.
- **`audited(store, options)`** for a managed store of any kind (one overload per kind): `store.deleted` for each `delete` (`id`, `outcome` `ok` or `missing`, `tenant` from the call's scope, `actor`) and `store.pruned` for each `prune` (`count`, `before`); every other method passes through, bound to the store, and gives no entry.
- **Coverage.** Every approval request (raised in the run, recorded at the desk), every answer the desk receives (written or refused), every resume (the claim at the desk, the start and the answers applied in the run) and every hook decision other than `proceed` gives an entry. **Not covered**, by design and in the README: refusals in the caller's own hooks before the desk (the Elysia plugin's 403 and 404); expiry, computed when read and never written (an expired request is audited when an answer to it is refused, `expired`, and when a resume applies it as `denied`); a resume whose answers do not fit its requests, which `agent.run` refuses synchronously with `LugosConfigError` before any entry (`agent.ts:232-235`); and the tool call a tool hook decided about (above).
- **Ordering.** Each wrapper awaits the sink before going on, so its entries reach the sink in the order of its operations and events; `auditedAgent` accepts an entry before it yields the event that caused it and before it pulls again. Across wrappers there is no total order: entries are correlated by run, request and tool call ids, and by `at`.
- **The sink is awaited, and a sink failure is fail-closed.** When the sink throws or rejects:
  - **`auditedAgent`, before the first pull of a resume:** the inner run is never pulled, so nothing of it runs and nothing is saved. The outer stream yields `run.started` (the state's `runId`) and then `run.error` coded `audit_failed`, whose message names the sink's error. The run stays as the desk left it, claimed or leased: the caller releases it (`desk.release`) and may resume again; a durable lease also expires on its own, so no durable run is ended by a sink outage; a non-durable claim (`claimRun`) never expires: the caller releases it with the version `loadRun` gives. The AG-UI handler releases a claim only when `agent.run` throws, so a caller serving resumes through it releases on `audit_failed` itself; the guide shows how (follow-up for the handler).
  - **`auditedAgent`, during a run:** the wrapper aborts the inner run and drains it, as `RunHandle.return` does, so the inner run saves its end (`aborted`; a durable run so aborted ends for good, as any aborted durable run does, ADR 0008) and nothing runs after the refused entry. The inner run's events after the refused entry are not yielded; the outer stream ends with `run.error` coded `audit_failed`. If the refused entry is `run.ended`, the inner run has already ended and keeps its end; the outer stream still replaces `run.finished` with `run.error` coded `audit_failed`.
  - **Why a `run.error` value and not a thrown iteration.** ADR 0002 makes expected outcomes values and keeps results folded from events: an outer stream that ends with `run.error` gives a `RunResult` whose `error` has code `audit_failed`, and every consumer (AG-UI, Elysia, evals) already handles `run.error`. A thrown iteration would break a streaming response midway.
  - **`auditedDesk.resumeOptions`** releases the claim it just made, then rejects with `LugosError('audit_failed')` carrying the sink's error as `cause`: a resume never starts unaudited and can be retried. If the sink also fails on that release, nothing records it, and the README says so. The desk's methods are not runs: they already reject on store failures.
  - **`auditedDesk.answer` and `record`, and the audited store methods,** reject with `audit_failed` after the operation took effect: the answer, the request or the deletion stands, and the caller learns that its entry is missing. The approval record itself (`answeredBy`, `answeredAt`) remains the durable trail of an answer; the Elysia resume then fails before `resumeOptions`, so no resume proceeds past an unaudited answer.

  *Why fail-closed.* A caller who prefers fail-open wraps its sink in one `try/catch`; fail-closed cannot be built from fail-open. Records that a regulation expects to be "automatically recorded" (Regulation (EU) 2024/1689, article 12, for the systems it covers) are better lost loudly than silently. Approvals already fail closed in lugos (a missing approvals hook is a configuration error). The cost is one awaited sink call per audited event, never per text delta.
- **Export.** JSONL is `JSON.stringify(entry) + '\n'`, which escapes line breaks; the guide shows it and an OpenTelemetry log record built by the caller. No log library is added.
- **Hash chaining is deferred** (follow-up): it needs one chain per sink, serialised appends and an anchor outside the process.

### 7. Encrypting store wrappers

**`encrypted(store, { keys })`**, with one overload per kind, wraps a managed store whose state and ask slots are `JsonValue` and returns a managed store of the default types. Records are sealed on the way in and opened on the way out, through `seal` and `open` of `runtime/cipher.ts`.

- **Cipher.** AES-256-GCM through WebCrypto, a random 96-bit IV per sealed value, the full 128-bit tag. No dependency. The plaintext is the UTF-8 of the value's JSON; opening parses it back, at a boundary authenticated by the tag and the associated data.
- **Envelope.** `{ v: 1, kid, iv, ct }`, with `iv` and `ct` (ciphertext and tag) in base64url and `kid` the key id **in clear**, so that a read finds its key after a rotation. A sealed `JsonValue` slot holds the envelope object; a sealed `string` slot holds the envelope's JSON text.
- **Associated data** binds each ciphertext to where it belongs: the UTF-8 JSON of `[v, kid, kind, tenant ?? null, id, field]`, with `kind` the store's kind, `id` the record's id (run id, request id, conversation id) and `field` the slot (`state`, `end`, `journal:<key>`, `input`, `editedInput`, `content`, `reason`, `requestReason`, `elicitation`, `input:<runId>`, `output:<runId>`). A ciphertext moved to another record, field, store kind or tenant, or relabelled with another key id, fails to open.
- **Keys are the caller's**, read at every operation, never cached, generated, stored or read from the environment by lugos:

  ```ts
  type KeyRing = {
    current(scope: Scope | undefined): Awaitable<{ readonly id: string; readonly key: CryptoKey }>
    byId(id: string, scope: Scope | undefined): Awaitable<CryptoKey | undefined>
  }
  ```

  `current` gives the key that seals; `byId` the key that opens. Both receive the call's scope. Reads, claims and writes of one record may carry different record labels (a view of another subject may read it), so a ring chooses keys by tenant or by key id only, never by label. One key per tenant makes deleting a tenant's key a cryptographic erase of its records (NIST SP 800-88 Rev. 2 describes the technique; whether it satisfies an obligation is the caller's legal question). A key from `current` that is not an AES-GCM 256-bit key with the `encrypt` usage, or a key from `byId` that is not one with the `decrypt` usage (a retired key may be decrypt-only), makes the operation reject with `LugosConfigError`; the README advises non-extractable keys.
- **Rotation is lazy.** New seals use `current()`. A write re-seals only the fields it writes: a run `write` carrying `state` re-seals the state, one carrying only a journal entry seals that entry; an approval `answer` re-seals the answer fields; `saveRun` re-seals the stored state. An ended run record never changes, so a retired key stays readable through `byId` until the records sealed under it are pruned or deleted. One key should not seal more than 2^32 values with random IVs (NIST SP 800-38D): the README says to rotate before that.
- **Failures are errors, never plaintext.** An unknown key id rejects with `LugosError('store_key_unavailable')`; a failed tag, changed associated data, or a value that is not an envelope where one is expected rejects with `LugosError('store_decrypt_failed')`. There is no plaintext pass-through mode. A rejection during a durable run's save point (a key ring that fails in `current`) reaches the save port, whose failures already end the run with `run_store_failed`; a rejection while loading (the desk's `resumeOptions`, a recovery's `acquire`) rejects to the caller, and a conversation load's ends the run with `conversation_failed`, as any store failure does today.

**What stays clear**, because a store compares, filters or orders on it, or because the audit needs it:

| Store | Clear | Sealed |
|---|---|---|
| Run | `runId`, `status`, `version`, `lease`; each journal entry's `key`, `attempt`, outcome `type`, outcome `usage`, `coded.code` and `threw.error.name`/`code`; `end.stopReason`, `end.error.name`/`code`; tenant, record labels, `updatedAt` | `state` (whole); journal `returned.value`, `coded.message`, `threw.error.message`; `end.output`, `end.error.message` |
| Approval | `requestId`, `runId`, `callId`, `toolName`, `effect`, `assignees`, `createdAt`, `expiresAt`, `status`, `answeredBy`, `answeredAt`, `action`, `outcomeUnknown`, `version`; a stored run's `version` and `claimed`; tenant, record labels, `updatedAt` | `input`, `editedInput`, `content`, `reason`, `requestReason`, `elicitation` (whole); a stored run's `state` |
| Conversation | the conversation id, each exchange's `runId`; tenant, record labels, `updatedAt` | each exchange's `input` and `output` |

The README lists what the clear fields reveal (who is assigned, which tools ran, when, how many, the tokens a tool reported) and that a ciphertext's length reveals its plaintext's.

- **The same contracts pass.** `encrypted(memoryRunStore({ clock }), { keys })` passes `runStoreContract` and `runStoreLifecycleContract` unchanged, and likewise for the approval and conversation stores: the contracts compare what a read returns, which opening restores. Tests never compare ciphertexts, so random IVs need no seed.
- **Composition.** The documented order is `scoped(audited(encrypted(inner)), scope)`: the scope reaches every wrapper per call, so the associated data binds the tenant and the audit entries carry it. The types enforce the order, since a view has no `kind`.

### 8. GenAI metrics in `@lugos/otel`

`TraceOptions` gains **`meter?: Meter`**, the caller's, from its own provider. With it, `tracedAgent` creates the instruments below once, when it is called, with the bucket advice of `v0.1.0`, and a second fold over the same events records them; durations use the same clock as the spans, so a metric equals its span's duration, as the conventions ask. Without it, no instrument is created and nothing is recorded.

Attribute sets, by name: **inference** = `gen_ai.operation.name` (`chat`), `gen_ai.provider.name`, `gen_ai.request.model`, with the values of the step's `chat` span; **agent** = `gen_ai.operation.name` (`invoke_agent`), `gen_ai.agent.name`, `gen_ai.request.model`; **tool** = `gen_ai.tool.name`, `gen_ai.agent.name`.

| Instrument (`v0.1.0`) | Kind, unit | Recorded | Attributes |
|---|---|---|---|
| `gen_ai.client.inference.duration` | histogram, `s`, buckets 0.01 to 81.92 | per model call, from `step.started` to the end of its `chat` span | inference, plus `error.type` when the model call failed |
| `gen_ai.client.inference.time_to_first_chunk` | histogram, `s`, same buckets | when the span's first delta arrives (as `gen_ai.response.time_to_first_chunk`); never with held text or no delta | inference |
| `gen_ai.client.inference.time_per_output_chunk` | histogram, `s`, same buckets | per later delta while the span is open, from the previous one | inference |
| `gen_ai.client.inference.operation.input_tokens`, `.output_tokens` | histograms, `{token}`, buckets 1 to 67,108,864 (×4) | per model call with exact usage | inference |
| `gen_ai.client.inference.usage.input_tokens`, `.output_tokens`, `.cache_read.input_tokens`, `.cache_write.input_tokens` | counters, `{token}` | each strictly positive exact count | inference, plus `gen_ai.token.modality: 'unknown'` |
| `gen_ai.client.inference.usage.reasoning.output_tokens` | counter, `{token}` | each strictly positive exact count | inference |
| `gen_ai.invoke_agent.duration` | histogram, `s`, buckets 0.1 to 86,400 | per execution, `run.started` to its end | agent, plus `error.type` on `run.error` |
| `gen_ai.invoke_agent.inference_calls`, `.tool_calls` | histograms, `{inference_call}`, `{tool_call}`, buckets 1 to 128 | per execution: the `step.started` events; the tool calls executed (below) | agent |
| `gen_ai.execute_tool.duration` | histogram, `s`, buckets 0.01 to 81.92 | per tool call with a `tool.call` in the execution, to its `tool.result` | tool, plus `error.type` for an error result |

- **Resumed tool calls.** A resumed execution runs its approved calls with no `tool.call` event (fact 7). Each such call's `tool.result` counts in that execution's `tool_calls`, but records no `execute_tool.duration`: its span is zero-length, and the conventions tie the metric to the span's duration, so a zero would bias the histogram. The README says so.
- **A deliberate departure from `v0.1.0`.** The conventions say the per-operation token histograms SHOULD be recorded for every inference, failed ones included, with 0 when no usage was received. lugos records them, and the counters, **only for exact usage**: an estimated usage (a worst case lugos charged, not a count, which a model call that failed before its reply finished has) records no token measurement; exact usage is recorded whatever follows the model call, an incomplete reply's included (amended 2026-12-03, decisions "M14 T11"). A 0 for a call that may have consumed tokens would bias the percentiles low, and an estimate is not a provider's count; ADR 0010 already keeps estimates off span attributes. The README and `docs/standards.md` record the departure.
- **Modality is `unknown`**: lugos's `Usage` has no split by modality, and the conventions require `unknown` when the modality cannot be determined.
- **Usage reported by a tool** (M13), outside a `chat` span, is not an inference and records no inference instrument; it still adds to the agent span's totals.
- **Times are read when the consumer pulls** (`traced.ts:107`), as for spans: time to first chunk and time per chunk include the consumer's back-pressure. The README says so.
- **Not emitted:** `gen_ai.client.operation.duration` (the conventions exclude it for these operations), the embeddings, server, remote-agent (`gen_ai.client.invoke_agent.duration`) and MCP client metrics: lugos traces none of those operations (follow-up for MCP).
- **Cardinality.** No metric attribute holds a run id, a conversation id, a tenant, a record label or a caller attribute (`runAttributes` stays on spans).
- **Tests** use a hand-written structural `Meter` that records the instruments created and each measurement, as the maintainer decided (no metrics SDK, dev included).

### 9. Trace propagation through an explicit per-run carrier

The caller's outbound requests (model calls through `provider-http`, A2A requests, MCP `tools/call`) should carry the W3C context of the span lugos opened for them. The propagator is the caller's `TextMapPropagator`; lugos never uses the global one, never makes a context active and never reads the active one, so ADR 0010's "no global" rule stands unchanged.

- **The carrier.** `traceCarrier(propagator)` returns a per-run object with `headers(): Readonly<Record<string, string>>`, which injects the carrier's current context into a plain object through `propagator.inject`. Only `tracedAgent` sets that context: `TraceOptions.carrier?: (options: RunOptions<Context>) => TraceCarrier | undefined` picks the carrier of each run (for example from the caller's run `context`), and the wrapper sets it, as it folds each event, to **the open `chat` span, else the agent span, never a tool span**. The tool calls of a batch start after every `tool.call` of the batch was yielded and their spans opened, so "the most recent span" would parent each request to a sibling's span; the agent span is their true common parent. A carrier that no run has filled gives `{}`. `tracedAgent` clears the carrier when the run's agent span ends, so it then gives `{}`. One carrier must not serve two concurrent runs.
- **Wiring, all the caller's.** A per-run model (`RunOptions.model`, the agent's id) whose `provider-http` `headers` returns `carrier.headers()`; an MCP connection's new `meta` reading the carrier from the run `context` it receives; an A2A connection's `headers` reading a carrier it closes over, which carries the right context only when the connection is made per run. The README states each limit, and that the trace of a run made without a carrier is unchanged.
- **MCP's carrier.** The HTTP headers of `connectMcp` cover the HTTP exchange only, so `connectMcp` gains **`meta?: (ctx: ToolContext) => Readonly<Record<string, string>>`**, whose keys are set in `params._meta` of each `tools/call` request, every round included (SEP-414 and `mcp.md` of `v0.1.0`; keys unprefixed). A key that the protocol reserves (`progressToken`, or one whose prefix has `modelcontextprotocol` or `mcp` as its second label, `io.modelcontextprotocol/` included; amended 2026-12-03, decisions "M14 T11") makes the call fail with a `LugosConfigError` naming it, reported as a failed tool call, as `connectA2a` refuses headers that lugos sets itself. Without `meta`, requests are unchanged.
- **No spike is needed.** The carrier is set synchronously by the fold that already opens the spans, read synchronously by the caller's callbacks, and depends on no async context, so it behaves the same on every runtime; the propagation task's first test is its feasibility check. A propagation through an active context (the caller's registered context manager) was considered and rejected below.
- **Privacy.** `tracestate` and `baggage` are whatever the caller's propagator writes; the README says that both leave the process, and that W3C forbids personal data in `tracestate`.
- **Tests** use the SDK tracer already in the dev dependencies for real span contexts, and a hand-written W3C propagator, by the same rule as the `Meter` (no new dependency, dev included). It is a double of an interface lugos does not own, an exception to `packages/AGENTS.md` that the maintainer's decision makes for the `Meter` and that the agent extended to the propagator by the same rule (section 15).

### 10. Policies stay the caller's

lugos ships mechanisms only. There is no default retention period, no sweep, timer or scheduler (the caller calls `prune` from its own job), no role, no rule on who may delete or answer, no key, no default tenant, and no environment variable. `prune` without a finite `before` and `forget` without record labels reject. The documentation cites the legal texts above as context for why a mechanism exists (storage limitation, erasure, access, automatic recording and retention of logs) and makes **no claim of compliance or certification**: lugos is a library, and those obligations fall on the controller, provider or deployer of a system, who chooses the periods, holds and roles. Two of them pull in opposite directions (erasure and storage limitation against keeping logs for at least six months), which is why the periods are parameters.

### 11. Tests

- **Isolation as a property.** Besides the contract cases, a seeded loop (`seededRandom` from `@lugos/testing`, no new dependency) runs 200 random interleavings of writes, reads, lists, deletes and prunes across three tenants and the unscoped partition, through `scoped` views over one memory store of each kind; each tenant's observable state equals a per-tenant model.
- **End to end.** An `examples/` test runs a durable agent with an approval through `scoped(audited(encrypted(memory)))` stores and an audited desk, kills it after a save point, recovers and resumes it, then forgets its subject.
- **Red evidence.** Each capability's first test is observed failing at `badfabc` and recorded in `docs/context/usage/m14-red-evidence.md`, checked by `scripts/test/m14-evidence.test.ts`, as M12 and M13 did.
- **Counts.** A new package changes every count and list of packages from 15 to 16, the entry-point count of `scripts/test/aliases.test.ts` by one, and FR-GD1 (M9) and its deliverable D-2 from 15 to 16 guides; `scripts/lib/size.ts` gains the governance target and the raised targets. These follow this ADR; they are not gates edited to turn green.

### 12. Errors

Three `LugosError` codes, each with a glossary row: `audit_failed` (a sink refused an entry; the desk and store wrappers reject with it and a `cause`, `auditedAgent` ends its stream with a `run.error` that has it), `store_key_unavailable` (no key for an envelope's key id), `store_decrypt_failed` (a sealed value failed to open, or a clear value stood where a sealed one was expected).

### 13. What the README and guide say

The READMEs of governance, hitl, testing, otel and mcp, and the governance guide, document the additions and these limits: a deleted running run ends with `lease_lost`; a durable run's approvals go after its run record, in the documented order; after a sweep, only a durable desk refuses to re-record a removed run's interrupts, and re-recording a non-durable run's interrupts is the caller's explicit act; `forget` is not atomic with runs in flight and reaches only lugos's stores; the audit gaps of section 6 (Elysia's own refusals, expiry, unfit answers, the tool call of a tool hook's decision) and its fail-closed behaviour (release a refused resume; a run aborted mid-way ends `aborted`); the two clocks of `prune` and the monotonic clock `list` assumes; what clear fields and ciphertext lengths reveal; keys chosen by tenant or key id only, key retirement and the 2^32 limit; a model cache and a vector store are not covered; the departure from the conventions on failed and estimated token measurements; resumed tool calls without a duration; back-pressure in chunk times; tool requests parented to the agent span; the carrier wiring and its A2A limit; `baggage` leaves the process; no compliance claim.

### 14. Sizes

Non-test lines as `bun run size` counts them; passing a tripwire stops the work for a decision (ADR 0009). The first draft's estimates were too low (review 1, I5): they were re-derived line by line from the code at `badfabc`, with the real size of what exists (the existing `approvalStoreContract` is 238 lines for 11 cases, `runStoreContract` 129 for 8, `conversationStoreContract` 92 for 5; `memoryRunStore` 42, `memoryApprovalStore` 59, `memoryConversationStore` 14; `tracedAgent`'s runtime 120) and M13's observed ratios (tools 1.6 times its estimate, otel 1.75, core 1.0, context 0.7). Four estimates passed the targets of 3 Dec; the maintainer raised those four targets and kept the full scope (decisions, 3 Dec, "M14 sizes raised; tenancy factories deferred"). Each tripwire is 90 % of the target, or of the increase for the existing packages.

| Package | At `badfabc` | Target / tripwire (decided 3 Dec) | Estimate (range) |
|---|---|---|---|
| core | 2,201 | 2,300; M14 cap 0 / 2,211 | 0 |
| governance | — | ~~**900** / **810**~~ **1,100** / **1,055** (amendment below) | 800 (720 to 900) |
| testing | 1,448 | ~~**2,050** / **1,990**~~ **2,300** / **2,215** (amendment below) | 1,968 (1,900 to 2,050) |
| hitl | 880 | ~~**1,050** / **1,033**~~ ~~**1,200** / **1,168**~~ **1,300** / **1,258** (amendment below) | 1,012 (990 to 1,030) |
| otel | 426 | **650** / **628** | 596 (575 to 626) |
| mcp | 370 | 400 / — | 382 |

**Itemised.**
- **governance (800):** scope, record labels, queries, summaries, page and prune types 30; the three managed types with their generic record shapes 95; audit entry, options, sink, key ring and envelope types 45; `scoped` with three overloads 45; `forget` 30; `audited` stores 35; the audit entry fold (events and answers to entries, content option) 75; `auditedAgent` (iteration, entries before the first pull, abort and drain, the final `run.error`) 95; `auditedDesk` (five methods, release on failure) 60; `runtime/cipher.ts` (base64url, associated data, seal, open, key checks, envelope guard, errors) 70; `encrypted` run store (state, journal and end variants, lifecycle forwarding) 70, approval store (eight methods, record fields, stored run) 85, conversation store and the overloads 40; index 25.
- **testing (+520):** the managed `memoryConversationStore` 46; a paging helper (cursor, order, filters, validation) 25; the shared lifecycle cases (deletion 2, pruning 3, listing 4, isolation 6, invalid queries 1: 16 cases at about 17 lines, the measured rate of the existing contracts) 270; per-kind fixtures exercising every method (run 40, approval 75, conversation 30) 145; `opaqueFieldContract` 35; structural parameter types and exports 40, less shared imports.
- **hitl (+132):** `memoryRunStore` from 42 to about 78 (scope keys, stamps, labels, delete, prune returning ids, list); `memoryApprovalStore` from 59 to about 130 (two keyed tables, stamps, delete by run, prune by run with the stored-run and pending rules, list per run, generic slots, the JSON form and the old form's loading); a paging helper 25.
- **otel (+170):** the 14 instruments with their bucket advice 30; the metric fold (chat timing, chunks, exact-usage rule, per-tool starts, per-execution counts, resumed calls, error types, the three attribute sets) 80; recording 20; options 5; the carrier (type, factory with `inject` and setter, setting it from the fold, the per-run option) 35.
- **mcp (+12):** `meta` and the reserved-key check.

**Reductions, not taken.** Had the targets stayed, the ordered options were: for governance, moving encryption to a 17th package (about −280) or dropping the encrypted conversation store, `forget`, the audited stores and `scoped` (about −140 together); for testing, checking isolation through fewer methods (−60) and folding the opaque-field contract (−15); for hitl, moving the managed memory stores to governance (about −130); for otel, dropping the chunk-time histograms and the per-execution counts (−33). If a package nears its tripwire during the work, these are the first options put to the maintainer.

### 15. Settled questions

- **Sizes:** the four raised targets of section 14, full scope (maintainer, decisions, 3 Dec, "M14 sizes raised; tenancy factories deferred").
- **Per-request factories in `@lugos/elysia` and `@lugos/ag-ui`:** a follow-up, not M14 (same row).
- **Test double of an OpenTelemetry interface:** a hand-written W3C propagator, by the rule the maintainer set for the `Meter` (agent, decisions, 3 Dec, "M14 review-1 decisions").

## Alternatives rejected

- **Optional members on the core ports.** Discoverable, but core lines against a cap of 0, and an optional member is easy to forget; the maintainer chose extension types.
- **Timestamps, a tenant or record labels in `RunRecord`, `ConversationExchange` or `RunOptions`.** Core lines; an adapter clock gives the same `updatedAt` without them.
- **A `call` on the `decision` event**, so that `hook.decision` names its tool call. One or two core lines against a cap of 0; the gap is documented instead.
- **A tenant prefix inside ids** (`tenant\0id`). Nothing forces a caller to add it, a forgotten prefix reads across tenants, and a database adapter cannot index or restrict on it as well as on a column.
- **A `scope` parameter in the core ports.** Every core signature, the desk and the save port would carry it.
- **A wildcard scope** (an unscoped read returning every tenant). It would make a forgotten scope a cross-tenant read.
- **Deleting one approval request**, or **pruning a durable run's approvals by age.** The first breaks the resume of its run; the second makes a decided request answerable again (fact 8).
- **A refusal to delete a leased run.** It would block an erasure behind any long execution; the lease holder already stops safely with `lease_lost`.
- **Offset pagination.** Skips or repeats under concurrent writes.
- **Full-text, semantic or state-path search in the ports.** An index per store, impossible under encryption, and coupled to the state's shape.
- **Audit only through store wrappers.** They see writes only: refused answers, decisions and resumes would be missed.
- **A desk option `onAudit` in `@lugos/hitl`.** It would see the same facts as the desk wrapper, in a package with no room.
- **A fire-and-forget sink with `onError`.** Fail-open cannot be made fail-closed by the caller (section 6).
- **A thrown iteration on a sink failure.** It breaks a streaming response midway and departs from ADR 0002's values; a final `run.error` does neither.
- **Stopping the pull without draining on a sink failure.** The inner run would save no end and stay `running` until its lease expires, then be recovered and run on unaudited.
- **OpenTelemetry log records for audit.** A new dependency; the caller builds them from entries.
- **Hash chaining, Merkle trees, HMAC per entry in M14.** Each needs an anchor or a key policy outside the process; deferred.
- **A type assertion to put a ciphertext in a `SerializedRunState` slot.** Forbidden by the package rules; the generic slots (section 2) do it honestly. **A placeholder state carrying the ciphertext in one of its JSON fields** was also considered: honestly typed, but it would make stored records lie about their meaning.
- **Sealing each string leaf of the state in place.** It keeps the shapes but leaks the structure (roles, tool names, counts), costs one encryption per leaf, and a field added to the core later would silently stay clear.
- **Deterministic encryption** for searchable fields. It leaks equality; search runs on clear metadata only.
- **A plaintext pass-through for migration.** A silent downgrade path; a caller migrates by reading with the plain store and writing through the encrypted one.
- **Per-value keys derived with HKDF from a salt.** It lifts the 2^32 limit of one key, at the cost of a format and a key-derivation step; rotation covers the limit for M14.
- **A metrics SDK or the core propagator package as dev dependencies.** The maintainer ruled out new dependencies, dev included.
- **The older metric names** (`gen_ai.client.token.usage`, `gen_ai.client.operation.duration` for inference). Not those of the pinned `v0.1.0`.
- **Recording 0 tokens for failed model calls**, as `v0.1.0` suggests. It biases the percentiles low for calls that may have consumed tokens (section 8).
- **Propagation through an active context** (`context.with` around each pull, `context.active()` in the headers callback). It works with static callbacks, but it amends ADR 0010's "no global" rule, propagates nothing when the caller registered no context manager, and depends on async context surviving async generators on every runtime, which would need a spike on four runtimes. The per-run carrier needs none of that.
- **"The most recently opened span" as a request's parent.** Parallel tool calls would be parented to a sibling's span (section 9).
- **A `tracedModel(port)` wrapper for propagation.** It cannot see the `chat` span `tracedAgent` opens, and would duplicate spans.
- **First-party database adapters.** Each needs a driver, a dependency the maintainer approves one by one; the contracts are the deliverable.

## Consequences

- `dependency-graph.json` gains the `@lugos/governance` entry of section 1; `scripts/lib/size.ts` gains the governance target and the raised targets of section 14; `scripts/test/size.test.ts` follows.
- New package files: `package.json` (exports, `files` with both licence files), `README.md`, `LICENSE`, `LICENSE.fr`, `tsconfig*.json`, `api/governance.d.ts`, its SBOM, `test/usage/` and `docs/guides/governance.md` with the five sections. The package joins the fixed version group.
- API snapshots grow: `api/hitl.d.ts` (the memory stores' options, generic slots and lifecycle methods), `api/testing.d.ts` (the managed conversation store, the lifecycle and opaque-field contracts), `api/otel.d.ts` (`meter`, `carrier`, `traceCarrier`), `api/mcp.d.ts` (`meta`), `api/governance.d.ts`. All are additions, minor (ADR 0013). `api/core.d.ts` does not change; ADR 0010 does not change.
- The approval store's JSON form (`toJSON`) gains tenants, record labels and times; an old JSON form still loads, as unscoped records with no labels and `updatedAt` 0.
- `docs/standards.md` gains the metrics of `v0.1.0` and the departure of section 8 in the OpenTelemetry row, W3C Trace Context, and SEP-414 in the MCP row; `design.md` gains the governance row.
- The glossary gains *managed store*, *store scope* (a tenant, distinct from OpenTelemetry's instrumentation scope), *record labels* (distinct from prompt labels), *scoped view*, *updated time*, *store summary* (and *list*: "search" as a list with closed filters), *prune*, *forget*, *audit entry*, *audit sink*, *audited agent*, *audited desk*, *encrypted store*, *envelope*, *key ring*, *sealed field*, *GenAI metrics*, *trace carrier*, and rows for `audit_failed`, `store_key_unavailable` and `store_decrypt_failed`.
- The READMEs and the guide say what section 13 lists.

## Follow-ups

Each gets a Beads ticket in T1:

- first-party database adapters, one per driver, each with the maintainer's yes (SQL with an injected client, a key-value store);
- hash-chained or signed audit entries, with the anchoring documented as the caller's;
- full-text and semantic search over conversations, as a caller's projection into its own index or vector store;
- per-request desk and conversation store factories in `@lugos/elysia` and `@lugos/ag-ui`; an `onAudit` option for the Elysia plugin's own refusals, and the AG-UI handler releasing a claim when a resumed stream ends with `audit_failed`;
- a `call` on the `decision` event, so that the audit names a tool hook's call, when a milestone has core room;
- a document listing for `VectorPort`, and an encrypting wrapper for `ModelCache`;
- MCP client metrics (`mcp.client.operation.duration`);
- per-value key derivation (HKDF) if a caller's key would exceed 2^32 seals.

## Amendment of 2026-12-03: the testing and hitl targets rise

The testing tripwire was passed during T3: the three lifecycle contracts, `opaqueFieldContract`, the structural managed shapes and the managed `memoryConversationStore` brought `@lugos/testing` to 2,203 non-test lines, +755 against the +520 estimated, past its 2,050 target; the hitl managed memory stores, written the same way, pointed to about 1,140 lines against 1,050 (decisions, 3 Dec, "M14 testing and hitl targets raised again"). The maintainer chose full contracts, nothing compressed:

- The testing target rises from 2,050 to **2,300** non-test lines, tripwire **2,215**.
- The hitl target rises from 1,050 to **1,200** non-test lines, tripwire **1,168**.
- Tripwires stay at 90 % of the increase from the M14 base (1,448 and 878). Passing one stops the work again for a new decision.

No code was compressed to fit, as ADR 0009 requires. The core and the other targets are unchanged.

A second pass the same day: the hitl managed memory stores (the structural shapes, tenant tables, paging and checks, the approval store's units by run id and its JSON form) brought `@lugos/hitl` to 1,216 non-test lines during T4, past the 1,168 tripwire. The maintainer raised the hitl target again, nothing compressed (decisions, 3 Dec):

- The hitl target rises from 1,200 to **1,300** non-test lines, tripwire **1,258** (90 % of the increase from 878).

A third pass the same day: during T7 the encrypting wrappers (`encrypted.ts` 280 lines, `cipher.ts` 79) brought `@lugos/governance` to 1,023 non-test lines, past its 900 target and its 810 tripwire. Moving encryption to its own package was weighed and set aside: the maintainer kept one package and raised its target, nothing compressed (decisions, 3 Dec):

- The governance target rises from 900 to **1,100** non-test lines, tripwire **1,055** (90 % of the increase from 646, its size before T7).

## Amendment of 2026-12-12: the references of M24 are sealed

[ADR 0030](0030-persistent-stores.md), section 4, adds three sealed fields to section 7: `parties` in a run, `approver` and `authorization` in an approval, each sealed whole under its own `field` name in the associated data. Their types hold no `JsonValue` slot, so the envelope's JSON text takes the place of a string: the `subject` of a party, the `reference` of an authorization. The clear `kind` is always `service` and the clear `type` always `sealed`. `answeredBy` stays clear. As for every sealed field, there is no plaintext pass-through.
