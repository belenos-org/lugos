# ADR 0008 — Durable runs: run store, leases, idempotency keys and task statuses (M5)

- **Status:** Accepted (agent, under the delegation, 2026-11-30, after an independent review: revise, then approve with changes C1 to C6). Proposed and revised the same day (B1 to B3, I1 to I8, M1 to M10, then C1 to C6 and M-d1 to M-d6 applied; see *Revision of 2026-11-30*).
- **Decider:** the agent, under the delegation of 2026-11-29 (19:33) and the clarification rule of 2026-11-30 (11:05). No question is left to the maintainer (see *Pending maintainer decisions*); the roadmap amendment of section 12 is reported in the milestone report, as M4 did.
- **Sources:**
  - [roadmap row M5](../context/plan.md#milestones-and-exit-criteria) and the [M5 specification](../context/plan.md#m5--specification);
  - [decisions](../context/decisions.md) 23:06, 23:20 and 23:45 of 2026-11-29; 01:15, 08:40, 11:05 (G4, G5), 12:30 and 16:31 of 2026-11-30;
  - Beads `lugos-nhn` ("Remaining for M5: claim leases, claim expiry and a deadline for stranded claims");
  - [ADR 0001](0001-foundations.md) (package rules, section 7), [ADR 0002](0002-core-runtime-and-provider-contract.md) (state machine; section 2, `run.started` first; section 6, resume and id normalisation), [ADR 0003](0003-code-and-test-architecture.md), [ADR 0004](0004-tools-retrieval-approvals-scorers.md) (type-only ports, "one store per concern", claims, TTL without timer), [ADR 0006](0006-protocols-and-elysia.md) (detached resumed runs, resume order), [ADR 0007](0007-trusted-conversation.md) (conversation commit point, `release`, sections 3 and 6);
  - M5 research of 2026-11-30 (`/tmp/m5/research.md`) and its independent review (`/tmp/m5/review.md`), with primary sources fetched the same day:
    - MCP Tasks, the official extension `io.modelcontextprotocol/tasks` (SEP-2663), repository `modelcontextprotocol/ext-tasks` at commit `cc9aaac` (2026-11-04): `specification/2026-07-28/tasks.md` lines 114, 155-159, 235-250, 300, 340, 406 and 837, and `packages/ext-tasks/schema/v2/schema.ts` lines 31-36;
    - A2A, repository `a2aproject/A2A` tag `v1.0.1` (commit `3303592`), `specification/a2a.proto` lines 187-208;
    - Temporal (`temporalio/documentation` `4114a80`: activity idempotency, heartbeat timeouts), DBOS (`dbos-inc/dbos-docs` `016d34a`: one checkpoint per step, a checkpointed step is never re-executed), Restate (`restatedev/documentation` `de0378c`: journaled results replayed), M. Kleppmann, *How to do distributed locking* (2016: fencing tokens; clocks give no safety), IETF draft `Idempotency-Key` header.

## Context

The roadmap asks M5 for a run store port with leases, idempotency keys for `write` and `external` tools, and run statuses mapped to MCP tasks and A2A task states. The research found, in the tree at `10cc7f6`:

- **A run's state is saved only when it interrupts.** `interrupt()` serializes the state and attaches it to each `interrupt` event (`core/src/domain/transition.ts:594-599`); no other command produces a `SerializedRunState` (`core/src/domain/run-state.ts:21-35`). `restoreRunState` rebuilds a batch only from the pending tool calls of an interrupt (`run-state.ts:156-189`). A new run killed by a process death is lost, with whatever its tools already did.
- **Claims never expire.** `ApprovalStore` holds `StoredRun { state, version, claimed }` (`core/src/ports/approval-store.ts:51-55`), with no owner and no expiry. The desk claims a run by compare-and-set (`hitl/src/runtime/approvals.ts:123-142`) and gives the claim back only when `agent.run` throws on a resume (`approvals.ts:144-147`, ADR 0007, section 6). A resumed run is detached from the client (ADR 0006, section 4); if its process dies, the run stays claimed, every later resume gets 409 (`elysia/src/runtime/plugin.ts:163`), and the only way out, resuming from a copy of the interrupt state, runs every approved tool call again. The READMEs document this risk "until M5" (`packages/hitl/README.md:152`, `packages/elysia/README.md:142`, `README.md:227` and `:302`).
- **A finished resumed run is never marked finished.** The stored run stays claimed with its old interrupt state, so `claimed` means both "running" and "finished".
- **A request without a record resumes as denied.** `answersFor` (`hitl/src/domain/requests.ts:162-181`) turns a request that has no approval record into a denial. Today a client cannot see such a request, because AG-UI announces an interrupt only once recorded (ADR 0006, section 4); with saved interrupts, a process that dies between the save and the record would leave one.
- **Tools have no idempotency key.** `ToolContext` is `{ context, signal, step, callId, answer? }` (`core/src/ports/tool.ts:9-16`); `callId` comes from the model or the provider and is not unique across runs. `Tool.effect` (`tool.ts:32`) already tells `write` and `external` from `read`. `defineTool` copies only the fields `ToolDefinition` lists (`tools/src/runtime/define-tool.ts:17-28`).
- **The conversation append is not idempotent.** `conversationStoreContract` (`testing/src/store-contracts.ts:484` on) checks order, `last` and isolation, not a repeated `runId`. ADR 0007, section 3, leaves "making `append` idempotent per `runId`, for a retried commit after a crash" to M5.
- **What a crash does at each shell command** (`core/src/runtime/loop.ts:61-96`, commands at `transition.ts:89-107`): `emit`, `load-conversation` and `check-output` repeat safely; `consult` re-runs the caller's hook and mints a new interrupt `requestId` (`loop.ts:118`); `call-model` spends tokens and a repeat may give another reply; `run-tools` (up to `maxParallelTools`, default 4, at once: `agent.ts:160`, `loop.ts:202-226`) leaves the outcome of a `write` or `external` call **unknown** when the process dies between `execute` and the outcome being fed back; `append-conversation` repeated stores a duplicate.
- **Practice** is at-least-once execution plus deduplication by the callee with a stable key, checkpoints at step boundaries, and leases with fencing. "Exactly once" holds only for a step whose outcome was checkpointed; a step that died in flight has an unknown outcome, which practitioners either retry with the same key, when the callee deduplicates, or hand to a human. Leases give liveness; only fencing gives safety, because clocks and pauses cannot be trusted (Kleppmann).
- **The standards.**
  - **MCP Tasks.** `tasks.md:114` declares `status: "working" | "input_required" | "completed" | "cancelled" | "failed"`; `schema.ts:31-36` declares the same five values in another order (`working`, `input_required`, `completed`, `failed`, `cancelled`). The sets are equal. `completed` "includes tool calls that returned results with `isError: true`", and `failed` "**MUST NOT** be used for non-JSON-RPC errors" (`tasks.md:157-158`, `:837`); `completed` means "results are available in the `result` field" (`:157`).
  - **A2A 1.0.1.** `TaskState` is `TASK_STATE_UNSPECIFIED` (0), `TASK_STATE_SUBMITTED` (1), `TASK_STATE_WORKING` (2), `TASK_STATE_COMPLETED` (3), `TASK_STATE_FAILED` (4), `TASK_STATE_CANCELED` (5), `TASK_STATE_INPUT_REQUIRED` (6), `TASK_STATE_REJECTED` (7) and `TASK_STATE_AUTH_REQUIRED` (8) (`a2a.proto:187-208`); COMPLETED, FAILED, CANCELED and REJECTED are terminal, INPUT_REQUIRED and AUTH_REQUIRED are interrupted; the JSON form is the enum name.
- **Sizes** (non-test lines, `scripts/report-size.ts`, 2026-11-30): core 1,750 of 2,000; hitl 608 of 700; testing 1,131 of 1,200; ag-ui 551 of 600; elysia 314 of 400.

## Decisions

### 1. The run store port

- **A new port, `RunStore`, type-only in `@lugos/core`** (`core/src/ports/run-store.ts`), separate from `ApprovalStore`, as ADR 0004 decided ("workflow suspension gets its own port"). It lives in the core because its contract suite lives in `@lugos/testing`, which depends on the core only. `ApprovalStore` does not change: third-party approval stores keep working, and an application that does not need durable runs pays nothing.
- **The record**, one per run, JSON-safe:

  ```ts
  type Lease = { readonly owner: string; readonly version: number; readonly expiresAt: number }
  type JournalEntry = {
    readonly key: string
    /** The approval that allowed this attempt: the `requestId` of an approved unknown-outcome request. */
    readonly attempt?: string
    /** Absent while the tool call's outcome is unknown. */
    readonly outcome?: Extract<ToolOutcome, { readonly type: 'returned' | 'coded' | 'threw' }>
  }
  type RunEnd =
    | { readonly stopReason: StopReason; readonly output?: JsonValue }
    | { readonly error: SerializableError }
  type RunRecord = {
    readonly runId: string
    readonly state: SerializedRunState
    readonly status: 'running' | 'interrupted' | 'ended'
    readonly end?: RunEnd
    readonly version: number
    readonly lease?: { readonly owner: string; readonly expiresAt: number }
    readonly journal: readonly JournalEntry[]
  }
  type RunWrite = {
    readonly state?: SerializedRunState
    readonly status?: RunRecord['status']
    readonly end?: RunEnd
    /** Replaces the journal entry with the same key, or adds it. */
    readonly entry?: JournalEntry
    /** The renewed expiry, or `null` to release the lease. */
    readonly expiresAt: number | null
  }
  interface RunStore {
    create(record: RunRecord): Promise<{ readonly kind: 'ok' | 'conflict' }>
    load(runId: string): Promise<RunRecord | undefined>
    acquire(
      runId: string,
      version: number,
      lease: { readonly owner: string; readonly expiresAt: number },
      now: number,
    ): Promise<
      | { readonly kind: 'ok' | 'conflict'; readonly record: RunRecord }
      | { readonly kind: 'missing' }
    >
    write(
      runId: string,
      lease: Pick<Lease, 'owner' | 'version'>,
      update: RunWrite,
    ): Promise<{ readonly kind: 'ok' | 'lost' }>
  }
  ```

- **`RunEnd.output`** is the run's output as JSON data, the same value a conversation exchange stores (the text; the end tool's value; with an output schema, the parsed answer before any transform). A server that reads a record can therefore serve the result an MCP `completed` task promises (`tasks.md:157`), and a recovery that finds the run ended returns it. With an output schema that transforms its value, `RunEnd.output` is the parsed answer **before** the transform, so it differs from `RunResult.output`; the `hitl` README says so next to the status table.
- **Semantics** (the contract suite checks each; conflicts and lost leases are values, never exceptions):
  - `create` stores a new record and returns `conflict`, writing nothing, when the `runId` exists.
  - `acquire` is a compare-and-set: it succeeds only when `version` is the record's current version, the record's status is not `ended`, and the record has no lease or its `expiresAt ≤ now`. It increments `version`, sets the lease and the status `running`, and returns the record. `now` is passed in: **the store never reads a clock**.
  - `write` applies `update` only when the record exists, is not `ended`, and holds a lease whose `owner` and the record's `version` equal the given ones. It never changes `version`. Otherwise it returns `lost` and writes nothing. This is **fencing**: `version` is the fencing token, since only `acquire` increments it.
  - **Concurrent writes** of distinct journal entries under the same lease both persist: an adapter that reads, modifies and writes the whole record must not lose one (a contract case runs them with `Promise.all`).
  - An `ended` record never changes again.
- **The memory implementation**, `memoryRunStore()`, lives in `@lugos/hitl`, next to `memoryApprovalStore` (section 10). A durable store (a database adapter) is the application's. *(2026-12-12: [ADR 0030](0030-persistent-stores.md) changes this last sentence. lugos will ship persistent stores in `@lugos/stores`; an application can still bring its own.)*

### 2. The save port and save points

- **A save point** is a point where a run writes its record, so that a process death after it loses nothing written before it. Save points are decisions about run state and event order, so **`transition()` issues every one of them**, journal writes included, as a `save` command; the shell only executes it.
- **The core does not talk to the run store.** It talks to a narrower port, also type-only in the core:

  ```ts
  type Save =
    | { readonly point: 'created' | 'model' | 'reply' | 'interrupt'; readonly state: SerializedRunState }
    | { readonly point: 'begin' | 'settle'; readonly entry: JournalEntry }
    | { readonly point: 'end'; readonly state: SerializedRunState; readonly end: RunEnd }
  interface SavePort {
    /** The journal the run starts with: empty for a new run, the record's for a resume. */
    readonly journal: readonly JournalEntry[]
    save(save: Save): Promise<{ readonly kind: 'ok' | 'lost' }>
  }
  ```

  `RunOptions.durable?: SavePort`. **Misuse answers `lost`, never throws:** a `desk.durableRun()` port reused for a second run or used for a resume, and a resume port used for a new run, answer `lost` to their first unfitting save, so the run ends with `lease_lost`. `@lugos/hitl` implements it over a `RunStore` (section 8): turning a save into `create` or `write`, holding and renewing the lease, minting the owner. Everything in the shell that is not a decision therefore lives in `hitl`, and the core keeps its budget for decisions (section 10).
- **The save points**, and nothing else:
  1. **created**: a new run's record, with status `running` and the run's first state, created **before `run.started` is emitted**, the analogue of MCP's "durably created" rule (`tasks.md:300`);
  2. **model**: before each `call-model`, the state with the call's worst-case usage (`saved.worstCase`), so that a recovery charges a model call lost in flight;
  3. **reply**: once a reply is kept (after `afterModel` proceeded, or when no middleware implements it), **before** the held `text.delta` is emitted, before its tool calls start and before its output is decided, so that the tool calls, and so their idempotency keys, are frozen;
  4. **begin** and **settle**: around `execute` of each `write` or `external` tool call (section 4);
  5. **interrupt**: the interrupt state, with status `interrupted`, releasing the lease, before the `interrupt` events are emitted;
  6. **end**: on **every** terminal outcome (`end`, `max_steps`, `budget`, `denied`, `aborted` and `run.error`), status `ended` with `RunEnd` (the stop reason and output, or the error), releasing the lease, **after** the conversation append and **before** the terminal event is emitted. Two exceptions write nothing, because the lease is gone or the store failed: `lease_lost` and `run_store_failed` (below).
- `read` tool calls, hooks and `check-output` are not saved: a recovery runs them again (at-least-once, documented).
- **One code path with or without a store.** Without `durable`, the shell answers each `save` at once with `saved` and writes nothing, so the events of a run are identical with and without a store. With it, the shell calls `durable.save` and feeds back `saved` or `lease-lost`; a `save` that **rejects or throws** is turned, at the port boundary, into `store-failed`, which ends the run with **`run.error` code `run_store_failed`**, a value, without any further save: the record stays `running`, so the run is recoverable once its lease expires.
- **A run has at most one save in flight.** The transition that issues a `save` issues no command after it; it continues when `saved` comes back, and tool outcomes that arrive meanwhile wait in the run state. Concurrent writes to one record therefore come only from different executions (a paused owner and its successor) or from the desk; `runStoreContract`'s concurrent-write case is defensive, for adapters that read, modify and write a whole record. **Once the run is finished, the shell starts no queued command but `emit`.** So no command starts after a lost lease or a failed store.
- **A save is never abortable** once issued, like a started append (ADR 0007, section 3): the shell's abort check before commands (`loop.ts:80`) does not apply to it, and an abort is observed at the next abortable command. A run store that never settles therefore holds its run, abort included; its timeout is the adapter's, as for any port. A run whose signal had already aborted when it starts saves nothing and ends `aborted`, as today.
- **A lost or conflicting created save** still keeps ADR 0002's order: `run.started` is emitted, then `run.error` (`lease_lost`).
- **The serialized state** gains one optional field and stays version 1, by the precedent of `endOutput` and `conversation` (ADR 0007): `saved?: { point: 'created' | 'model' | 'reply'; worstCase?: Usage }`, the save point a checkpoint was written at; an interrupt state has none. A state with `saved` is a **checkpoint**; resuming one without `durable` throws `LugosConfigError`, because without the journal a recovery could run a `write` tool again.
- **Cost:** two writes per step, plus two per `write` or `external` tool call, plus one at creation and one at the end. DBOS writes one checkpoint per step for the same guarantee; the reply save is the price of frozen keys.

### 3. Leases

- **Owner.** A lease owner id comes from `IdGen` and is minted **per execution**, never per process: two executions in one process never share a lease. `hitl` mints it, from the desk's `ids`, for a new run (`desk.durableRun()`) and for a resume or a recovery (`acquire` in `resumeOptions`).
- **Expiry needs no timer.** A lease has expired once `expiresAt ≤ now`, the rule ADR 0004 uses for request TTLs. `expiresAt` is `clock.now() + leaseMs`, with the desk's `Clock`. Nothing runs on import or on creation (FR-C4).
- **`leaseMs` has no default** and must be a positive integer, else `LugosConfigError`. It must exceed **the longest gap between two save points** of a run, plus the clock skew between the processes that may take the run over. The gap is not one command: between two saves a run may run `read` tools, `beforeTool` and `afterTool` hooks, `beforeModel`, `check-output` and the conversation append. Only the application knows those durations; a wrong default would turn slow runs into takeovers.
- **Safety comes from fencing and keys, never from clocks.** `expiresAt` is written with the writer's clock and compared with the acquirer's. A skewed clock, a pause or a too-short `leaseMs` makes a takeover come early; fencing then stops the old owner at its next write, and the journal turns its in-flight call into an unknown outcome. The cost of a bad clock is liveness (a spurious unknown-outcome request), never a second execution without a decision.
- **Renewal is the write.** Every write sets `expiresAt` to `clock.now() + leaseMs`: a save point is the heartbeat. There is no separate heartbeat call (`ctx.heartbeat` is rejected below).
- **Fencing.** Every write quotes the lease's owner and version. After a takeover, the old owner's next write gets `lost`; the shell feeds `lease-lost`, and `transition()` ends that execution with **`run.error` code `lease_lost`**, a value, without writing again. A `create` that returns `conflict` is treated the same way.
- **After a lost lease** the shell starts no new tool call and makes no further store call. Tool calls already executing are not aborted: they settle, but their outcomes are never written, so the next owner reads them as unknown (section 4).
- **Takeover.** `acquire` succeeds on a run that is not `ended` and whose lease is absent or expired. The new owner continues from the record's **latest state and journal**, never from a client's copy (section 5).
- **The deadline** that `lugos-nhn` asks for is the lease's `expiresAt`: a claim whose owner stops writing is stranded for at most `leaseMs`, after which any resume can take it over. A wall-clock deadline on a whole run is a policy; a caller already sets one with `RunOptions.signal` (for example `AbortSignal.timeout`), so no `deadlineMs` option is added.

### 4. Idempotency keys, the journal and unknown outcomes

- **The key.** Every tool call receives **`ctx.idempotencyKey`**, the string `` `${runId}:${step}:${index}` ``, where `index` is the call's place in its batch. It is unique across runs (the `runId` comes from `IdGen`), robust to providers that repeat `callId`s, stable across an interrupt and its resume, and stable across a recovery, since the reply save freezes the batch. It is set on every tool call, with or without a store, so a tool can forward it, for example as an HTTP `Idempotency-Key` header. `ToolContext.idempotencyKey` is a required field.
- **`Tool.idempotent?: boolean`**, default `false`: `true` declares that executing the tool again with the same key has no further effect, because the tool or its service deduplicates by key. It matters only for `write` and `external` tools. **`defineTool` passes `idempotent` through** (`ToolDefinition.idempotent`).
- **The journal is issued by `transition()`.** For a `write` or `external` tool call of a durable run, the shell's tool step is split in two:
  1. the shell validates the input and asks `needsApproval`, then reports `tool-checked` (the call's index, its effect and `idempotent`) instead of executing;
  2. `transition()` issues `save` **begin** (`{ key, attempt? }`), and on `saved` an `execute` command for that call; the shell executes within the same `maxParallelTools` bound and feeds the outcome back; `transition()` issues `save` **settle** with the outcome, and on `saved` settles the call.
  `read` calls, and every call of a run without a store, keep the single step. Begin is durable before `execute` starts; an outcome reaches the run's state only once it is durable.
- **Look-up first.** `transition()` holds the journal the run starts with (`durable.journal`). For a key whose entry has an outcome, it settles the call with that outcome **without issuing the call to the shell**: no validation, no `needsApproval`, no `execute`. A saved outcome is never executed again, and a call that already ran is never asked again.
- **An unknown outcome.** For a key whose entry has **no** outcome, the call may or may not have run. `transition()` issues the call marked `unknown`; the shell, without validating or executing, answers `{ type: 'unknown', requestId, effect, idempotent }` (the `requestId` from `IdGen`, as for approval requests), and `transition()` decides:
  - **idempotent:** it runs the call again, once, with the same key;
  - **not idempotent:** the run **interrupts** through the approval channel, with a request of a dedicated kind: `ApprovalRequest.outcomeUnknown: { key }`, the call, the tool's effect and the reason `<tool> may have run: its outcome is unknown`. It is never re-run silently.
    - **Approved:** the call runs again, once, with the same key; its begin entry carries `attempt`, the approving `requestId`.
    - **Denied:** the model receives the tool error **`tool_outcome_unknown`** with the answer's reason, never a plain `denied`, so the model does not assume the action did not happen.
    - An edited `input` makes no sense for a retry under the same key: resuming such a request with `input` throws `LugosConfigError`, the desk refuses it with `{ kind: 'invalid' }` and the plugin with 400.
- **One approval allows one attempt.** An approved retry may run only when the begun entry it finds is **not** stamped with that approval's `requestId`. When a recovery finds a begun entry whose `attempt` is the approval being resumed (the process died during the approved retry itself), the outcome is unknown again: a **new** unknown-outcome request goes to a human; the call never runs again under the old approval.
- **The guarantee**, which replaces the roadmap's "without running a `write` tool twice" (section 12): for a `write` or `external` tool, lugos calls `execute` **at most once per idempotency key and per human approval, unless the tool declares itself idempotent**. An idempotent tool's service guarantees one effect per key. `read` tools run at least once.
- **Who answers** an unknown-outcome request is the application's `assign` and `canAnswer`, as for any approval request: lugos provides the mechanism, not the policy.

### 5. Recovery at each command

A **recovery** is an execution that continues a run from its latest saved state after a process death, through `agent.run(undefined, { resume: state, approvals, durable })` with the options `desk.resumeOptions` returns. It emits `run.started` with the run's `runId`, like a resume, and its `RunResult` folds its own events: the usage of a run across a crash is the sum of the `usage` events of all its executions.

| The process died | The record holds | What happens next |
|---|---|---|
| before the created save was applied | nothing | There is no run to recover: `resumeOptions` answers `missing`. Nothing had executed: no tool runs before the created save. The caller may start the run again from its input (a new `runId`) **only once it knows the first process is dead**: before the created save nothing exists that could fence a paused process, so restarting too early may run the work twice under different keys. lugos cannot detect this; it is the same rule as retrying a request before MCP's `CreateTaskResult` |
| after created, before the first model save | the created checkpoint | Starts the run from its input; a conversation run loads its history (a read) |
| during a `consult` (a hook) | the latest checkpoint | Runs the hook again (at-least-once). *(Amended on 2026-12-12: what `beforeTool` decides about a call that had begun, see the last amendment.)* An interrupt decision gets a new `requestId`; nothing was recorded before the death |
| during a model call (model save, no reply save) | the model checkpoint with its worst case | **Charges the lost model call its worst case, marked `estimated`** (it was sent: decisions 23:06, 23:45, 01:15), does not count it as a step, and calls the model again. A crash costs one more model call; token limits hold |
| after the reply save | the reply checkpoint | Continues from the kept reply: emits its held text again (each execution emits its own events), while live text, already streamed during the dead execution's model call, is not emitted again (it stays in the transcript); a reply with tool calls runs its batch (`read` calls run; journaled calls follow section 4); a text reply ends, a JSON reply is checked again, then appended. (A reply without tool calls in tool-only mode ends with `tool_call_missing` before any reply save) |
| during a `write` or `external` call (begun, not settled) | the entry without outcome | Unknown outcome (section 4) |
| after a settle, before the batch is flushed | the entry with its outcome | Settles the call with the saved outcome; `execute` is not called |
| after the interrupt save, before the requests were recorded | the interrupt state, status `interrupted`, no approval records | `resumeOptions` answers **`{ ready: false, reason: 'unrecorded', requests }`**, the run's interrupt events rebuilt from the record; the caller records them through its usual recording path, idempotent by `requestId`, and answers to them are accepted only once recorded. **A missing record never turns into a denial for a durable run**. A record that exists but belongs to another run or tool call (a corrupt store) keeps the run `unrecorded` for good, since `put` conflicts; that is an operator's repair |
| after the requests were recorded | status `interrupted` and the records | Resumes as usual once answered |
| during `append-conversation` | the reply checkpoint and journal | Issues the append again; the store keeps one exchange per `runId` (section 6) |
| after the end save was applied | status `ended` with its `RunEnd` | Nothing runs: `resumeOptions` answers **`{ ready: false, reason: 'ended', end }`**, the stored stop reason and output, or the error |

- `load-conversation` never runs on a resume or on a recovery from a later save point: the saved state holds the history.
- **A recovery of a resumed run** whose death came before any save of the resumed execution restarts from the interrupt state with the same answers; the journal still prevents any second `execute`, and section 4's attempt rule stops a second run under one approval.
- `emit` is safe: events of a dead execution may have reached a client; the recovery emits its own, with new ids.

### 6. The conversation append is idempotent per run

- **`ConversationStore.append`** stores nothing when the conversation already holds an exchange with the same `exchange.runId`, and resolves. The port's documentation says so, `conversationStoreContract` gains the case, and `memoryConversationStore` implements it.
- This is **breaking for third-party conversation stores**, which must deduplicate before upgrading; the `testing` changeset says so. The append is not fenced: deduplication is what protects a paused owner's late append. Overlapping runs of one conversation still append in the order they finish (ADR 0007, section 3).

### 7. Run status and task statuses

- **The run status** is derived, purely, from a record and the time: `runStatus(record, now)` in `@lugos/hitl`'s domain layer returns `running` (status `running`, lease live), `stranded` (status `running`, lease absent or `expiresAt ≤ now`), `interrupted`, `finished` with its stop reason and output, or `failed` with its error.
- **`mcpTaskStatus(status)` and `a2aTaskState(status)`**, pure, return literal unions declared in `@lugos/hitl` with the specifications' exact values. No MCP or A2A dependency. The tests compare **sets** of values with each source as it is written, since the two MCP sources list the same values in different orders.

| Run status | MCP `TaskStatus` | A2A `TaskState` | Why |
|---|---|---|---|
| `running` | `working` | `TASK_STATE_WORKING` | — |
| `stranded` | `working` | `TASK_STATE_WORKING` | Recoverable by the server; MCP lets a server mark `failed` only after a TTL (`tasks.md:340`), which is the server's |
| `interrupted` | `input_required` | `TASK_STATE_INPUT_REQUIRED` | Both specifications class it as interrupted; an unknown outcome waits for a human too |
| `finished: end` | `completed` | `TASK_STATE_COMPLETED` | The result is `RunEnd.output` |
| `finished: max_steps` or `budget` | `completed` | `TASK_STATE_FAILED` | MCP: an error inside a result **MUST** use `completed` (`:837`), the result carrying `isError: true` |
| `finished: denied` | `completed` | `TASK_STATE_REJECTED` | A2A: "the agent has decided to not perform the task" |
| `finished: aborted` | `cancelled` | `TASK_STATE_CANCELED` | Cancellation is cooperative in both (`tasks.md:406`) |
| `failed` (a `run.error`) | `completed` | `TASK_STATE_FAILED` | MCP's `failed` is for JSON-RPC errors only (`:158`) |

- **Deliberately never produced:** MCP `failed`; A2A `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` (a lugos run is recorded when it starts, so it is `running` at once, as an MCP task is born `working`, `tasks.md:235-250`) and `TASK_STATE_AUTH_REQUIRED` (credentials are the caller's, ADR 0005). A server that chooses to surface a `run.error` as a JSON-RPC error uses MCP `failed` itself: that choice is the server's policy, not lugos's mapping.
- A record whose interrupt requests are all answered but not yet resumed still reads `interrupted`: in lugos the answers travel with the resume, so the state is transient.
- **Consumers.** These functions serve applications that expose lugos runs as MCP or A2A tasks, and M8's conformance table. M6's MCP client and M7's A2A client map the other direction in their own packages.

### 8. The desk, AG-UI and Elysia

- **`createApprovals({ store, clock, runs? })`**, with `runs: { store: RunStore; ids: IdGen; leaseMs: number }`. Without `runs`, nothing changes. With it, the run store is the run's only source of state: the desk never calls `saveRun`, `loadRun` or `claimRun`, and:
  - **`durableRun()`** returns the `SavePort` of a new run: its created save calls `create` with a lease (owner from `ids`, `expiresAt` from `clock.now() + leaseMs`), and every later save writes with that lease and renews it. Taking the new run's port from the desk guarantees that the run and the desk use the same store;
  - **`resumeOptions(runId, { agent })`** loads the record: missing or of another agent gives `missing`; `ended` gives `{ reason: 'ended', end }`; a live lease gives `claimed`; an `interrupted` state whose requests lack approval records gives `{ reason: 'unrecorded', requests }`; otherwise answers are checked as today (`pending` lists what is missing). Then it **acquires** a lease and returns `{ ready: true, resume, approvals, version, durable }`, `durable` being the `SavePort` over that lease, with the record's journal. The same call **recovers a stranded run**, which has nothing left to answer, so a client resending the resume entries of a run whose resumed execution died recovers it once the lease expires;
  - **`release(runId, version)`**, when the record still holds the lease at that version, releases it and restores the status `interrupted` when the record's state is an interrupt state (the resume never started); a checkpoint keeps `running` and so reads `stranded`, recoverable;
  - **`record`** writes approval records only: the core already saved the interrupt state. It throws `LugosConfigError` when the run store holds **no record at all** for the run: a desk with `runs` refuses a non-durable interrupt instead of losing its state. A record in any status is accepted, so a late recording by a paused process, whose run was since re-recorded, resumed or ended, stays idempotent: `put` of the same `requestId`s gives `conflict`;
  - **`runAgent(runId)`** reads the record's state;
  - unknown-outcome records keep `outcomeUnknown` and are assigned by `assign` (an elicitation's asker binding does not apply); `answer` refuses an edited input on them with `{ kind: 'invalid' }`.
- **`ApprovalRecord.outcomeUnknown?: { key }`**, and `approvalStoreContract` gains a case: a store keeps it (breaking for third-party approval stores, as in M4).
- **A durable run with `write` or `external` tools needs a desk**: an unknown outcome is answered through approval records, so even an application without approvals configures an `ApprovalStore`. This is the cohesion cost of section 10; the `hitl` README says so.
- **`@lugos/ag-ui`:**
  - `AguiStart.durable` (new runs) and `AguiResume.durable` (resumes) are passed to `agent.run`; a `durable` returned by `start` with `resuming: true` is ignored, like `conversationId`;
  - the `resume` hook may return **`{ unrecorded: events, runId }`**: the handler then runs its `interrupts` hook on those events with the request context, exactly as after a run that interrupts, and streams the interrupt outcome; nothing runs;
  - an unknown-outcome request maps to `Interrupt { id: requestId, reason: 'outcome_unknown', message, toolCallId }` with `metadata.lugos.effect` and `metadata.lugos.idempotencyKey`.
- **`@lugos/elysia`:** the plugin passes `ready.durable` into the resume, so 409 now means "a live lease" or "an ended run"; `unrecorded` becomes the handler's `unrecorded` result, so the plugin's recording path (the asker and `assign`) runs again. Unknown-outcome records take the approval payloads, and an `input` gives 400 before anything is written. `requestOf` rebuilds `outcomeUnknown`, so a pending one is listed again with its kind. **A re-recorded elicitation is bound to the actor who resent the resume** (the plugin resolves the asker from that request), who may differ from the original resumer when several actors answered the first interrupt; nothing already recorded is re-assigned. lugos accepts this as the application's policy, applied through `assign` and `canAnswer`, and the Elysia README says so. Elysia keeps no run registry (ADR 0006): recovering a stranded **new** run, which has no resume entries, is the application's call to `desk.resumeOptions(runId)`. A resend recovers only for the actor who wrote the answers (`answeredBy`, `elysia/src/domain/resume.ts:98-104`).

### 9. Known core needs after M5

- **M6** (MCP client): a server may send an elicitation during a `tools/call`. Mapping it to an interrupt and a resume needs an interrupt raised **from inside a running tool call**, whose resume continues that call; the core cannot do this today (a tool either returns or throws).
- **M7** (A2A client): a remote task in `TASK_STATE_INPUT_REQUIRED` needs the same mid-tool interrupt.
- Both land in `transition()` and `ToolOutcome`, and will need core lines after M5 (an estimate is M6's ADR to make). **If the core would pass its 2,000-line target (2,300 since [ADR 0009](0009-core-size-target.md)), the target is revisited by an ADR, never met by compressing code.**

### 10. Where the code lives, dependencies and size

- **No new package.** The research proposed `@lugos/durable` (up to 500 lines). Placed by "build only what a criterion needs" and ADR 0001's package rules ("if a package costs more to maintain than it brings, dropping it is a valid answer"):
  - what is left outside the core is small: `memoryRunStore` (about 70 lines), the `SavePort` adapter with the lease (about 50), the desk changes (about 50) and the status functions (about 50);
  - the desk already owns "a run resumes once"; leases replace its claims in the same method, unknown outcomes use its approval channel, and the run status depends on its records;
  - a separate package would need its own edge from `hitl` (or a second copy of the lease code), an entry in `dependency-graph.json`, its own manifest, configurations, README, licence copies, API snapshot and CI entries, for about 220 lines.
  So the code goes in `@lugos/hitl`, and **`dependency-graph.json` gains no package and no edge**: `ag-ui` imports the port types from the core; `elysia` already depends on `hitl`.
- **The cohesion trade-off, stated.** `hitl` now also holds the run status and the MCP and A2A mappings, and recovery needs a desk, and so an `ApprovalStore`, even without approvals. The research rejected `hitl` on cohesion; this ADR accepts the cost for M5's size, documents it in the `hitl` README (its description becomes "approvals, elicitation and durable runs"), and **revisits the placement before M8 freezes the API**.
- **The dropped placeholders leave the graph.** The roadmap dropped `workflow`, `memory`, `guardrails`, `multi-agent` and `optimize` (decisions 11:05), and the run store now replaces `workflow`. Their entries in `dependency-graph.json` and their rows in [design.md](../context/design.md#package-boundaries-and-dependency-budget) go; no package directory exists for them. This is a design change of the graph, made in the specification task.
- **Sizes:**

| Package | Change | Now | Estimate | Target |
|---|---|---|---|---|
| `core` | `RunStore` and `SavePort` types (about 50), `durable` and its check (5), the `save` command, its continuation and the finished-queue rule (35), the checkpoint field and restore of each kind (20), recovery from each save point and the lost model call (25), the split tool step, the journal look-up, the unknown outcome, the attempt rule and `outcomeUnknown` (40), `idempotencyKey`, `idempotent`, `tool_outcome_unknown`, `lease_lost`, `run_store_failed` (15) | 1,750 | ≈ 1,920 to 1,950 (+170 to +200) | 2,000; **growth capped at 200 lines** |
| `testing` | `runStoreContract` (with the concurrent-write case), the conversation duplicate case, the `outcomeUnknown` case | 1,131 | ≈ 1,280 to 1,310 | **1,320** (raised from 1,200) |
| `hitl` | `memoryRunStore`, the `SavePort` adapter and leases, the desk with `runs` (`durableRun`, `unrecorded`, `ended`, `release`), unknown-outcome records, `runStatus`, `mcpTaskStatus`, `a2aTaskState` | 608 | ≈ 790 to 840 | **850** (raised from 700) |
| `ag-ui` | `durable` in start and resume, the `unrecorded` result, the unknown-outcome interrupt | 551 | ≈ 570 | 600 |
| `elysia` | `durable` and `unrecorded` in resumes, unknown-outcome payloads | 314 | ≈ 335 | 400 |
| `tools` | `idempotent` passed through | 163 | ≈ 165 | 500 |

- **If the core cap is threatened**, what gives way, in order: first, any shell mechanics that are not a decision move to `hitl`'s `SavePort` adapter (the design already puts the store calls, the lease and its renewal there); second, `saved.worstCase` is recomputed from the restored request instead of stored. If the cap still cannot hold, the core owner stops and reports, and the target is revisited by ADR (section 9), never met by compressing code.
- **Tripwire.** After T2a, the core owner reports the measured core growth. If T2a alone grew the core by more than 110 lines, the work stops before T2b and the ADR that revisits the target is opened then, not in the middle of T2b. *(The tripwire fired: T2a added 153 lines. [ADR 0009](0009-core-size-target.md), accepted on 2026-12-01, sets the core target at 2,300, M5's cap at 280 lines with a stop at 1,990 during T2b, and at most 250 core lines for M6 to M8.)*
- **No new runtime or development dependency.** The coordinator changes `scripts/lib/size.ts` and `scripts/test/size.test.ts` (testing 1,320, hitl 850), `dependency-graph.json` and `design.md` (placeholders) in the specification task, as recorded design changes.

### 11. Tests: the kill-point harness

- **One shared harness**, `packages/hitl/test/support/kill-points.ts`, test-only (not counted, not exported), **owned by the core owner**, who writes it and the outer checks first (T2a, where their red can only be a missing-API error) and observes them failing on their assertions once T5 has frozen the desk signatures, before T5's behaviour lands. It lives in `hitl` because that package holds the desk, and may import `@lugos/testing` in tests.
- **The database is JSON.** The harness's run, approval and conversation stores are test stores whose every call parses the JSON text they hold and whose every write stores JSON text, so nothing but JSON passes between processes (shared object references would hide state that is not JSON-safe). The same test stores pass `runStoreContract`.
- **The scenario.** An agent with a conversation store, `maxSteps: 3`, a middleware that proceeds on every hook, and three tools: `search` (`read`), `publish` (`write`, not idempotent) and `notify` (`external`, `idempotent: true`, which sends its key to a fake service that records one effect per key). Step 1's reply calls the three tools in one batch; step 2's reply ends with text. The model is a **function of the request** (its reply depends on the last message), not a sequential script, so a model call made again gives the same reply. Variants: **interrupting**, where `publish` needs approval, so the first process interrupts; **resumed**, where the sweep kills the resumed execution after an approval.
- **Boundaries.** Every port call is wrapped: model stream, each middleware hook, each `execute`, each save, each run, approval and conversation store method. Each wrapped call has two boundaries, **before** it reaches the port and **after** the port answered and before the shell sees the answer, so "after `execute`, before settle" and "after the store applied a write, before the shell knew" are both reachable. The harness records the command kind of each boundary.
- **`killAt(n)`.** At the n-th boundary, that call and every later port call of the first process return a promise that never settles; the run handle is abandoned without `return()`. No `finally` runs and nothing is released: a process death.
- **`pauseAt(n)`.** At the n-th boundary, that call and every later port call of the first process wait on a latch, mirroring `killAt`, so the whole process is paused, not one slow call. The clock moves past the `expiresAt` of the first process's last applied save; the second process takes the run over and runs it to its end (answering unknown-outcome requests approved in one sweep and denied in another); then the latch opens and the first process continues: a paused owner waking after a takeover.
- **The second process.** A fresh agent and desk over the same JSON database; the fixed clock moves past `expiresAt`; `desk.resumeOptions(runId)`, then:
  - `missing` (killed before the created save was applied): it starts the run again from its input;
  - `unrecorded`: it records the requests through `desk.record`, answers them, and resumes;
  - `ended`: it reads `end` and runs nothing;
  - ready: `agent.run(undefined, { resume, approvals, durable })`, answering any unknown-outcome request approved (one sweep) or denied (another).
- **The oracle**, over the sweep and then for every `n` from 1 to N, N being the boundary count of the uncrashed run:
  - every command type the scenario issues but `emit`, and the before and after boundaries of every save and of `publish`'s `execute`, are among the kill points; the interrupting variant includes the interrupt save and the recording;
  - the fake service holds at most one effect per key;
  - `publish.execute` ran at most once per approval: once, or twice only after an approved unknown-outcome request;
  - no request was resumed as denied without a human answer;
  - the conversation holds exactly one exchange for the run;
  - the outcome equals the uncrashed run's (stop reason and output, ids normalised as in ADR 0002, section 6): from the recovered run's terminal event, from `RunEnd` when it was `ended`, or from the restarted run when it was `missing`; with a denied unknown outcome the run still ends `end`, after a model request holding `tool_outcome_unknown`;
  - the usage summed over the `usage` events of **all** executions is at least the uncrashed run's, and is `estimated` exactly when a model call was lost;
  - the record ends `ended`; `denyNetwork` records 0 attempts;
  - with `pauseAt`, by region: paused before its created save was applied, the two processes run two independent runs (the restart rule of section 5 is the caller's), with at most one effect per key and one exchange per `runId`; paused after its end save was applied, the woken process ends with the same outcome and saves nothing; otherwise the woken process ends with `run.error` `lease_lost`, the fake service holds at most one effect per key, and the conversation one exchange.
- **Contract suites:** `runStoreContract` in `@lugos/testing` (create and conflict; load; acquire on a free, a live, an expired lease and a stale version; an ended run refused; fencing of `write` after a takeover; renewal and release; a journal entry replaced by key; two concurrent writes of distinct entries both kept; records unchanged by a JSON round trip), run against `memoryRunStore`, the harness's JSON stores and planted stores.

### 12. Assumptions decided under the clarification rule

Each is reversible and recorded here because a specialist could decide it from the sources and practice:

1. **The roadmap exit criterion is made precise**: "without running a `write` tool twice" becomes "calls a `write` or `external` tool's `execute` at most once per idempotency key, unless the tool declares itself idempotent or a human approves the retry" (and one approval allows one attempt). A call that died during `execute` cannot be known to have run; this is the strongest guarantee any system gives without the callee's help, and it is fail-safe. Reported in the milestone report, as M4 amended its row.
2. **A separate `RunStore` port** rather than an extended `ApprovalStore`: ADR 0004's "one store per concern", and no break for third-party approval stores.
3. **The core talks to a narrow `SavePort`**, implemented by `hitl` over the `RunStore`, so the core holds decisions and `hitl` the mechanics.
4. **Leases without timers**, renewed by each write and fenced by the version that only `acquire` increments (Temporal's heartbeat timeout, Kleppmann's fencing token, ADR 0004's TTL rule). Safety rests on fencing and keys, never on clocks.
5. **`leaseMs` without a default**, sized from the longest gap between two save points plus clock skew.
6. **The deadline is the lease expiry**; no `deadlineMs`, since `RunOptions.signal` already bounds a run.
7. **The key is `runId:step:index`** (Temporal's "workflow run id plus activity id"), on every tool call, with or without a store.
8. **An unknown outcome interrupts by default**; only tools that declare `idempotent` re-run, through the existing approval channel with a dedicated request kind; one approval allows one attempt.
9. **A denied unknown outcome gives `tool_outcome_unknown`**, not `denied`, so the model never assumes the action did not happen.
10. **A lost model call is charged its worst case, `estimated`, and is not a step** (decisions 23:06, 23:45, 01:15).
11. **Six save points**, with an end save on every terminal outcome, chosen so that each command's recovery is defined (section 5) at two writes per step; `read` tools and hooks run at least once.
12. **A save is not abortable**, so the store never disagrees with the events; a hung store therefore blocks an abort, as a hung append does.
13. **A missing approval record never becomes a denial for a durable run**: the requests are recorded again (`unrecorded`).
14. **The journal entry holds the key, the approving attempt and the outcome only.** The tool name and input are already in the approval records and the saved reply; the key derives from the saved reply, so no input check is needed.
15. **MCP `completed` for every ended run except `aborted`**, never `failed` (`tasks.md:158`, `:837`); A2A `REJECTED` only for `denied`.
16. **No new package** (section 10), with its cohesion cost stated; the dead placeholders leave the graph.
17. **The memory run store lives in `hitl`**, next to the memory approval store, rather than in `testing`.
18. **Elysia gets no recovery route**: a stranded run with resume entries recovers through the resume path; a stranded new run is the application's to recover.
19. **A `missing` run is restarted only once the caller knows the first process is dead**; lugos cannot detect it, as with any request retried before durable creation.
20. **A re-recorded elicitation is bound to the actor who resent the resume**, accepted as the application's `assign` and `canAnswer` policy.

## Alternatives rejected

| Alternative | Why not |
|---|---|
| Extending `ApprovalStore` with leases and a journal | Breaks every third-party approval store; mixes concerns, against ADR 0004; approvals-only applications pay for it |
| A desk-level wrapper over `saveRun` with no new port | No owner, no expiry and no tool outcomes without a port change |
| The core calling the `RunStore` itself | Puts store mechanics, lease minting and renewal into the core, whose budget is for decisions |
| A new `@lugos/durable` package | About 220 lines behind a full package's maintenance cost, an extra edge from `hitl` or a second copy of the lease code (section 10) |
| Putting the lease, status and memory store code in the core | Uses the core's last headroom for code that only resuming applications need; "small core" |
| The shell journaling `write` tools on its own | Puts a decision (when an outcome becomes durable, what happens after a lost lease) outside the pure state machine |
| Saving at interrupts only (today) | A run killed at any other command is lost or replays its tools: exit criterion 1 fails |
| Saving at every command | Three to six writes per step for no recovery that the six save points do not already give |
| Releasing claims on a timer, or a background sweeper | A timer in a library breaks FR-C4 and "no implicit work"; expiry read from the clock needs none |
| A lease without fencing | A paused or zombie owner would write after a takeover (Kleppmann) |
| `ctx.heartbeat()` for long tools | No criterion needs it: a tool longer than the lease is already safe, its outcome reads unknown; it can come later without a break |
| Re-running every unknown outcome (at-least-once everywhere) | Runs non-idempotent `write` tools twice: the double-execution risk M5 removes |
| Letting an approval cover every later attempt | A crash during the approved retry would run it again with no new human decision |
| Failing the run on an unknown outcome | Loses the run when a human could decide in seconds; the approval channel exists |
| Resuming unrecorded requests as denied | lugos would take a policy decision for the application |
| `callId` as the key | Chosen by the model or the provider; not unique across runs or steps |
| A wall-clock `deadlineMs` | A policy; `RunOptions.signal` already gives it to callers who want it |
| MCP `failed` for `run.error` | The specification forbids `failed` for non-JSON-RPC errors (`tasks.md:158`, `:837`) |
| Depending on `@modelcontextprotocol/ext-tasks` or the A2A SDK for the enums | A dependency for two string unions; the tests vendor the lists with their sources instead |
| An Elysia recovery route or a run registry | ADR 0006 keeps the plugin stateless; recovering new runs is the application's choice |

## Pending maintainer decisions

None. The roadmap amendment (section 12, assumption 1) is reported in the milestone report, and the name `@lugos/durable` is moot since no package is added. Creating the `@lugos` npm organisation (`lugos-nod`) remains the maintainer's action before M8.

## Consequences

- **Public API changes** (API snapshots, READMEs and changesets in the same change; minor versions during 0.x):
  - `@lugos/core`: `RunStore`, `RunRecord`, `RunWrite`, `RunEnd`, `Lease`, `JournalEntry`, `SavePort`, `Save`; `RunOptions.durable`; `ToolContext.idempotencyKey` (**required: breaking** for code that builds a `ToolContext` by hand, such as a tool's own unit tests); `Tool.idempotent`; `ApprovalRequest.outcomeUnknown` and `ApprovalRecord.outcomeUnknown`; `SerializedRunState.saved` (optional, version 1); the tool error code `tool_outcome_unknown`; the `run.error` codes `lease_lost` and `run_store_failed`; the `ConversationStore.append` rule (**breaking** for third-party conversation stores);
  - `@lugos/testing`: `runStoreContract`; new `conversationStoreContract` and `approvalStoreContract` cases, **breaking for third-party stores**;
  - `@lugos/tools`: `ToolDefinition.idempotent`;
  - `@lugos/hitl`: `memoryRunStore`, `createApprovals({ runs })`, `desk.durableRun()`, the `ended` and `unrecorded` reasons and `durable` from `resumeOptions`, `runStatus`, `mcpTaskStatus`, `a2aTaskState` and their types;
  - `@lugos/ag-ui`: `AguiStart.durable`, `AguiResume.durable`, the `unrecorded` resume result, the unknown-outcome interrupt;
  - `@lugos/elysia`: unknown-outcome resume payloads; 409 for a live lease or an ended run; recording again on `unrecorded`.
- **Behaviour changes for existing callers:** none without `durable` and `runs`, except the required `idempotencyKey` in `ToolContext` and the conversation append rule.
- **Documentation:** the "until M5" double-execution notes (`packages/hitl/README.md:152`, `packages/elysia/README.md:142`, `README.md:227` and `:302`) are replaced by the guarantee of section 4 and its limits:
  - `read` tools and hooks run at least once; an idempotent tool's service must deduplicate;
  - how to size `leaseMs` (section 3) and that safety does not rest on clocks;
  - a crash during a model call costs one more model call;
  - **aborting a durable run ends it for good**, including a client disconnect on an AG-UI new run, so a graceful shutdown must not abort its runs; a durable resume whose signal had already aborted leaves its lease to expire;
  - a hung run store blocks an abort, like a hung append;
  - recovering through an Elysia resend works only for the actor who wrote the answers;
  - recovering a stranded new run is the application's call, with the same per-run `context` and `model` it started with;
  - a durable run with `write` tools needs a desk, and the `hitl` package's wider scope.
- **Deferred:** `ctx.heartbeat`; a durable run store adapter; serving MCP or A2A tasks (an application's server, or a later milestone); the placement review before M8.
- **Risks:**
  - A lease shorter than the gaps between save points produces takeovers and unknown-outcome requests; the READMEs say how to size it.
  - Two writes per step add store latency to every step of a durable run.
  - An approved retry may run while the dead owner's call is somehow still running elsewhere; the human approved it, and an idempotent service is the real protection.
  - The core budget is tight (cap of 200 lines, raised to 280 by [ADR 0009](0009-core-size-target.md) with a target of 2,300; about 1,950 of 2,000 estimated after M5, with M6 and M7 needs known); section 10 says what gives way, and the target is revisited by ADR rather than by compressing code.
  - Third-party conversation and approval stores must follow the new contract cases before upgrading (changesets).

## Revision of 2026-11-30

The independent review returned "revise". Every finding is applied; the details are in `/tmp/m5/revision.md`. In short: one approval allows one attempt (B1); unrecorded interrupts are recorded again, never denied (B2); `RunEnd.output`, per-region oracles and usage summed over executions (B3); every journal write issued by `transition()`, the lost-lease rule for in-flight tools and a concurrent-write contract case (I1); an end save on every terminal outcome and `run_store_failed` (I2); a desk with `runs` refuses non-durable interrupts (I3); the `leaseMs` guidance and "safety from fencing, not clocks" (I4); `pauseAt` and a JSON database (I5); the `SavePort` split, M6 and M7 needs and the revisit-by-ADR rule (I6); red-first outer checks owned by the core owner, ag-ui tests on a port double, single file owners (I7); `defineTool`'s `idempotent` (I8); and M1 to M10.

The delta review approved with changes C1 to C6 and minor items M-d1 to M-d6, all applied: `pauseAt` pauses the whole process and moves the clock past its last applied save (C1); `pauseAt` oracles per region and the restart-only-when-dead rule for `missing` runs (C2); the outer checks' red in T2a is a missing-API error, and their assertion red is observed at an explicit T5 step (C3, in the specification); a re-recorded elicitation is bound to the resending actor, as the application's policy (C4); the 110-line tripwire after T2a (C5); glossary references (C6); one save in flight (M-d1); `record` throws only without any record (M-d2); `SavePort` misuse answers `lost` (M-d3); `RunEnd.output` before the transform (M-d4); live text not re-emitted (M-d5); mismatching records stay `unrecorded` (M-d6).

## Amendment of 2026-12-01: the `hitl` target

T5 brought `@lugos/hitl` to 878 non-test lines, above the 850 set in section 10: the estimate of about 50 lines for the desk changes counted neither the seam types (`DurableReadiness`, `DurableDesk`, the `createApprovals` overloads, the `unrecorded` and `ended` variants, about 30 lines) nor the `unrecorded`, `ended` and `release` branches. Nothing removable was left without compressing code. The `hitl` target becomes **900** lines (decisions 09:20); the placement review before M8 (section 10) also weighs whether the durable desk should leave `hitl`.

## Amendment 2026-12-02: milestones renumbered

*Milestones renumbered on 2026-12-02 (decisions, 12:57):* the maintainer inserted M8, an open model boundary ([ADR 0012](0012-open-model-boundary.md)), before `1.0`, which becomes **M9**. "M8's conformance table" (Consequences) now reads M9's.

## Amendment of 2026-12-12: what the question about a retried call keeps

Two defects of section 4 (`lugos-hkn`, `lugos-8d1`), fixed in the three languages under the maintainer's reference window of 12 December. No type, field or save point changes.

- **A retry runs the input a human approved.** The edited input of an approved call lived only as long as the execution that resumed the run. When the process died after the begin, the question about the unknown outcome showed the model's input, and the approved retry ran with it, under the same idempotency key. The same loss happened with no crash, and with or without a run store, when the edited call returned a form. Now a request about a tool call holds, in its existing `call.input`, the input the call runs with; the resume that approves the request reads it back when it differs from the batch's. This holds after any number of crashes and for an idempotent tool. Section 4's rule is unchanged: such a request takes no new `input`.
- **A form returned by a call that may have run says so.** When a call runs again after an unknown outcome, approved by a human or because the tool is idempotent, and this attempt returns a form, the request carries both `elicitation` and the existing `outcomeUnknown: { key }`. Declined, cancelled or expired, the model reads `tool_outcome_unknown` instead of `denied`: an earlier attempt may have had its effect. The rerun of an idempotent tool keeps the `attempt` of the begin it repeats, so a second crash does not hide the first. The request stays a form everywhere else: assigned to its asker, answered with `content`, `reason: 'elicitation'` on AG-UI. A call that only returned forms, with no crash, still gives `denied`.
- **Saved runs.** A state saved by an earlier version loads and resumes. An edit it had already lost is not recovered: the question shows the original input, and the retry runs what the question shows. A form it had already saved for a retried call still gives `denied`, and so can the later forms of that call, whose earlier begin no longer counts. In the other direction, an earlier version loads a state saved by this one and reads `outcomeUnknown` on a form correctly, but ignores the input the request holds and runs the original. So finish the upgrade before a person approves such a retry.
- **An input that cannot be read back refuses the resume.** The model's input does not replace it. Rust refuses a lone surrogate, which TypeScript and Python can write, and more than 127 levels of nesting; every language refuses a text that is no JSON. The error is `LugosConfigError` (`config_invalid`), and nothing runs: Rust returns it from `resume`, TypeScript and Python give it when the run is read. A denial still resumes the run.
- **Numbers.** Python and Rust write the input a request holds with exact integers, and a double above 2^53 so that it reads back as a double: the next attempt runs with the same values. TypeScript holds every number as a double, so it rounds an integer above 2^53 when it reads such a state, as it does for the input a model sends. Pass such an id as a string when a TypeScript process may resume the run.
- **Shared cases:** `conformance/fixtures/retries/`, written by the reference and resumed by Python and Rust.

## Amendment of 2026-12-12: a `beforeTool` hook asked again at recovery

Section 5 runs the hooks again at recovery. `beforeTool` was then asked about a call whose begin, or whose outcome, the journal already held, and its answer decided alone: a hook that had changed its mind (a quota) denied a call that had run, or raised a plain question whose denial told the model `denied` (`lugos-hlq`). The maintainer approved the rule below on 12 December. No type, field or save point changes.

| The journal holds | The hook proceeds | The hook denies or guides | The hook interrupts |
|---|---|---|---|
| nothing | the call runs | `denied`, or the guidance as the result, as before | a plain question, as before |
| a begin, no outcome | the outcome is unknown (section 4) | the model reads **`tool_outcome_unknown`** with the hook's words; the call does not run | the question carries **`outcomeUnknown`**: a denial gives `tool_outcome_unknown`, an approval allows one attempt |
| an outcome | the saved outcome | **the saved outcome** | **the saved outcome**, with no question |

- **The hook is still asked**, and its `decision` event is still emitted, even when a saved outcome makes it moot: an audit trail shows what the hook answered, and the `tool.result` event shows what the model read.
- **Guidance** stands in for the result of a call that did not run, so it counts as a refusal: the model reads the feedback as the message of `tool_outcome_unknown`.
- **One key, one input.** A hook cannot change a call's input. A human could, by approving the hook's question with an edited input; on a call that had begun, the question now carries `outcomeUnknown`, which takes no `input`.
- **An idempotent tool** follows the same table. It runs again without a human only when the hook proceeds.
- **A hook that throws** fails the run, as it does without a crash: nothing runs, and the model reads nothing about the call.
- **Without a run store** there is no journal and no recovery, so nothing changes.
- **`afterTool` is not concerned:** it decides on the result of a call that ran, and may still replace it with a denial.
- **Saved runs.** Both directions load. An earlier version keeps its former behaviour when it recovers a run, and reads correctly a question saved by this one.
- **Shared cases:** `hook-denies-begun`, `hook-asks-begun` and `hook-denies-settled` in `conformance/fixtures/retries/`. The resumed process of a run fixture may now state its hook's decisions (`beforeTool`), and the writing process may die after a settle.

## Amendment of 2026-12-12: `authorize` at the resume and at recovery (M24 T4)

[ADR 0030](0030-persistent-stores.md), section 5 and "Built in TypeScript" in section 13, adds `authorize`, asked before each start that an approval allows. It changes this ADR in four points, in TypeScript first.

- **Section 5.** An idempotent call that had begun under an approval no longer starts at once at recovery: its input is validated and `authorize` is asked first. Without an approval, nothing changes.
- **Section 4.** When the input of a call that may have run no longer passes the tool's validation, the model reads `tool_outcome_unknown`, not `input_invalid`.
- **Section 7.** An interrupted run whose every request is held, and so already answered, reads `stranded` and maps to `working` and `TASK_STATE_WORKING`: it needs a resume, not a human.
- **Sections 2 and 3.** A run record may hold `parties`, written by `create` only. No save point, status or port method is added.

## Amendment of 2026-12-12: a tool missing at recovery

Section 5 starts the tool calls of a saved reply again. A call that names no tool of the agent, or whose input is not JSON, was refused at once, before the journal was read. So when a deployment had removed or renamed the tool between the two processes, the model read `unknown_tool` about a call that had run, even when its outcome was saved (`lugos-k8d`). An approved call whose tool was gone read `tool_failed`, also after a possible effect. The maintainer approved the correction on 12 December, in the three languages; TypeScript comes first (D-62). No type, field or save point changes.

| What is known of the call | Recovery, no approval | Resume of an approved call |
|---|---|---|
| nothing: it had not begun | `unknown_tool`, `tool_not_offered` or `input_invalid`, as before | `tool_failed`, as before |
| it may have run | **`tool_outcome_unknown`**, with the words of the refusal and no question | **`tool_outcome_unknown`**, with the words of the error |
| its outcome is saved | **the saved outcome** | the saved outcome, as before |

- **What says that an approved call may have run:** the begin in the journal, `outcomeUnknown` on its request, or a form its tool had returned (`carry` or `began`, [ADR 0030](0030-persistent-stores.md) §13). Without a run store, only the request can say it. A form saved before `began` existed, with no `carry`, says nothing once its tool is gone: `tool_failed`.
- **No question, even for a tool that is not idempotent:** an approval would allow an attempt that no tool can make. **`beforeTool` is not asked** about such a call either, as it never was about an unknown name.
- **A validation that throws** before an attempt is the same end by another door, and gives the same words. Nothing is journaled then: a saved `tool_failed` would hide the begin from the next recovery.
- **The other approved calls, and the other calls of the reply, are not concerned:** each reads what is known of it.
- **`tool_not_offered` cannot come up at recovery today**, since the tools that a step offered are not saved. It follows the same rule, as the code that refuses is the same.
- **Shared cases:** `tool-gone-begun`, `tool-gone-settled` and `tool-gone-approved` in `conformance/fixtures/retries/`. The resumed process of a run fixture may now state its own `tools`.

**Other changes that a deployment can make, read on the same day and not changed by this amendment.** The next one corrects the last three:

- *A schema* that refuses the input of a call that may have run gives `tool_outcome_unknown` already (M24 T4, above).
- *A budget or step limit reached at recovery* ends the run after the calls are settled, with their right words. *An abort at recovery* ends it with no result for the model; the begin stays in the journal.
- *A tool that becomes `idempotent`* makes a call begun before that run again with no human: the journal does not say how the tool was declared when the call began.
- *A `write` or `external` tool that becomes `read`* still raises the question about a begun call, but the approved retry saves no begin any more. If its process dies, the same approval runs the call once more.
- *A tool that becomes the end tool* turns a saved tool content into `tool_failed`, as an end tool cannot return content.
- *With no deployment at all:* when the attempt that follows a possible earlier effect runs and throws, the model reads `tool_failed`, with the error of that attempt only. The earlier attempt may have succeeded, and the error may be the service refusing a key it has seen.

**Advice:** keep a tool, under its name and with its declaration, until no saved run can still call it.

## Amendment of 2026-12-12: what is said of a call that runs again

Three cases of the list above gave the model a wrong word about a possible effect, or let one approval run a call twice (`lugos-5is`). The maintainer approved their correction on 12 December; TypeScript comes first (D-63). No type, field or save point is added.

| Case | Before | Now |
|---|---|---|
| A call that may have run runs again, alone because it is idempotent or after an approved question, and throws or returns an error that says that nothing happened | `tool_failed`, or the tool's code | **`tool_outcome_unknown`**, with the words of the error, in the journal too |
| A begun call whose tool is now `read`, retried after an approval | no begin was saved: a second crash ran it again under the same approval | **the begin is saved**: a second crash asks a human again |
| A saved tool content whose tool is now the end tool | `tool_failed` | **the saved content** |

- **What a failure is:** an error thrown, tool content that the end tool returned, or a `toolError` whose code says that nothing happened: `tool_failed`, `denied`, `input_invalid`, `unknown_tool` or `tool_not_offered`. Such a code speaks of the last attempt only, and the MCP and A2A adapters return `input_invalid` from inside `execute`. The three other codes stay, since none says that nothing happened: `tool_timeout`, `output_invalid` and `tool_outcome_unknown`. *(Corrected the same day, after the review: the first version of this amendment kept every code but `tool_failed`.)*
- **A first attempt that fails still reads `tool_failed`**, or the code its tool returned, also when its failure was saved before a crash. So does the attempt that follows an answered form: the attempt before it had stopped to ask.
- **The journal keeps what the model reads.** The outcome of such a rerun is saved as `coded`, `tool_outcome_unknown`, a form that every version reads. The refusal of an end tool's content is saved as `coded`, `tool_failed`. So a saved content always comes from a time when its tool was not the end tool, or from a version before this amendment: it is then used too.
- **A `read` tool that never began saves no begin**, as before, even when its call was approved or answered a form.
- **A saved value whose tool is now the end tool** ends the run with this value, as before.
- **Not corrected: a tool that becomes `idempotent`.** A call that began before the change runs again with no human. To know it, the begin would have to say how the tool was declared, a new saved field in three languages. The advice above is the answer: keep the declaration of a tool until no saved run can still call it.
- **Shared cases:** `rerun-refuses`, `rerun-throws`, `retry-throws`, `tool-now-read` and `tool-now-end` in `conformance/fixtures/retries/`. The resumed process of a run fixture may now name its end tool, `endOn`.
