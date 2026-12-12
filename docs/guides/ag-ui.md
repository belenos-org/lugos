# Guide: stream a run to a web client with `@lugos/ag-ui`

This guide serves an agent to a browser over AG-UI: the client posts a question, receives the run as Server-Sent Events, and answers an approval request from the page, which resumes the run on the server. The reference for every option is the [`@lugos/ag-ui` README](../../typescript/packages/ag-ui/README.md).

## The problem

A restaurant's web page has a booking assistant. The visitor types "A table for two tonight at 8"; the page must show the answer as it streams, show the tool calls as they happen, and, because booking is an `external` effect, ask the visitor to confirm before the table is booked. The confirmation comes back as a new HTTP request, maybe from a reloaded page, and must resume the same run, once.

AG-UI is an open protocol between agents and user interfaces: a client posts a `RunAgentInput` and reads a stream of typed events. `@lugos/ag-ui` maps a lugos run to those events and provides `aguiHandler`, a function from a Web-standard `Request` to a `Response`, which any server can mount. Its hooks keep every policy yours: `start` decides who may run what, `interrupts` records approval requests, and `resume` turns the client's answers into a resume. The approval desk of the [hitl guide](hitl.md) stores the requests. This program calls the handler in process, so it runs offline.

## A complete program

```ts runnable
import { type AguiResumeEntry, aguiHandler } from '@lugos/ag-ui'
import { type ApprovalAnswer, defineAgent } from '@lugos/core'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

const bookings: string[] = []
const bookTable = defineTool({
  name: 'book_table',
  description: 'Book a table at the restaurant.',
  input: z.object({ people: z.number().int().positive(), time: z.string() }),
  effect: 'external',
  needsApproval: true, // the visitor confirms every booking
  execute: ({ people, time }) => {
    bookings.push(`${people} at ${time}`)
    return { booked: true }
  },
})

const agent = defineAgent({
  name: 'bookings',
  instructions: 'Book tables with book_table. Confirm the booking in one sentence.',
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'Let me book that for you.' },
      { type: 'tool-call', callId: 'call-1', name: 'book_table', input: '{"people":2,"time":"20:00"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 60, outputTokens: 20 } },
    ],
    [
      { type: 'text-delta', delta: 'Your table for two at 20:00 is booked.' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 110, outputTokens: 10 } },
    ],
  ]),
  tools: [bookTable],
  budget: { maxSteps: 4 },
})

const desk = createApprovals({ store: memoryApprovalStore(), clock: { now: () => Date.UTC(2026, 5, 1, 17) } })
// Stands in for your session check: the authenticated visitor, or undefined.
const visitorOf = (request: Request) => request.headers.get('x-demo-visitor') ?? undefined

// The answer a resume entry carries; anything else is refused.
const answerOf = (entry: AguiResumeEntry): ApprovalAnswer | undefined => {
  if (entry.status === 'cancelled') return { answer: 'denied', reason: 'cancelled' }
  const payload = entry.payload
  if (typeof payload !== 'object' || payload === null || !('answer' in payload)) return undefined
  return payload.answer === 'approved' ? { answer: 'approved' } : { answer: 'denied', reason: 'declined by the visitor' }
}

const handle = aguiHandler({
  agent,
  start: ({ request, body, resuming }) => {
    if (visitorOf(request) === undefined) return new Response(null, { status: 401 })
    if (resuming) return {}
    const last = body.messages.findLast((message) => message.role === 'user')
    return typeof last?.content === 'string' ? { input: last.content } : new Response('No question.', { status: 400 })
  },
  interrupts: async (events, { request }) => {
    const visitor = visitorOf(request) ?? ''
    const written = await desk.record(events, { assignees: [visitor], ttlMs: 15 * 60_000 })
    return Object.fromEntries(
      written.map(({ record }) => [record.requestId, { expiresAt: new Date(record.expiresAt).toISOString() }]),
    )
  },
  resume: async ({ request, body }) => {
    const visitor = visitorOf(request)
    if (visitor === undefined) return new Response(null, { status: 401 })
    let runId: string | undefined
    for (const entry of body.resume ?? []) {
      const record = await desk.get(entry.interruptId)
      const answer = answerOf(entry)
      // Only the visitor the request was assigned to may answer it.
      if (record === undefined || answer === undefined || !record.assignees.includes(visitor)) {
        return new Response(null, { status: 403 })
      }
      await desk.answer(entry.interruptId, { ...answer, actor: visitor })
      runId = record.runId
    }
    const ready = await desk.resumeOptions(runId ?? '', { agent: 'bookings' })
    if (!ready.ready) return new Response(null, { status: 409 })
    return { resume: ready.resume, approvals: ready.approvals, release: () => desk.release(runId ?? '', ready.version) }
  },
})

// What a browser does: post a RunAgentInput and read the Server-Sent Events.
const post = async (body: object) => {
  const response = await handle(
    new Request('http://localhost/agents/bookings/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'x-demo-visitor': 'v-17' },
      body: JSON.stringify({ threadId: 'thread-1', messages: [], tools: [], context: [], ...body }),
    }),
  )
  const text = await response.text()
  return text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame): { type: string; [key: string]: unknown } => JSON.parse(frame.slice('data: '.length)))
}

// The interrupt ids a client reads from RUN_FINISHED's interrupt outcome.
const interruptIdsOf = (event: { [key: string]: unknown } | undefined): string[] => {
  const outcome = event?.outcome
  if (typeof outcome !== 'object' || outcome === null || !('interrupts' in outcome)) return []
  const interrupts: unknown = outcome.interrupts
  return Array.isArray(interrupts)
    ? interrupts.flatMap((item: unknown) =>
        typeof item === 'object' && item !== null && 'id' in item && typeof item.id === 'string' ? [item.id] : [],
      )
    : []
}

// 1. The question: the run streams, then pauses on the booking.
const first = await post({ runId: 'run-1', messages: [{ id: 'm1', role: 'user', content: 'A table for two at 8 tonight.' }] })
console.log(first.map((event) => event.type).join(' '))
// RUN_STARTED STEP_STARTED TEXT_MESSAGE_START TEXT_MESSAGE_CONTENT TEXT_MESSAGE_END CUSTOM
// TOOL_CALL_START TOOL_CALL_ARGS TOOL_CALL_END STEP_FINISHED RUN_FINISHED
const interruptIds = interruptIdsOf(first.at(-1)) // RUN_FINISHED { outcome: { type: 'interrupt', interrupts: [ … ] } }
console.log(bookings.length) // 0: nothing is booked yet

// 2. The visitor confirms in the page: a new AG-UI run that resumes the same lugos run.
const second = await post({
  runId: 'run-2',
  resume: interruptIds.map((interruptId) => ({ interruptId, status: 'resolved', payload: { answer: 'approved' } })),
})
console.log(second.map((event) => event.type).join(' '))
// RUN_STARTED TOOL_CALL_RESULT STEP_STARTED TEXT_MESSAGE_START TEXT_MESSAGE_CONTENT TEXT_MESSAGE_END
// CUSTOM STEP_FINISHED RUN_FINISHED
console.log(second.at(-1)?.result) // 'Your table for two at 20:00 is booked.'
if (bookings.length !== 1 || bookings[0] !== '2 at 20:00') throw new Error('the table must be booked once')
```

## The steps

1. **The handler.** `aguiHandler({ agent, start, interrupts, resume })` returns `(request: Request) => Promise<Response>`. Mount it on a `POST` route of any Web-standard server; the [elysia guide](elysia.md) does it for Elysia apps. Here `post` calls it directly with a `Request`, as a server would.
2. **`start`.** It runs for every request and decides: a `Response`, such as 401 for a visitor without a session, is sent as is and nothing runs; otherwise it returns the run's `input`, and optionally its `context`, a per-run `model` and a `conversationId`. The input becomes a user message, never system content. The body's `messages`, `tools`, `context` and `state` never reach the model on their own: only what `start` returns does.
3. **The stream.** Once the run starts, the response is `200` with `content-type: text/event-stream`, one event per `data:` frame. Text deltas become `TEXT_MESSAGE_*` events, tool calls `TOOL_CALL_*`, each model call's usage a `CUSTOM` `lugos.usage` event, and the run's end `RUN_FINISHED` or `RUN_ERROR`. The AG-UI `runId` is the client's; the lugos run id travels in `metadata.lugos.runId`.
4. **The interrupt.** The booking needs approval, so the run ends `interrupted`. Before `RUN_FINISHED` is written, the handler calls `interrupts`, which records each request on the desk, assigned to the visitor, with an expiry; `RUN_FINISHED` then carries an **interrupt outcome** listing one interrupt per request, whose `id` is the request id, with its `reason`, `message`, `toolCallId` and `expiresAt`. The run's serialized state is never sent to the client.
5. **The resume.** The page answers with a new AG-UI run whose body holds `resume` entries: an `interruptId` with status `resolved` and a payload, or `cancelled`. The `resume` hook checks the visitor, writes each answer on the desk, and returns the claimed state with its approvals. The handler runs the **same** lugos run from that state: the approved tool call runs, and the stream starts with its `TOOL_CALL_RESULT`.
6. **Detached resumes.** A resumed run is detached from the client: it runs to its end even if the visitor closes the page, because an approved `external` tool must not be left half done. A new run, by contrast, stops when the client disconnects.

### Give a claim back

`resumeOptions` claims the stored run, so that two resumes never run it twice. When a resume cannot run, the claim must be given back, or the run stays claimed and every later resume gets 409: return a `release` function from your `resume` hook, as the program above does with `desk.release(runId, version)`. The handler calls it in two cases only. Before the run starts, when `agent.run` throws on the resume. After the run starts, once, after its last event, when no work of the resume can have happened: the run ended with `RUN_ERROR` right after it started (only usage between them, as when an audit sink refuses the resume or a first save fails), and the resume is durable (`durable` given) or approves no tool call. A non-durable resume that approved a tool call keeps its claim even then: the tool may have run before the error, and running it again could repeat its effect. Release such a claim yourself, once you have checked that the tool did not run.

```ts runnable
import { aguiHandler } from '@lugos/ag-ui'
import { defineAgent, type Tool } from '@lugos/core'
import { auditedAgent } from '@lugos/governance'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'

const clock = { now: () => Date.now() }
let booked = 0
const bookTable: Tool = {
  name: 'book_table',
  description: 'Book a table.',
  inputSchema: { type: 'object' },
  effect: 'external',
  needsApproval: true,
  execute: () => {
    booked += 1
    return { booked: true }
  },
}
const asksToBook = [
  { type: 'tool-call' as const, callId: 'call-1', name: 'book_table', input: '{}' },
  { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const } },
]
// An audit sink that is down while `auditDown` is true: the audited agent refuses to resume.
let auditDown = false
const agent = auditedAgent(
  defineAgent({ name: 'bookings', model: fakeModel([asksToBook, asksToBook]), tools: [bookTable], budget: { maxSteps: 2 } }),
  {
    sink: () => {
      if (auditDown) throw new Error('the audit store is unreachable')
    },
    clock,
    actor: 'v-17',
  },
)
const desk = createApprovals({ store: memoryApprovalStore(), clock })
const versions = new Map<string, number>() // the claim each resume took, by run id
const released: string[] = []

const handle = aguiHandler({
  agent,
  start: ({ resuming }) => (resuming ? {} : { input: 'A table for two at 8 tonight.' }),
  interrupts: async (events) => {
    await desk.record(events, { assignees: ['v-17'], ttlMs: 15 * 60_000 })
    return {}
  },
  resume: async ({ body }) => {
    let runId = ''
    for (const entry of body.resume ?? []) {
      const record = await desk.get(entry.interruptId)
      if (record === undefined) return new Response(null, { status: 404 })
      const approved = typeof entry.payload === 'object' && entry.payload !== null && 'answer' in entry.payload && entry.payload.answer === 'approved'
      await desk.answer(entry.interruptId, approved ? { actor: 'v-17', answer: 'approved' } : { actor: 'v-17', answer: 'denied' })
      runId = record.runId
    }
    const ready = await desk.resumeOptions(runId)
    if (!ready.ready) return new Response(null, { status: 409 })
    versions.set(runId, ready.version)
    return {
      resume: ready.resume,
      approvals: ready.approvals,
      release: async () => {
        released.push(runId)
        await desk.release(runId, ready.version)
      },
    }
  },
})
const post = async (body: object) => {
  const response = await handle(
    new Request('http://localhost/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ threadId: 't', messages: [], tools: [], context: [], ...body }),
    }),
  )
  return (await response.text()).split('\n\n').filter((frame) => frame.startsWith('data: ')).map((frame) => JSON.parse(frame.slice(6)).type)
}
// Each new run asks to book; the visitor answers the request the desk recorded for it.
const ask = async (runId: string) => {
  await post({ runId })
  const [request] = await desk.queue({ assignee: 'v-17' })
  if (request === undefined) throw new Error('no pending request')
  return request
}
const answer = (requestId: string, answer: 'approved' | 'denied') =>
  post({ runId: 'resume', resume: [{ interruptId: requestId, status: 'resolved', payload: { answer } }] })

// 1. A declined booking whose resume the audit refuses: nothing can have run, so the handler releases.
const declined = await ask('run-1')
auditDown = true
console.log((await answer(declined.requestId, 'denied')).join(' ')) // RUN_STARTED RUN_ERROR
console.log(released) // [ '…' ]: the claim is back, and the same answers can be sent again

// 2. An approved booking whose resume the audit refuses: the claim is kept.
auditDown = false
const approved = await ask('run-2')
auditDown = true
console.log((await answer(approved.requestId, 'approved')).join(' ')) // RUN_STARTED RUN_ERROR
console.log(released.length, await desk.resumeOptions(approved.runId)) // 1 { ready: false, reason: 'claimed' }

// You check that the booking was not made, then give the claim back yourself.
if (booked !== 0) throw new Error('the table was booked: do not resume again')
await desk.release(approved.runId, versions.get(approved.runId) ?? 0)
auditDown = false
const again = await desk.resumeOptions(approved.runId)
console.log(again.ready) // true: the run can be resumed again
if (released.length !== 1 || !again.ready) throw new Error('unexpected claims')
```

### In Python

[`lugos-ag-ui`](../../python/ag-ui/README.md) (`lugos.ag_ui`, wave 4) holds the same mapping and handler, with the same frames byte for byte as canonical JSON: `agui_events(events=..., thread_id=..., run_id=...)`, `agui_event_to_json(event)`, and `agui_handler(agent=..., start=..., resume=..., interrupts=..., activities=..., conversations=...)`, whose hooks may be synchronous or asynchronous and take and return the dataclasses `AguiStartContext`, `AguiStart`, `AguiResume`, `AguiPending` and `AguiUnrecorded`. The handler is a `Serve`, a function from an `HttpRequest` and an `AbortSignal` to an `HttpResponse` whose body is the event stream; `asgi_app(serve)` turns it into an ASGI 3 application for any ASGI server, with no web framework dependency. A new run stops when its client leaves; a resumed run is detached and runs to its end, as here. The router of the [elysia guide](elysia.md) is in the same package, and `lugos-fastapi` adds its routes to a FastAPI application.

### In Rust

[`lugos-ag-ui`](../../rust/ag-ui/README.md) holds the same mapping and handler: `agui_events(events, thread_id, run_id, interrupts)`, whose events serde writes in the protocol's JSON form, and `agui_handler(AguiHandlerOptions::new(agent, start, spawn))`, a function from an `HttpRequest` and an `AbortSignal` to an `HttpResponse` whose body is the event stream. It names no async runtime: `spawn` is yours, `tokio::spawn` in most applications, and runs each request's work to its end. A new run is aborted when its client leaves (its response is dropped, or the signal fires); a resumed run goes on, as here. The router is in the same crate, and `lugos-axum` adds its routes to an axum application. It is not on crates.io yet.

## Failure cases

```ts runnable
import { aguiHandler } from '@lugos/ag-ui'
import { defineAgent, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const bookTable: Tool = {
  name: 'book_table',
  description: 'Book a table.',
  inputSchema: { type: 'object' },
  effect: 'external',
  needsApproval: true,
  execute: () => ({ booked: true }),
}
const agent = defineAgent({
  name: 'bookings',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'book_table', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
  ]),
  tools: [bookTable],
  budget: { maxSteps: 2 },
})
// No `interrupts` hook and no `resume` hook: nothing can record or resume an approval.
const handle = aguiHandler({
  agent,
  start: ({ request }) =>
    request.headers.get('x-demo-visitor') === null ? new Response(null, { status: 401 }) : { input: 'Book a table.' },
})
const post = (body: string, visitor?: string) =>
  handle(
    new Request('http://localhost/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(visitor === undefined ? {} : { 'x-demo-visitor': visitor }) },
      body,
    }),
  )
const input = JSON.stringify({ threadId: 't', runId: 'r1', messages: [], tools: [], context: [] })

console.log((await post('not json', 'v-17')).status) // 400: not a RunAgentInput
console.log((await post(input)).status) // 401: the start hook refused it
const resumeBody = JSON.stringify({
  threadId: 't',
  runId: 'r2',
  messages: [],
  resume: [{ interruptId: 'x', status: 'resolved', payload: { answer: 'approved' } }],
})
console.log((await post(resumeBody, 'v-17')).status) // 400: no resume hook

// An interrupt that nobody records must not look resumable: the stream ends with RUN_ERROR.
const stream = await (await post(input, 'v-17')).text()
console.log(stream.includes('"code":"interrupt_not_recorded"')) // true
```

- **415**: a `content-type` other than `application/json`; nothing is read and no hook runs.
- **400**: a body that is not JSON or not a `RunAgentInput` (empty `threadId` or `runId`, `messages` not an array, malformed `resume` entries), a new run for which `start` gives no `input`, or `resume` entries without a `resume` hook.
- **Your own statuses**: any `Response` a hook returns is sent as is: 401 without a session, 403 for an answer from someone who was not asked, 409 when `resumeOptions` reports the run `claimed` (a double click) or still pending.
- **500**: a hook that throws, or an `agent.run` that refuses its options; the body is generic. When `agent.run` throws on a resume, the handler first calls your `release`, so the same answers can be sent again. It also calls `release` after a resume's `RUN_ERROR` when no work can have happened: the run failed right after it started (an audit sink that refused it, a save that failed), and the resume is durable or approves no tool call. A non-durable resume that approved a tool call keeps its claim, since the tool may have run: release it yourself after checking.
- **`RUN_ERROR`**: once streaming has begun, every failure is an event: `interrupt_not_recorded` when the `interrupts` hook is missing or fails, the run's `run.error` code otherwise (for example `model_incomplete` or `tool_call_missing`). Its message is generic; the full error stays in the server's `RunResult`.
- **Cancelled entries** answer denied with the reason `cancelled`; an expired request resumes as denied with the reason `expired`. The model then receives a denied tool result and says so.
- **What reaches the browser**: tool results, as the model sees them, error messages included. Keep secrets out of tool results, and render `RUN_FINISHED.result` as the answer, never the tool-call arguments, which stream before they are validated.

## Next guide

Text is not the only thing a run can show. The [a2ui guide](a2ui.md) renders rich, validated interfaces, such as a booking card or an approval form, from a closed catalogue of components.
