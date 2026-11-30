# @lugos/hitl

> **Status: pre-alpha, not published.** Milestone M2: approval requests that survive a restart. Milestone M3: records carry the tool's effect and the request's reason, and a resume checks the run's agent.

## Purpose

`@lugos/hitl` persists the approval requests of interrupted runs, so that a human can answer them later, possibly after a process restart, and the run resumes exactly once.

- **Records.** `record` stores each request of a run's `interrupt` events as `pending`, with the tool's `effect` when the request concerns a tool call, the request's reason as `requestReason`, its assignees, `createdAt` and `expiresAt` from the clock, and stores the run's latest state once.
- **Answers.** A request moves from `pending` to exactly one terminal status: `approved`, `edited` (approved with a new input), `denied` or `expired`. Repeating the same answer returns the same record; a different answer returns `{ kind: 'conflict', record }`.
- **Expiry needs no timer.** A pending request whose `expiresAt` is reached reads as `expired`, cannot be answered and resumes as denied with the reason `expired`.
- **Resuming happens once.** `resumeOptions` claims the run through the store's compare-and-set, so a second caller gets `{ ready: false, reason: 'claimed' }` and an approved tool never runs twice.

Storage is the caller's adapter: any `ApprovalStore` from `@lugos/core` that passes `approvalStoreContract` from `@lugos/testing/contracts`. The package ships `memoryApprovalStore`, which serializes to JSON for tests.

## Install

Not published yet. Once it is published:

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

## API surface

| Export | What it does |
|---|---|
| `createApprovals({ store, clock })` | Returns an `ApprovalDesk` over an `ApprovalStore`. Every time comes from `clock`. |
| `desk.record(events, { assignees, ttlMs })` | Stores the requests of the `interrupt` events of one run (one event or a run's events), `pending`, with the request's `effect` (absent for a `beforeModel` interrupt) and its reason as `requestReason`, `createdAt` now and `expiresAt` now + `ttlMs`, and the run's latest state, unless the store already holds that exact state. Returns one `ApprovalWrite` per request: `conflict` when its `requestId` exists, which is never overwritten. A `ttlMs` that is not a positive number, or interrupts of two runs, throw `LugosConfigError`. |
| `desk.get(requestId)` | The record as read now: an overdue pending request reads as `expired`. |
| `desk.answer(requestId, { actor, answer, reason?, input? })` | `answer: 'approved'` with an optional edited `input` (status `approved` or `edited`), or `'denied'` with an optional `reason`. Records `answeredBy` and `answeredAt`. Returns `{ kind: 'ok', record }`, the same record for a repeated answer (same actor, answer and edited input), `{ kind: 'conflict', record }` for a different answer, `{ kind: 'expired', record }` or `{ kind: 'missing' }`. |
| `desk.resumeOptions(runId, { agent? })` | `{ ready: true, resume, approvals }`, to pass to `agent.run(undefined, …)`, once every request pending in the run's latest state is answered or expired; this call claims the run. Otherwise `{ ready: false, pending }`, `{ ready: false, reason: 'claimed' }` or `{ ready: false, reason: 'missing' }` for an unknown run. With `agent`, a run whose stored state another agent recorded also reads as `missing`, before any claim, so it stays resumable by its own agent and the caller learns nothing of it. An expired request resumes as denied with the reason `expired`, and so does a request whose stored record belongs to another run or tool call. A claim is never released: after a crash during a resume, resume from your own copy of the state. |
| `desk.runAgent(runId)` | The `defineAgent` name recorded in the run's stored state, or `undefined` when the store holds no state for the run. It only reads: nothing is claimed. A server can refuse a resume for another agent with it before writing any answer. |
| `desk.queue({ assignee })` | The assignee's pending requests, by creation time, expired ones left out. |
| `memoryApprovalStore()` | An empty in-memory `ApprovalStore` with `toJSON()`. `memoryApprovalStore.fromJSON(json)` restores one from that JSON. |

Types: `ApprovalDesk`, `AnswerInput`, `AnswerOutcome`, `RecordOptions`, `ResumeReadiness`, `MemoryApprovalStore`, `MemoryApprovalStoreJSON`. Records, statuses and the store port (`ApprovalRecord`, `ApprovalStatus`, `ApprovalStore`) come from `@lugos/core`.

Who may answer a request is the application's rule: `answer` records the `actor` and does not check it against the assignees.

## Non-goals

- No storage engine: the caller passes an `ApprovalStore` adapter; the memory store is for tests.
- No timers: an expired request is detected when it is read.
- No access control, notifications or user interface.
- No workflow suspension: it gets its own port.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
