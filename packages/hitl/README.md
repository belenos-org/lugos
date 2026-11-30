# @lugos/hitl

> **Status: pre-alpha, not published.** Milestone M2: approval requests that survive a restart. Milestone M3: records carry the tool's effect and the request's reason, and a resume checks the run's agent. Milestone M4: the `ask` tool asks the user a question with an MCP form, the answer is bound to the user who was asked, and a claim can be released. Milestone M5 (in progress): a run's status derived from its run record, mapped to MCP Tasks and A2A task states.

## Purpose

`@lugos/hitl` persists the approval requests of interrupted runs, so that a human can answer them later, possibly after a process restart, and the run resumes exactly once.

- **Records.** `record` stores each request of a run's `interrupt` events as `pending`, with the tool's `effect` when the request concerns a tool call, the request's reason as `requestReason`, its assignees, `createdAt` and `expiresAt` from the clock, and stores the run's latest state once.
- **Answers.** A request moves from `pending` to exactly one terminal status: `approved`, `edited` (approved with a new input), `denied` or `expired`. Repeating the same answer returns the same record; a different answer returns `{ kind: 'conflict', record }`.
- **Expiry needs no timer.** A pending request whose `expiresAt` is reached reads as `expired`, cannot be answered and resumes as denied with the reason `expired`.
- **Resuming happens once.** `resumeOptions` claims the run through the store's compare-and-set, so a second caller gets `{ ready: false, reason: 'claimed' }` and an approved tool never runs twice.
- **Questions to the user.** `askTool()` lets the model ask a question with an MCP 2026-07-28 form (`message`, `requestedSchema`). The run interrupts with an elicitation request, recorded like an approval request but assigned to its asker alone; the answer is checked against the form, and the resumed `ask` call gives the model MCP's `{ action: 'accept', content }`.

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
| `createApprovals({ store, clock })` | Returns an `ApprovalDesk` over an `ApprovalStore`. Every time comes from `clock`. |
| `desk.record(events, { assignees, ttlMs, asker? })` | Stores the requests of the `interrupt` events of one run (one event or a run's events), `pending`, with the request's `effect` (absent for a `beforeModel` interrupt) and its reason as `requestReason`, `createdAt` now and `expiresAt` now + `ttlMs`, and the run's latest state, unless the store already holds that exact state. Returns one `ApprovalWrite` per request: `conflict` when its `requestId` exists, which is never overwritten. An elicitation request is stored with its `elicitation` and `assignees: [asker]`, whatever `assignees` says. A `ttlMs` that is not a positive number, interrupts of two runs, or an elicitation request without `asker`, throw `LugosConfigError` before anything is written. |
| `desk.get(requestId)` | The record as read now: an overdue pending request reads as `expired`. |
| `desk.answer(requestId, { actor, answer, reason?, input?, content?, action? })` | `answer: 'approved'` with an optional edited `input` (status `approved` or `edited`), or `'denied'` with an optional `reason`. An elicitation is approved with `content` that `checkElicitation` accepts (stored as `approved` with `content` and `action: 'accept'`), or denied: with `action: 'decline'` or `'cancel'` it is stored with that `action` and the reason `declined` or `cancelled`. Records `answeredBy` and `answeredAt`. Returns `{ kind: 'ok', record }`, the same record for a repeated answer (same actor, answer, edited input, content and action), `{ kind: 'conflict', record }` for a different answer, `{ kind: 'expired', record }` or `{ kind: 'missing' }`. An answer to an elicitation from an actor who is not among its assignees returns `{ kind: 'forbidden' }`; an elicitation approved without valid `content` or with `input`, and `content` or `action` on any other request, return `{ kind: 'invalid' }`. Neither writes anything. |
| `desk.resumeOptions(runId, { agent? })` | `{ ready: true, resume, approvals, version }`, to pass to `agent.run(undefined, …)`, once every request pending in the run's latest state is answered or expired; this call claims the run. Otherwise `{ ready: false, pending }`, `{ ready: false, reason: 'claimed' }` or `{ ready: false, reason: 'missing' }` for an unknown run. With `agent`, a run whose stored state another agent recorded also reads as `missing`, before any claim, so it stays resumable by its own agent and the caller learns nothing of it. An expired request resumes as denied with the reason `expired`, and so does a request whose stored record belongs to another run or tool call. `version` is the claimed version, for `release`. |
| `desk.release(runId, version)` | Gives up a claim that `resumeOptions` took at `version` when the run could not start (for example `agent.run` threw): if the run is still claimed at that version, saves its state again, unclaimed under a new version. The answers stay written, so the same resume can be sent again. Otherwise it does nothing. |
| `desk.runAgent(runId)` | The `defineAgent` name recorded in the run's stored state, or `undefined` when the store holds no state for the run. It only reads: nothing is claimed. A server can refuse a resume for another agent with it before writing any answer. |
| `desk.queue({ assignee })` | The assignee's pending requests, by creation time, expired ones left out. |
| `askTool({ name?, description? })` | A `read` tool, named `ask` by default, whose input is MCP's form request `{ mode?: 'form', message, requestedSchema }` and nothing else. `requestedSchema` is `{ $schema?, type: 'object', properties, required? }` whose properties are each one of MCP's string (`format` email, uri, date or date-time), number, integer, boolean, single-select (`enum`, `oneOf` of `{ const, title }`, legacy `enumNames`) or multi-select (`items` with `enum` or `anyOf`) schemas, with exactly MCP's keywords; a `default` must itself be a valid answer. Any other input (nesting, `$ref`, an unknown keyword or `format`, `mode: 'url'`, an extra key) gets an `input_invalid` result and nothing interrupts. A valid call interrupts with `elicitation: { message, requestedSchema }`; resumed with accepted `content`, it checks it again and returns `{ action: 'accept', content }`. |
| `checkElicitation(requestedSchema, content)` | The issues of `content` against a form, `[]` when it fits: an object holding every `required` property and no other key, each value of its property's type with no coercion; string lengths count code points; numbers within `minimum` and `maximum`, integers whole; select values among the choices, multi-select values distinct and within `minItems` and `maxItems`. `format` is an annotation and is not checked. A schema that is not an MCP form gives issues for any content. |
| `memoryApprovalStore()` | An empty in-memory `ApprovalStore` with `toJSON()`. `memoryApprovalStore.fromJSON(json)` restores one from that JSON. |
| `runStatus(record, now)` | The status of a run read from its `RunRecord` at `now`: `{ kind: 'running' }` while its lease is live, `{ kind: 'stranded' }` once the lease is absent or `expiresAt ≤ now` (its process died or stopped writing; any resume can take it over), `{ kind: 'interrupted' }`, `{ kind: 'finished', stopReason, output? }` from its `RunEnd`, or `{ kind: 'failed', error }` for a `run.error`. Pure. |
| `mcpTaskStatus(status)` | The MCP Tasks `TaskStatus` (extension `io.modelcontextprotocol/tasks`, 2026-07-28) of a run status, per the table below. |
| `a2aTaskState(status)` | The A2A 1.0.1 `TaskState`, in its JSON form (the enum name), of a run status, per the table below. |

Types: `ApprovalDesk`, `AnswerInput`, `AnswerOutcome`, `RecordOptions`, `ResumeReadiness`, `MemoryApprovalStore`, `MemoryApprovalStoreJSON`, `RunStatus`, `FinishedStopReason`, `McpTaskStatus` and `A2aTaskState` (each standard's full set of values). Records, statuses and the store port (`ApprovalRecord`, `ApprovalStatus`, `ApprovalStore`) come from `@lugos/core`.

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
- `RunEnd.output`, and so the `output` of a finished status, is the run's output as JSON data. With an output schema that transforms its value, it is the parsed answer **before** the transform, so it can differ from `RunResult.output`.

Who may answer an approval request is the application's rule: `answer` records the `actor` and does not check it against the assignees. An elicitation is different: as MCP requires, it is bound to the user it asks, and only its asker may answer it. The asker is the actor of the request whose execution raised the question, so when a reviewer's resume lets a run continue and the model then asks, the reviewer is asked. Without the desk (the core alone has no actor), binding an answer to its asker is the application's job.

As MCP requires, a form must never ask for passwords, API keys, access tokens or payment credentials; lugos cannot detect such a request, so word your instructions accordingly. MCP `default` values let the model pre-fill a form, which the user reviews before submitting.

A claim is released only by `release`, when the run could not start. Until claims expire (M5), a run claimed by a process that dies mid-run stays claimed, and resuming it from your own copy of the state risks running its tools twice.

## Non-goals

- No storage engine: the caller passes an `ApprovalStore` adapter; the memory store is for tests.
- No timers: an expired request is detected when it is read.
- No access control, notifications or user interface.
- No workflow suspension: it gets its own port.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
