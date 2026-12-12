# Guide: let a human approve with `@lugos/hitl`

This guide builds a refund assistant whose large refunds wait for a person in the finance team: the run pauses, the request survives a restart, a reviewer approves or edits it, and the run resumes exactly once. The reference for every option is the [`@lugos/hitl` README](../../typescript/packages/hitl/README.md).

## The problem

A support assistant may refund small amounts on its own, but a refund above 50 EUR is a `write` that a person in finance must approve, maybe hours later, from another process. The reviewer may lower the amount before approving. Whatever happens, the refund must be paid once: never twice because two reviewers clicked, never after the request has expired.

The core already pauses a run before a tool call that needs approval: the run ends with the stop reason `interrupted` and a JSON-safe state. `@lugos/hitl` adds the **approval desk** around it: it records each request in an `ApprovalStore` with its assignees and expiry, takes the reviewers' answers, and hands back the resume options once, by compare-and-set. Here the store is the in-memory one that `@lugos/hitl` ships for tests, and the model is scripted.

## A complete program

```ts runnable
import { type AgentEvent, defineAgent } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel, sequentialIds } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

const paid: { orderId: string; amount: number; key: string }[] = []

const issueRefund = defineTool({
  name: 'issue_refund',
  description: 'Refund an order, in EUR.',
  input: z.object({ orderId: z.string(), amount: z.number().positive() }),
  effect: 'write',
  // A predicate on the validated input: only large refunds wait for a person.
  needsApproval: ({ amount }) => amount > 50,
  execute: ({ orderId, amount }, ctx) => {
    // Forward the idempotency key to the payment service so that it pays once per key.
    paid.push({ orderId, amount, key: ctx.idempotencyKey })
    return { refunded: amount }
  },
})

const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'issue_refund', input: '{"orderId":"A-1001","amount":80}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'A refund of 60 EUR is on its way.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ],
  { id: 'fake:refunds' },
)
const refunds = defineAgent({
  name: 'refunds',
  instructions: 'Refund damaged orders with issue_refund.',
  model,
  tools: [issueRefund],
  budget: { maxSteps: 4 },
  ids: sequentialIds('refund-'),
})

// 1. The run pauses before the tool call.
const events: AgentEvent[] = []
for await (const event of refunds.run('Order A-1001 arrived broken, I paid 80 EUR.')) events.push(event)
console.log(events.at(-1)) // { type: 'run.finished', stopReason: 'interrupted' }

// 2. The desk records the request for the finance team; requests expire after a day.
let now = Date.UTC(2026, 0, 1, 9)
const clock = { now: () => now }
const store = memoryApprovalStore()
await createApprovals({ store, clock }).record(events, { assignees: ['finance'], ttlMs: 86_400_000 })

// 3. A restart: the store comes back from its JSON; a new desk reads it.
const desk = createApprovals({ store: memoryApprovalStore.fromJSON(JSON.parse(JSON.stringify(store))), clock })
now += 3_600_000 // an hour later

// 4. A reviewer reads the queue and approves a lower amount.
const [request] = await desk.queue({ assignee: 'finance' })
if (request === undefined) throw new Error('no pending request')
console.log(request.toolName, request.input, request.effect, request.requestReason)
const answered = await desk.answer(request.requestId, {
  actor: 'bea@finance',
  answer: 'approved',
  input: { orderId: 'A-1001', amount: 60 },
})
console.log(answered.kind, answered.kind === 'ok' ? answered.record.status : '') // 'ok' 'edited'

// 5. Resume once: the desk claims the run, then the agent runs from the saved state.
const options = await desk.resumeOptions(request.runId, { agent: 'refunds' })
if (!options.ready) throw new Error('not ready')
const result = await refunds.run(undefined, { resume: options.resume, approvals: options.approvals }).result
console.log(result.stopReason, result.output) // 'end' 'A refund of 60 EUR is on its way.'
console.log(paid) // [ { orderId: 'A-1001', amount: 60, key: 'refund-1:1:0' } ]

// A second resume, from a double click or another process, gets nothing to run.
console.log(await desk.resumeOptions(request.runId)) // { ready: false, reason: 'claimed' }
if (paid.length !== 1 || paid[0]?.amount !== 60) throw new Error('the refund must be paid once, edited')
```

## The steps

1. **The tool declares its effect.** `issue_refund` is a `write`. Its `needsApproval` is a predicate on the validated input, so a 20 EUR refund runs at once and an 80 EUR one waits. `needsApproval: true` would make every tool call wait.
2. **The interrupt.** When the model asks for a large refund, the tool does not run. The run emits an `interrupt` event per approval request, each with the run's serialized state, and ends with `interrupted`. Keep those events on your server: the state is sensitive and never goes to a browser as is.
3. **Recording.** `desk.record(events, { assignees, ttlMs })` stores each request as `pending`, with the tool's name, input and `effect`, the request's reason, `createdAt` and `expiresAt` from the desk's clock, and stores the run's latest state. Who the assignees are is your rule; the desk only records them.
4. **The restart.** Nothing lives in memory between the pause and the answer: `memoryApprovalStore` serializes to JSON for this demonstration, and your own `ApprovalStore` adapter (checked by `approvalStoreContract` from `@lugos/testing/contracts`) keeps it in your database.
5. **The answer.** `desk.answer` moves the request from `pending` to exactly one terminal status: `approved`, `edited` when an `input` replaces the model's, or `denied`. It records `answeredBy` and `answeredAt`. The edited input is validated again by the tool's schema when the run resumes. An answer may also say who decided (`approver`) and under which grant (`authorization`): see below.
6. **The resume.** `desk.resumeOptions(runId, { agent })` returns `ready: true` once every request is answered or expired, and claims the run by compare-and-set; passing `agent` refuses a run that another agent recorded. `refunds.run(undefined, { resume, approvals })` continues the **same** run: the approved tool call runs with the edited input, the model receives `{ editedInput, output }`, and the run ends with `end`.
7. **Exactly once.** The claim is taken once, so the second `resumeOptions` answers `claimed` and nothing runs twice. `ctx.idempotencyKey` (`runId:step:index`) is stable across the pause; forward it to the payment service as a second line of defence. For runs that must survive a crash *during* a tool call, the desk's `runs` option adds durable runs under leases (see the README).

### Who asked, who acts, who approved

Give the desk references to the parties, never tokens: `desk.durableRun({ parties: { agent, user } })` when the run starts, then `approver` and `authorization: { type, reference, validUntil? }` with the answer. The tool receives them as `ctx.approval` and can exchange the reference for a fresh credential. When `validUntil` has passed, at the resume or just before the start, nothing starts and the run asks again. The complete program is the usage test [`keep-who-asked-and-who-approved.test.ts`](../../typescript/packages/hitl/test/usage/keep-who-asked-and-who-approved.test.ts).

### Rights asked again at the start

Between the approval and the resume, the approver may lose the right to approve. `beforeTool` is not asked again about an approved call; set `authorize` on the agent instead:

```ts
import type { Authorize, PartyRef } from '@lugos/core'

declare const rights: {
  allows(who: PartyRef | undefined, tool: string, signal: AbortSignal): Promise<boolean>
}

// Give it to `defineAgent`, with `authorizeTimeoutMs: 2_000`: shorter than the lease.
export const authorize: Authorize = async ({ name, approval }, { signal }) =>
  (await rights.allows(approval.approver, name, signal))
    ? { kind: 'proceed' }
    : { kind: 'deny', reason: 'The approver no longer has this right.' }
```

- `deny`: the call does not start. The model reads `denied`, or `tool_outcome_unknown` when the call may have run before a crash.
- A throw, the end of the time limit or any other answer **holds** the call: the run stops with the same request, already answered. Resume it later with the same answer; nobody has to approve twice.

The [README](../../typescript/packages/hitl/README.md#rights-at-the-start-authorize-and-beforetool) has the table of `authorize` beside `beforeTool`. The complete program is [`check-a-right-before-an-approved-call-starts.test.ts`](../../typescript/packages/core/test/usage/check-a-right-before-an-approved-call-starts.test.ts).

### Keep runs and approvals per tenant

Give `memoryRunStore` or `memoryApprovalStore` a `clock` and it returns a managed store: the same store port, each method with an optional last scope `{ tenant, labels }`, plus `delete`, `prune` and `list`. A tenant is a partition of its own (an absent tenant too: never a wildcard), labels are your metadata on the records a call creates, and every write is stamped with the clock. Your database adapter does the same and runs the lifecycle contracts of `@lugos/testing/contracts` ([testing guide](testing.md)); `@lugos/governance` binds a scope once per request with `scoped` ([governance guide](governance.md)).

```ts runnable
import type { SerializedRunState } from '@lugos/core'
import { memoryApprovalStore } from '@lugos/hitl'

let now = 1_000
const store = memoryApprovalStore({ clock: { now: () => now } })
const state: SerializedRunState = {
  version: 1,
  runId: 'run-1',
  agent: 'refunds',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Refund order A-1001' }] }],
  step: 1,
  usage: { inputTokens: 1, outputTokens: 0 },
  pendingToolCalls: [],
  toolResults: [],
  approvals: [],
}

// Two tenants save the same run id: two units, each invisible to the other.
await store.saveRun('run-1', state, { tenant: 'acme', labels: { subject: 'ada' } })
now = 2_000
await store.saveRun('run-1', state, { tenant: 'globex' })
if ((await store.delete('run-1', { tenant: 'acme' })).kind !== 'ok') throw new Error('not deleted')
if ((await store.loadRun('run-1', { tenant: 'globex' })) === undefined) throw new Error('globex lost its run')

// List by closed filters, a page at a time; prune by the time of the last write.
const page = await store.list({ limit: 10 }, { tenant: 'globex' })
console.log(page.items) // [ { id: 'run-1', updatedAt: 2000, labels: {} } ]
const { deleted } = await store.prune({ before: 2_500 }, { tenant: 'globex' })
if (deleted.join() !== 'run-1') throw new Error('not pruned')
```

The unit of an approval store is a run id: its stored run and every request of the run. `prune` takes only units with a stored run and no pending request still answerable at `before`; a durable run's approvals are deleted after its run record, by id (the order is in the governance guide). A run store's `prune` takes `ended` records by default, never `running` ones; a running run you `delete` ends with `lease_lost` at its next write. `prune` compares your `before` with the store's clock, so the two should agree, and `list`'s cursor assumes that clock never goes back.

## Failure cases

```ts runnable
import { type AgentEvent, defineAgent, LugosConfigError, type Tool } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'

const refund: Tool = {
  name: 'issue_refund',
  description: 'Refund an order.',
  inputSchema: { type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] },
  effect: 'write',
  needsApproval: true,
  execute: () => ({ refunded: true }),
}
const askRefund = [
  { type: 'tool-call', callId: 'call-1', name: 'issue_refund', input: '{"amount":80}' },
  { type: 'finish', finishReason: { unified: 'tool-calls' } },
] as const
const reply = [{ type: 'text-delta', delta: 'I could not refund it.' }, { type: 'finish', finishReason: { unified: 'stop' } }] as const
const agent = defineAgent({ name: 'refunds', model: fakeModel([[...askRefund], [...reply], [...askRefund], [...reply]]), tools: [refund], budget: { maxSteps: 4 } })

let now = Date.UTC(2026, 0, 1)
const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => now } })
const pause = async () => {
  const events: AgentEvent[] = []
  for await (const event of agent.run('Refund my order.')) events.push(event)
  await desk.record(events, { assignees: ['finance'], ttlMs: 60_000 })
  const [request] = await desk.queue({ assignee: 'finance' })
  if (request === undefined) throw new Error('no request')
  return request
}

// Denied: the tool does not run and the model gets a denied tool result.
const first = await pause()
await desk.answer(first.requestId, { actor: 'bea', answer: 'denied', reason: 'no proof of damage' })
// A different answer to the same request is a conflict; the first answer stands.
console.log((await desk.answer(first.requestId, { actor: 'carl', answer: 'approved' })).kind) // 'conflict'
const denied = await desk.resumeOptions(first.runId)
if (denied.ready) {
  for await (const event of agent.run(undefined, { resume: denied.resume, approvals: denied.approvals })) {
    if (event.type === 'tool.result') console.log(event.result.kind, event.result.output)
    // 'denied' { code: 'denied', message: 'no proof of damage' }
  }
}

// Expired: past its expiresAt, a request cannot be answered and resumes as denied.
const second = await pause()
now += 120_000
console.log((await desk.answer(second.requestId, { actor: 'bea', answer: 'approved' })).kind) // 'expired'
const expired = await desk.resumeOptions(second.runId)
console.log(expired.ready && expired.approvals[second.requestId]) // { answer: 'denied', reason: 'expired' }

// An unknown run, and a configuration mistake.
console.log(await desk.resumeOptions('no-such-run')) // { ready: false, reason: 'missing' }
try {
  await desk.record([], { assignees: [], ttlMs: 0 })
} catch (error) {
  console.log(error instanceof LugosConfigError) // true: ttlMs must be positive
}
```

- **Denied**: the tool call does not run; the model receives a denied tool result `{ code: 'denied', message }` with the reviewer's reason, and decides what to say. Denied, never "rejected".
- **Conflict**: a different answer to an answered request returns `{ kind: 'conflict', record }` and changes nothing; the same answer repeated returns the same record.
- **Expired**: there is no timer. A pending request whose `expiresAt` has passed reads as `expired`, cannot be answered, and resumes as denied with the reason `expired`.
- **`claimed`**: the run was already claimed by an earlier `resumeOptions`. If that resume could not start (for example `agent.run` threw), give the claim back with `desk.release(runId, version)`.
- **`missing`**: the store holds no such run, or, with `agent`, one that another agent recorded.
- **Not ready**: `{ ready: false, pending }` lists requests still waiting for an answer.
- **Forbidden and invalid answers**: a question asked through `askTool` may be answered only by its asker (`forbidden` otherwise), and answers that do not fit the request are `invalid`; neither writes anything.
- **`LugosConfigError`**: a `ttlMs` that is not positive, interrupts of two runs in one `record`, or, in the core, a resume that lacks an answer to one of its requests.

## Next guide

You can now build an agent that reads, cites and asks before it acts. The [evals guide](evals.md) shows how to measure it on a golden set: scores, abstentions, and a report you can compare between versions.
