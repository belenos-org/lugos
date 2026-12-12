# @lugos/hitl

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M2: approval requests that survive a restart. Milestone M3: records carry the tool's effect and the request's reason, and a resume checks the run's agent. Milestone M4: the `ask` tool asks the user a question with an MCP form, the answer is bound to the user who was asked, and a claim can be released. Milestone M5: durable runs under leases in a `RunStore`, unknown-outcome requests, and a run's status derived from its run record, mapped to MCP Tasks and A2A task states. Milestone M14: managed memory run and approval stores (`{ clock }`) that delete, prune and list their records per tenant.

**Guide:** [Human approval](https://github.com/belenos-org/lugos/blob/main/docs/guides/hitl.md), a task-oriented walk-through with a complete program.

**Usage tests:** [packages/hitl/test/usage/](https://github.com/belenos-org/lugos/tree/main/typescript/packages/hitl/test/usage), one complete offline program per task (record approval requests, answer them, approve a tool call later, let requests expire, list a reviewer's queue, survive a restart, ask the user a question, check a form and its answer, recover a run after a crash, report a run as a task, keep who asked and who approved).

## Purpose

`@lugos/hitl` persists the approval requests of interrupted runs, so that a human can answer them later, possibly after a process restart, and the run resumes exactly once.

- **Records.** `record` stores each request of a run's `interrupt` events as `pending`, with the tool's `effect` when the request concerns a tool call, the request's reason as `requestReason`, its assignees, `createdAt` and `expiresAt` from the clock, and stores the run's latest state once.
- **Answers.** A request moves from `pending` to exactly one terminal status: `approved`, `edited` (approved with a new input), `denied` or `expired`. Repeating the same answer returns the same record; a different answer returns `{ kind: 'conflict', record }`.
- **Expiry needs no timer.** A pending request whose `expiresAt` is reached reads as `expired`, cannot be answered and resumes as denied with the reason `expired`.
- **Resuming happens once.** `resumeOptions` claims the run through the store's compare-and-set, so a second caller gets `{ ready: false, reason: 'claimed' }` and an approved tool never runs twice.
- **Questions to the user.** `askTool()` lets the model ask a question with an MCP 2026-07-28 form (`message`, `requestedSchema`). The run interrupts with an elicitation request, recorded like an approval request but assigned to its asker alone; the answer is checked against the form, and the resumed `ask` call gives the model MCP's `{ action: 'accept', content }`.

Storage is the caller's adapter: any `ApprovalStore` from `@lugos/core` that passes `approvalStoreContract` from `@lugos/testing/contracts`. The package ships `memoryApprovalStore`, which serializes to JSON for tests.

- **Durable runs.** With `runs`, the desk keeps each run's record in a `RunStore`, under a lease that a process holds while it executes the run and that expires without a timer. A run whose process died is recovered from its last save point by the next `resumeOptions` once the lease expires; a `write` or `external` tool call whose outcome is unknown is never run again without a human's approval, or a declared `idempotent: true`.

`@lugos/hitl` now holds approvals, elicitation and durable runs. Recovery needs a desk, and so an `ApprovalStore`, even in an application without approvals, because an unknown outcome is answered through an approval request. This placement is reviewed before the API is frozen (M8).

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/hitl
```

## Minimal example

A run interrupted for approval, a restart simulated through JSON, then an answer and the resumed run, offline with a scripted model from `@lugos/testing`:

```ts runnable
import { type AgentEvent, defineAgent, type Tool } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'

const sendEmail: Tool = {
  name: 'send_email',
  description: 'Sends an email.',
  inputSchema: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] },
  effect: 'external',
  needsApproval: true,
  execute: (input) => ({ sent: input }),
}

const assistant = (model: ReturnType<typeof fakeModel>) =>
  defineAgent({ name: 'assistant', model, tools: [sendEmail], budget: { maxSteps: 4 } })

// The model asks to send an email; the run is interrupted for approval.
const before = assistant(
  fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'send_email', input: '{"to":"ana@example.invalid"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
  ]),
)
const events: AgentEvent[] = []
for await (const event of before.run('Email Ana the report.')) events.push(event)

const store = memoryApprovalStore()
const clock = { now: () => Date.now() }
await createApprovals({ store, clock }).record(events, { assignees: ['ana'], ttlMs: 86_400_000 })
const saved = JSON.stringify(store)

// After a restart: a new store from the JSON, a new agent instance.
const approvals = createApprovals({ store: memoryApprovalStore.fromJSON(JSON.parse(saved)), clock })
const [request] = await approvals.queue({ assignee: 'ana' })
if (request) await approvals.answer(request.requestId, { actor: 'ana', answer: 'approved' })

const options = await approvals.resumeOptions(request?.runId ?? '')
if (options.ready) {
  const after = assistant(
    fakeModel([[{ type: 'text-delta', delta: 'Sent.' }, { type: 'finish', finishReason: { unified: 'stop' } }]]),
  )
  const result = await after.run(undefined, { resume: options.resume, approvals: options.approvals }).result
  console.log(result.stopReason, result.output) // end Sent.
}
```

### Asking the user

The model calls `ask` with a form; the run interrupts; the asker answers through the desk; the resumed run gives the model the answer:

```ts runnable
import { type AgentEvent, defineAgent } from '@lugos/core'
import { askTool, createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'

const form = {
  message: 'Which edition do you mean?',
  requestedSchema: {
    type: 'object',
    properties: { edition: { type: 'integer', minimum: 1, title: 'Edition' } },
    required: ['edition'],
  },
}
const agent = defineAgent({
  name: 'reader',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'ask', input: JSON.stringify(form) },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [{ type: 'text-delta', delta: 'The second edition.' }, { type: 'finish', finishReason: { unified: 'stop' } }],
  ]),
  tools: [askTool()],
  budget: { maxSteps: 4 },
})

const events: AgentEvent[] = []
for await (const event of agent.run('Tell me about the book.')) events.push(event)

const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.now() } })
await desk.record(events, { assignees: [], ttlMs: 3_600_000, asker: 'alice' })
const [question] = await desk.queue({ assignee: 'alice' })
const answered = await desk.answer(question?.requestId ?? '', {
  actor: 'alice',
  answer: 'approved',
  content: { edition: 2 },
})
console.log(answered.kind) // ok

const options = await desk.resumeOptions(question?.runId ?? '')
if (options.ready) {
  const result = await agent.run(undefined, { resume: options.resume, approvals: options.approvals }).result
  console.log(result.output) // The second edition.
}
```

`ask`'s messages are model text: a `beforeTool` middleware can guard them, or deny the call, before anything is asked.

## API surface

| Export | What it does |
|---|---|
| `createApprovals({ store, clock, runs? })` | Returns an `ApprovalDesk` over an `ApprovalStore`. Every time comes from `clock`. With `runs: { store, ids, leaseMs }` it returns a `DurableDesk`: run state lives in the `RunStore` `store`, never in the approval store (`saveRun`, `loadRun` and `claimRun` are not called); each lease owner is a new id from `ids`, and a lease lasts `leaseMs` from each write. `runs` without `ids`, or with a `leaseMs` that is not a positive integer, throws `LugosConfigError`. |
| `desk.durableRun({ parties? })` | On a desk with `runs`: the `SavePort` of one new run, to pass as `durable` to `agent.run`. `parties` (`{ agent, user? }`) is stored beside the run's state and comes back with each resume; a value shaped like a signed token throws `LugosConfigError`. Its created save creates the run's record with a new lease; every later save writes under that lease and renews it, the interrupt and end saves release it. A port reused for a second run, or passed to a resume, answers `lost` to its first save that does not fit, and the run ends with `run.error` `lease_lost`. |
| `desk.record(events, { assignees, ttlMs, asker? })` | Stores the requests of the `interrupt` events of one run (one event or a run's events), `pending`, with the request's `effect` (absent for a `beforeModel` interrupt) and its reason as `requestReason`, `createdAt` now and `expiresAt` now + `ttlMs`, and the run's latest state, unless the store already holds that exact state (a desk with `runs` writes request records only, and throws `LugosConfigError` before writing anything when the run store holds no record of the run, as for a run started without `durable`; a late recording of a run that was since resumed or ended gives `conflict` for each request). Returns one `ApprovalWrite` per request: `conflict` when its `requestId` exists, which is never overwritten. An elicitation request is stored with its `elicitation` and `assignees: [asker]`, whatever `assignees` says. An unknown-outcome request keeps `outcomeUnknown: { key }` and the given `assignees`. A `ttlMs` that is not a positive number, interrupts of two runs, or an elicitation request without `asker`, throw `LugosConfigError` before anything is written. |
| `desk.get(requestId)` | The record as read now: an overdue pending request reads as `expired`. |
| `desk.answer(requestId, { actor, answer, reason?, input?, content?, action?, approver?, authorization? })` | `answer: 'approved'` with an optional edited `input` (status `approved` or `edited`), or `'denied'` with an optional `reason`. An elicitation is approved with `content` that `checkElicitation` accepts (stored as `approved` with `content` and `action: 'accept'`), or denied: with `action: 'decline'` or `'cancel'` it is stored with that `action` and the reason `declined` or `cancelled`. Records `answeredBy` and `answeredAt`. Returns `{ kind: 'ok', record }`, the same record for a repeated answer (same actor, answer, edited input, content and action), `{ kind: 'conflict', record }` for a different answer, `{ kind: 'expired', record }` or `{ kind: 'missing' }`. An answer to an elicitation from an actor who is not among its assignees returns `{ kind: 'forbidden' }`; an elicitation approved without valid `content` or with `input`, and `content` or `action` on any other request, and an `input` on an unknown-outcome request (its retry runs with the same idempotency key, so with the same input), return `{ kind: 'invalid' }`. So does an `approver` or an `authorization` shaped like a signed token, and an `authorization` whose `validUntil` is already past, given to a pending request. Neither writes anything. A repeated answer keeps the `approver` and the `authorization` of the first one, and is accepted after their `validUntil`. |
| `desk.resumeOptions(runId, { agent? })` | `{ ready: true, resume, approvals, version }`, to pass to `agent.run(undefined, …)`, once every request pending in the run's latest state is answered or expired; this call claims the run. Otherwise `{ ready: false, pending }`, `{ ready: false, reason: 'claimed' }` or `{ ready: false, reason: 'missing' }` for an unknown run. With `agent`, a run whose stored state another agent recorded also reads as `missing`, before any claim, so it stays resumable by its own agent and the caller learns nothing of it. An expired request resumes as denied with the reason `expired`, and so does a request whose stored record belongs to another run or tool call. `version` is the claimed version, for `release`. On a desk with `runs` the run store decides: an `ended` run gives `{ ready: false, reason: 'ended', end }`, its stored `RunEnd`, and nothing runs; a live lease gives `claimed`; an interrupted run whose requests have no approval record yet gives `{ ready: false, reason: 'unrecorded', requests }`, the run's `interrupt` events rebuilt from the record, to pass to `record` (a missing record never resumes as denied). On such a desk a request whose stored record belongs to another run or tool call also counts as unrecorded and never resumes as denied: `record` cannot replace that record (its `put` meets a conflict), so the run stays `unrecorded` until an operator repairs the approval store; otherwise this call acquires a new lease and the ready answer also holds `durable`, the run's `SavePort` with the record's journal. The same call recovers a stranded run (a lease absent or expired), which has nothing left to answer. |
| `desk.release(runId, version)` | Gives up a claim that `resumeOptions` took at `version` when the run could not start (for example `agent.run` threw): if the run is still claimed at that version, saves its state again, unclaimed under a new version. The answers stay written, so the same resume can be sent again. Otherwise it does nothing. On a desk with `runs`, when the record still holds the lease at `version`, it releases it: a run that had not started again reads `interrupted`, a recovered run keeps `running` and reads `stranded`. |
| `desk.runAgent(runId)` | The `defineAgent` name recorded in the run's stored state, or `undefined` when the store holds no state for the run (the run record's, on a desk with `runs`). It only reads: nothing is claimed. A server can refuse a resume for another agent with it before writing any answer. |
| `desk.queue({ assignee })` | The assignee's pending requests, by creation time, expired ones left out. |
| `askTool({ name?, description? })` | A `read` tool, named `ask` by default, whose input is MCP's form request `{ mode?: 'form', message, requestedSchema }` and nothing else. `requestedSchema` is `{ $schema?, type: 'object', properties, required? }` whose properties are each one of MCP's string (`format` email, uri, date or date-time), number, integer, boolean, single-select (`enum`, `oneOf` of `{ const, title }`, legacy `enumNames`) or multi-select (`items` with `enum` or `anyOf`) schemas, with exactly MCP's keywords; a `default` must itself be a valid answer. Any other input (nesting, `$ref`, an unknown keyword or `format`, `mode: 'url'`, an extra key) gets an `input_invalid` result and nothing interrupts. A valid call interrupts with `elicitation: { message, requestedSchema }`; resumed with accepted `content`, it checks it again and returns `{ action: 'accept', content }`. |
| `parseElicitation(params)` | Checks MCP's `ElicitRequestFormParams` — `{ mode?: 'form', message, requestedSchema }` and no other key, `requestedSchema` an MCP form (the `ask` tool's input rule, ADR 0007, section 4) — and returns `{ value: { message, requestedSchema } }` or `{ issues }`. `@lugos/mcp` checks a server's form with it before interrupting (ADR 0010, section 4). |
| `checkElicitation(requestedSchema, content)` | The issues of `content` against a form, `[]` when it fits: an object holding every `required` property and no other key, each value of its property's type with no coercion; string lengths count code points; numbers within `minimum` and `maximum`, integers whole; select values among the choices, multi-select values distinct and within `minItems` and `maxItems`. `format` is an annotation and is not checked. A schema that is not an MCP form gives issues for any content. |
| `memoryApprovalStore()` | An empty in-memory `ApprovalStore` with `toJSON()`. `memoryApprovalStore.fromJSON(json)` restores one from that JSON. |
| `memoryApprovalStore({ clock })` | A managed memory approval store: the same methods, each with an optional trailing scope `{ tenant?, labels? }` (an absent tenant is its own partition, an empty one throws `LugosConfigError`), plus `delete(runId, scope?)`, `prune({ before, limit? }, scope?)` and `list({ limit, cursor?, labels?, updatedBefore?, updatedAfter? }, scope?)`. Its unit is a run id: the stored run and every request of the run, stamped with `clock.now()` at each write. `prune` takes only units with a stored run and no pending request still answerable at `before`. `toJSON()` keeps each unit's tenant, labels and last write; `memoryApprovalStore.fromJSON(json, { clock })` restores the managed store, and the plain store's JSON form is unchanged. It passes `approvalStoreLifecycleContract` and `opaqueFieldContract`. |
| `memoryRunStore()` | An empty in-memory `RunStore` that passes `runStoreContract` from `@lugos/testing/contracts`, for tests and single-process applications. A durable store is your adapter. |
| `memoryRunStore({ clock })` | A managed memory run store: `RunStore` with the same trailing scope, `delete`, `prune` (by `status`, `['ended']` by default; a running record is never pruned) and `list` (with a `status` filter). It passes `runStoreLifecycleContract` and `opaqueFieldContract`. |
| `runStatus(record, now)` | The status of a run read from its `RunRecord` at `now`: `{ kind: 'running' }` while its lease is live, `{ kind: 'stranded' }` once the lease is absent or `expiresAt ≤ now` (its process died or stopped writing; any resume can take it over), `{ kind: 'interrupted' }` (but `stranded` when every request is held, and so already answered), `{ kind: 'finished', stopReason, output? }` from its `RunEnd`, or `{ kind: 'failed', error }` for a `run.error`. Pure. |
| `mcpTaskStatus(status)` | The MCP Tasks `TaskStatus` (extension `io.modelcontextprotocol/tasks`, 2026-07-28) of a run status, per the table below. |
| `a2aTaskState(status)` | The A2A 1.0.1 `TaskState`, in its JSON form (the enum name), of a run status, per the table below. |

Types: `ApprovalDesk`, `DeskOptions` (the options of `createApprovals`), `DurableDesk`, `DurableRuns`, `DurableReadiness`, `AnswerInput`, `AnswerOutcome`, `RecordOptions`, `ResumeReadiness`, `InterruptEvent` (the `interrupt` event of `AgentEvent`), `Parsed` (what `parseElicitation` returns: a value or issues), `MemoryApprovalStore`, `MemoryApprovalStoreJSON`, `ManagedMemoryApprovalStore`, the managed store shapes (`ManagedRunStoreShape`, `ManagedApprovalStoreShape`, `LifecycleShape`, `ScopeShape`, `LabelsShape`, `ListQueryShape`, `PruneQueryShape`, `SummaryShape`, and the records with a typed state or ask: `RunRecordOf`, `StoredRunOf`, `ApprovalRecordOf`), `RunStatus`, `FinishedStopReason`, `McpTaskStatus` and `A2aTaskState` (each standard's full set of values). Records, statuses and the store ports (`ApprovalRecord`, `ApprovalStatus`, `ApprovalStore`, `RunRecord`, `RunStore`, `SavePort`) come from `@lugos/core`.

### Run status and task statuses

An application that serves lugos runs as MCP or A2A tasks reads each run's record and maps its status. lugos serves no task protocol itself and depends on neither specification.

| Run status | MCP `TaskStatus` | A2A `TaskState` |
|---|---|---|
| `running`, `stranded` | `working` | `TASK_STATE_WORKING` |
| `interrupted` | `input_required` | `TASK_STATE_INPUT_REQUIRED` |
| `finished: end` | `completed` | `TASK_STATE_COMPLETED` |
| `finished: max_steps` or `budget` | `completed` | `TASK_STATE_FAILED` |
| `finished: denied` | `completed` | `TASK_STATE_REJECTED` |
| `finished: aborted` | `cancelled` | `TASK_STATE_CANCELED` |
| `failed` (a `run.error`) | `completed` | `TASK_STATE_FAILED` |

- MCP's `completed` carries the result, errors included (with `isError: true`); MCP's `failed` is for JSON-RPC errors, so it is never produced. A server that chooses to answer a `run.error` with a JSON-RPC error uses `failed` itself.
- A2A's `TASK_STATE_UNSPECIFIED`, `TASK_STATE_SUBMITTED` (a run is recorded when it starts, so it is `running` at once) and `TASK_STATE_AUTH_REQUIRED` (credentials are the caller's) are never produced.
- A `stranded` run reads as working because it is recoverable; marking it failed after some time is the server's policy.
- A run whose requests are all answered but not yet resumed still reads `interrupted`: the answers travel with the resume.
- A run whose every request is **held** (see below) reads `stranded`, and so working: no human is expected, and what it needs is another resume. If one request waits for a human, the run reads `interrupted`.
- `RunEnd.output`, and so the `output` of a finished status, is the run's output as JSON data. With an output schema that transforms its value, it is the parsed answer **before** the transform, so it can differ from `RunResult.output`.

Who may answer an approval request is the application's rule: `answer` records the `actor` and does not check it against the assignees. An elicitation is different: as MCP requires, it is bound to the user it asks, and only its asker may answer it. The asker is the actor of the request whose execution raised the question, so when a reviewer's resume lets a run continue and the model then asks, the reviewer is asked. Without the desk (the core alone has no actor), binding an answer to its asker is the application's job.

As MCP requires, a form must never ask for passwords, API keys, access tokens or payment credentials; lugos cannot detect such a request, so word your instructions accordingly. MCP `default` values let the model pre-fill a form, which the user reviews before submitting.

A claim is released only by `release`, when the run could not start. Without `runs`, a run claimed by a process that dies mid-run stays claimed, and resuming it from your own copy of the state risks running its tools twice; with `runs`, its lease expires and the next `resumeOptions` recovers it.

### Who asked, who acts, who approved

An approval that the desk stores is evidence, not an authorization. Three optional references say who stands behind it, each a `PartyRef` (`{ kind, issuer?, subject }`) or an `AuthorizationRef` (`{ type, reference, validUntil? }`) that only its issuer resolves:

- `parties` on the run: the agent that acts and the user it acts for, given to `desk.durableRun`. Without `runs` there is no run record, so pass them in the run's `context`.
- `approver` on the answer: who decided, with its issuer. `actor` stays the plain name recorded as `answeredBy`.
- `authorization` on an approval: the id of the grant, decision or transaction. Past its `validUntil`, nothing starts: the run asks again, with the edited input, the form and the possible earlier effect of the first request. The limit is read twice: on the desk's clock when the run resumes, then on the agent's clock just before the start, since a call can wait behind another one or for `authorize`. Past it at that second point, the call is held, and the next `resumeOptions` asks again. Give the two the same time.

The tool receives all of them as `ctx.approval`, and so does `authorize`. Give **references, never tokens**: they are audited in clear, and stored in clear unless the stores are encrypted with `@lugos/governance`, which seals them. The desk refuses a value shaped like a signed token (a JSON Web Token); an opaque token has no shape, so this check helps and proves nothing.

### Rights at the start: `authorize` and `beforeTool`

A run can wait for days between the approval and the start. Set `authorize` on the agent (`@lugos/core`) to ask, just before each start that an approval allows, whether the right still holds. It completes `beforeTool`; the two are never asked about the same start, so a policy that must hold for every call goes in both:

| When | `beforeTool` | `authorize` |
|---|---|---|
| A first start that no human approved | Asked | Not asked |
| A start that an approval allows, at the resume and at each recovery after it | Not asked again | Asked |
| A recovery before any approval | Asked again | Not asked |
| The journal holds the call's outcome | Cannot change it | Not asked |
| It refuses a call that never started | The model reads `denied` | The model reads `denied` |
| It refuses a call that may have run | The model reads `tool_outcome_unknown` | The model reads `tool_outcome_unknown` |
| It fails | The run ends with an error | The call is **held**: the run stops with the same request, already answered |

- **Held, not denied.** A rights service that is down, slow or incoherent never cancels an approved action. The other calls of the reply settle, the run is saved as interrupted with the same request and `held: n`, and the stored answer serves the next `resumeOptions`. `resumeOptions` answers ready each time, so wait between two attempts. Call `record` on the events as usual: the request is already there, a held form needs no `asker`, and a desk without `runs` gives up its claim that way.
- **A lapsed authorization holds the call too**, when its `validUntil` passes between the resume and the start. The next resume asks a human again.
- **Its time limit is shorter than the lease.** The lease is not renewed while `authorize` is asked, so `authorizeTimeoutMs` must stay well under `leaseMs`. When the limit is too long, another process may take the run; the late one then ends with `lease_lost` before any effect. The limit is a timer, so it needs a free event loop: an `authorize` that blocks it (a synchronous call, a long computation) and then answers `proceed` starts the call, however late. Only a lease taken by another process, or a past `validUntil`, still stops it.
- **A window remains** between the check and the effect. The service that the tool calls must check too.
- **Finish the upgrade first.** A process on an earlier version resumes an approved call without asking `authorize`.

### Durable runs

- **The guarantee.** For a `write` or `external` tool, lugos calls `execute` at most once per idempotency key and per human approval, unless the tool declares `idempotent: true`; `read` tools and hooks run at least once. Forward `ctx.idempotencyKey` to the service a tool calls (for example as an `Idempotency-Key` header), and declare `idempotent: true` only when that service applies one effect per key.
- **A retry keeps the edit.** The question about a call with an unknown outcome shows the input the call runs with, as a human edited it if one did, and the approved retry runs with it. **Finish the upgrade before a person approves such a retry**: a process on an earlier version, given a state saved by this one, shows the edited input and still runs the original.
- **Keep a tool while a saved run may call it.** When a later deployment has removed or renamed it, a saved outcome is still used and a call that may have run reads `tool_outcome_unknown`, but nobody can approve its retry. Keep its declaration too, until no saved run can still call it: once a tool becomes `idempotent`, a call that had begun before runs again with no human ([ADR 0008](../../../docs/decisions/0008-durable-runs.md), section 5).
- **Sizing `leaseMs`.** It must exceed the longest gap between two save points of a run (`read` tools, hooks, output checks and the conversation append run between them) plus the clock skew between your processes. Safety rests on fencing and keys, not on clocks: a lease that expires too early costs an unknown-outcome request, never a second execution without a decision.
- **Costs.** A crash during a model call costs one more model call, charged its worst case and marked `estimated`. A run store that never answers holds its run, an abort included: its timeout is the adapter's.
- **Aborts.** Aborting a durable run ends it for good, so a graceful shutdown must not abort its runs: let their leases expire. A durable resume whose signal had already aborted leaves its lease to expire.
- **A stranded new run** is recovered by calling `desk.resumeOptions(runId)` and running it with the same per-run `context` and `model`. When it answers `missing` (the process died before the run was created), start the run again only once the first process is known to be dead; otherwise its work may run twice under different keys.

### Managed stores

- **Deletion wins.** Deleting a run whose lease is live is allowed: its holder's next write gives `lost` and the run ends with `lease_lost`. `prune` never deletes a `running` record.
- **The deletion order.** A durable run's approvals go after its run record: prune runs, delete the approval unit of each run id returned, then prune approvals and conversations ([`@lugos/governance`](../governance/README.md) documents the order and `forget` follows it). A desk's `resumeOptions` then answers `missing` for a removed run, never `unrecorded`, and a durable desk refuses to re-record its interrupts. Re-recording a non-durable run's interrupts after a sweep is your explicit act.
- **Two clocks.** A record's `updatedAt` comes from the store's clock; `prune({ before })` compares your `before` with it, so the two should agree, and `list`'s cursor assumes the store's clock never goes back.

## Non-goals

- No storage engine: the caller passes `ApprovalStore` and `RunStore` adapters; the memory stores are for tests.
- No timers: an expired request is detected when it is read.
- No access control, notifications or user interface.
- No workflow suspension: it gets its own port.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
