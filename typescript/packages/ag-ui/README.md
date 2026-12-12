# @lugos/ag-ui

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M5: the mapping, the SSE framing and the handler, with resumes, interrupt recording, activities, conversations, elicitation interrupts and durable runs.

**Guide:** [Streaming a run to a user interface](https://github.com/belenos-org/lugos/blob/main/docs/guides/ag-ui.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/ag-ui/test/usage) holds one complete, offline program per task (serve an agent, resume a run, record approvals, keep a conversation, serve a durable run, and more), each checked in CI.

## Purpose

Streams a lugos run to any AG-UI 1.0 client:

- **`aguiEvents`**, a pure mapping of a run's `AgentEvent`s to AG-UI events: the same events always give the same AG-UI events, with no clock, no ids and no I/O;
- **Server-Sent Events framing**, one event per frame: `data: ` + the event's JSON text + a blank line;
- **`aguiHandler`**, a request handler for any Web-standard server: it takes a `Request` whose body is a `RunAgentInput` and returns a `Response`.

The only runtime dependencies are `@lugos/core` and `@ag-ui/core`, which brings the event types and no dependency of its own.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/ag-ui
```

## Minimal example

A scripted run served to an in-process request, offline:

```ts runnable
import { aguiHandler } from '@lugos/ag-ui'
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const agent = defineAgent({
  name: 'assistant',
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'Hello, reader.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  budget: { maxSteps: 2 },
})

// One AG-UI run is one lugos run: `start` chooses its input, here the last user message.
const handle = aguiHandler({
  agent,
  start: ({ body }) => {
    const last = body.messages.findLast((message) => message.role === 'user')
    return typeof last?.content === 'string'
      ? { input: last.content }
      : new Response('No question.', { status: 400 })
  },
})

const response = await handle(
  new Request('http://localhost/agents/assistant/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({
      threadId: 'thread-1',
      runId: 'run-1',
      messages: [{ id: 'm1', role: 'user', content: 'Hi' }],
      tools: [],
      context: [],
    }),
  }),
)
console.log(response.headers.get('content-type')) // text/event-stream
console.log(await response.text()) // data: {"type":"RUN_STARTED",…} … data: {"type":"RUN_FINISHED",…}
```

Mount `handle` on any server that passes a `Request` and sends back the `Response`, for example a `POST` route; `@lugos/elysia` does it for Elysia apps.

## API surface

| Export | What it does |
|---|---|
| `aguiEvents(events, { threadId, runId, interrupts? })` | Maps a run's events to AG-UI events with the client's `threadId` and `runId`. `interrupts` gives the recorded `expiresAt` of each request, by `requestId` |
| `aguiHandler(options)` | Returns `(request: Request) => Promise<Response>`, which checks the body, asks `start`, runs the agent and streams its AG-UI events |
| `AguiHandlerOptions`, `AguiStart`, `AguiStartContext`, `AguiRequestContext`, `AguiResume`, `AguiPending`, `AguiUnrecorded`, `AguiPendingRequest`, `AguiActivity`, `InterruptEvent`, `RecordedInterrupts`, `Awaitable` | The handler's options and the values its hooks take and return |
| `AguiRunInput`, `AguiMessage`, `AguiResumeEntry` | A `RunAgentInput` body after lugos's structural check |
| `AguiEventsOptions` | The options of `aguiEvents` |

### The handler's options

```ts
import type {
  AguiActivity,
  AguiPending,
  AguiRequestContext,
  AguiResume,
  AguiStart,
  AguiStartContext,
  AguiUnrecorded,
  Awaitable,
  InterruptEvent,
  RecordedInterrupts,
} from '@lugos/ag-ui'
import type { Agent, AgentEvent, ConversationStore } from '@lugos/core'

export type AguiHandlerOptions<Context = unknown> = {
  readonly agent: Agent<Context>
  readonly start: (ctx: AguiStartContext) => Awaitable<Response | AguiStart<Context>>
  readonly resume?: (
    ctx: AguiRequestContext,
  ) => Awaitable<Response | AguiResume<Context> | AguiPending | AguiUnrecorded>
  readonly interrupts?: (
    events: readonly InterruptEvent[],
    ctx: AguiRequestContext,
  ) => Awaitable<RecordedInterrupts>
  readonly activities?: (event: AgentEvent) => AguiActivity | undefined
  readonly conversations?: ConversationStore
}
```

- **`start({ request, body, resuming })`** returns `{ input, context?, model?, conversationId?, durable? }` to run, or a `Response` (for example 401 or 429) that is sent as is; nothing runs then. `context` reaches the agent's tools and hooks; `model` replaces the agent's model for this run only; `conversationId` names the run's conversation (see below); `durable` makes a new run durable (see below).
- **`resume({ request, body })`** handles a body with `resume` entries: it returns the stored run with an answer for each request (`{ resume, approvals, context?, model?, release?, durable? }`), the requests still pending (`{ pending: [{ request, expiresAt? }], runId? }`), the interrupt events of a durable run whose requests were never recorded (`{ unrecorded: events, runId }`), or a `Response`. It calls `start` itself, with `resuming: true`; the resumed run uses the `context` and `model` it returns and never inherits them. A `pending` result streams `RUN_STARTED` (with `runId` as `metadata.lugos.runId` when given), then `RUN_FINISHED` with an interrupt outcome listing those requests; nothing runs. Without `resume`, a body with `resume` entries gets 400.
- **`release()`**, when the `resume` hook gives it, gives up the claim on the stored run. The handler calls it only when `agent.run` throws on that resume (for example, a per-run model with another id), and awaits it before answering 500; the answers stay recorded, so the same resume can be sent again. A `release` that fails still gets 500. Once the run has started, it is called once, after the run's last event, only when no work can have happened: the run ended with `run.error` right after `run.started` (only `usage` events between them, such as an audit sink that refused the resume, or a save that failed), and the resume is durable or approves no tool call. A non-durable resume that approved a tool call keeps its claim even then, since the tool may have run before the first event: release it yourself after checking. A `release` that fails there changes nothing the client sees.
- **`interrupts(events, { request, body })`** records the requests of an interrupted run and returns each one's `expiresAt`, by `requestId`. It receives the request context of the AG-UI run whose execution raised the interrupts: the new run, or the resume that interrupted again; an application binds an elicitation to the user of that request (ADR 0007). Nothing that depends on the interrupts is written before it resolves: the interrupt activities, then `RUN_FINISHED`. A client abort never cancels it. Without the hook, or when it fails, the run ends with `RUN_ERROR` code `interrupt_not_recorded` and no interrupt activity: an interrupt nobody can resume must not look resumable.
- **`activities(event)`** turns an event into an `ACTIVITY_SNAPSHOT` (`{ messageId, activityType, content, replace? }`), emitted right after that event's own AG-UI events, before a terminal one. It is structural, so any package can supply it.

### Conversations

- **`conversations`** is a `ConversationStore` (for example `memoryConversationStore()` from `@lugos/testing`, or the application's durable adapter). A new run whose `start` returns a `conversationId` runs with `conversation: { store, id }`: it loads the conversation's last 10 exchanges before its first step and appends its own when it ends with `end`. Without a `conversationId`, or without `conversations`, the store is never called.
- **The conversation id is the application's.** The handler never derives it from the client's `threadId`, which the client chooses: derive it from the authenticated user and the thread, with an unambiguous encoding such as `JSON.stringify([user, threadId])`.
- **A resume never gets an id**: it runs with `conversation: { store }` and appends to the conversation of the run it resumes, which its stored state carries. `AguiResume` has no `conversationId`, so an id that `start` returns when `resuming` reaches nothing.
- Client `messages` are not history: the only assistant messages a model receives come from the run itself and from the store.

### Durable runs

- **`durable`** is a `SavePort` (ADR 0008), such as the one `desk.durableRun()` or `resumeOptions` of `@lugos/hitl` gives. A new run whose `start` returns one runs with `durable`: its record is created before `RUN_STARTED` is written. A resume runs with the `durable` its `resume` hook returns, the save port over the claimed run, which a checkpoint needs to resume; a `durable` that `start` returns when `resuming` is never used, so a hook that passes on `start`'s answer sets its own `durable` after it.
- **Aborting a durable run ends it for good**, and a client disconnect aborts a new run: a graceful shutdown must not abort its requests. A resumed run is detached, as always.
- **`{ unrecorded: events, runId }`** answers a resume of a durable run that interrupted but whose requests were never recorded (the process died in between): the handler runs `interrupts` on those events with this request's context, exactly as after a run that interrupts, then streams `RUN_STARTED` (with `runId` as `metadata.lugos.runId`) and `RUN_FINISHED` with the interrupt outcome listing them; nothing runs and no model call is made. When `interrupts` is missing or fails, the stream ends with `RUN_ERROR` `interrupt_not_recorded`, as for a run.
- **An unknown outcome** (a `write` or `external` tool that may have run before a process died, and that is not `idempotent`) is an interrupt with `reason: 'outcome_unknown'`, `message` = the request's reason, `toolCallId`, `metadata.lugos.effect` and `metadata.lugos.idempotencyKey`, the key the tool received: approved, the tool runs again with that key; denied, the model receives the tool error `tool_outcome_unknown`.

### Requests and responses

- A `content-type` other than `application/json`, with or without parameters, gets 415 before the body is read or a hook runs.
- A body that is not JSON or not a `RunAgentInput` gets 400: `threadId` and `runId` must be non-empty strings, `messages` an array of objects with a string `role`, and `resume` entries need a string `interruptId` and a `status` of `resolved` or `cancelled`. Other keys are kept for `start` and never reach the model.
- A new run whose `start` gives no `input` gets 400. A hook that throws, or an `agent.run` that refuses its options (an empty `conversationId`, a resume without `conversations` of a run that has a conversation), gets 500 with a generic body.
- Once the run starts, everything is an event: the response is `200` with `content-type: text/event-stream` and `cache-control: no-cache`, and a failure ends the stream with `RUN_ERROR`.
- A new run stops when the request's signal aborts or when the reader cancels the response body.
- **A resumed run is detached from the client**: neither signal stops it, because an approved `write` tool must not be left half done once its run was claimed. The handler reads the run to its end and drops the frames nobody reads; a tool that needs cancellation handles its own `AbortSignal`. Its budget still applies.

### The mapping

| lugos event | AG-UI events |
|---|---|
| `run.started` | `RUN_STARTED` with the client's `threadId` and `runId`; the lugos run id is in `metadata.lugos.runId` |
| `step.started` | `STEP_FINISHED` for the open step, then `STEP_STARTED { stepName: 'step-<n>' }` |
| `text.delta` | `TEXT_MESSAGE_START` (role `assistant`) for a new message, then `TEXT_MESSAGE_CONTENT`; any other event ends the open message first |
| `usage` | `CUSTOM { name: 'lugos.usage', value: { usage } }`, with the model call's usage, `estimated` included |
| `decision` of `afterModel` that guides or denies a reply that streamed text | `CUSTOM { name: 'lugos.discarded', value: { messageId } }`; other decisions map to nothing |
| `tool.call` | `TOOL_CALL_START`, `TOOL_CALL_ARGS` with the whole input JSON text, `TOOL_CALL_END` |
| `tool.result` | `TOOL_CALL_RESULT { messageId: '<callId>-result', content: <JSON text of the output> }`; for tool content, its `output` only: AG-UI's result content is a string, so images and PDFs do not reach the client |
| `run.finished` | `RUN_FINISHED` with outcome `success` (and the output as `result`, left out when it is `null`, which AG-UI's schema forbids there) for `end`, `interrupt` for `interrupted`, `cancelled` otherwise, and `metadata.lugos.stopReason` |
| `run.error` | `RUN_ERROR { message: 'The run failed (<code>).', code }`, and nothing after it |

`RUN_FINISHED` and `RUN_ERROR` carry `usage: [{ inputTokens, outputTokens }]`, the run's total, only when no count was estimated; an estimated usage travels only in `lugos.usage`. lugos computes no money, so no event carries a cost. Each interrupt has `id` = the request's `requestId`, `reason` `tool_approval` (with `toolCallId`), `outcome_unknown` (see *Durable runs*) or `approval`, `message` = the request's reason, the recorded `expiresAt` and `metadata.lugos.effect` when the request has one. `metadata.lugos.held` marks a request that is already answered and whose call was held, because the agent's `authorize` gave no decision or because the authorization lapsed just before the start: ask nobody, and send the same answer again later. After a lapse, that resume ends with a new interrupt to ask about.

An elicitation request (a tool with `elicitation`, such as `askTool` in `@lugos/hitl`) maps to `reason: 'elicitation'`, with `message` = the elicitation's message, `toolCallId`, the recorded `expiresAt`, `metadata.lugos.effect`, the bare form in `metadata.lugos.requestedSchema`, and a `responseSchema` that describes the whole resume payload, MCP's `ElicitResult`:

```json
{ "oneOf": [
  { "type": "object", "properties": { "action": { "const": "accept" }, "content": <requestedSchema> },
    "required": ["action", "content"], "additionalProperties": false },
  { "type": "object", "properties": { "action": { "enum": ["decline", "cancel"] } },
    "required": ["action"], "additionalProperties": false } ] }
```

A generic client that builds its payload from `responseSchema` therefore sends what lugos accepts.

An ask that a tool returns from `execute` with `toolElicitation(elicitation, carry)` maps to the same interrupt. Its `carry` is server state and reaches no frame; it is stored in the serialized run state, so stores of run state are sensitive, and a raw `AgentEvent` stream, whose `interrupt` events hold that whole state, must never be sent to a client.

## What reaches the browser

- **Tool results reach the client exactly as they reach the model**, including error messages, a `beforeTool` deny's reason and a `beforeTool` guide's feedback. An application that must keep such text from the browser writes its tools and reasons accordingly.
- **An elicitation's `message` and `requestedSchema` reach the client as the elicitation tool returned them**, usually from the model's input: the user reviews the form before answering, and a form must never ask for passwords, keys, tokens or payment credentials.
- **Tool-only answer mode and held text keep reply text from the client.** With `endOn`, no reply text is sent: no `TEXT_MESSAGE_*` event, the end tool's value is `RUN_FINISHED`'s `result`, and a reply with text only ends the stream with `RUN_ERROR` code `tool_call_missing`. With `streamText: 'held'`, a reply's text is sent only once `afterModel` lets it through, as one `TEXT_MESSAGE_START`, one `TEXT_MESSAGE_CONTENT` and one `TEXT_MESSAGE_END` before its tool calls; a guided or denied reply sends nothing, not even `lugos.discarded`.
- **Render `RUN_FINISHED.result`, never `TOOL_CALL_ARGS`, as the answer.** The end tool's input, like any tool call's, streams as `TOOL_CALL_ARGS` before it is validated and before `afterTool` decides, so those arguments may be invalid or denied: a client renders `RUN_FINISHED`'s `result` or an activity, never the end tool's arguments.
- **Never sent:** the run state of an interrupt (it holds the whole transcript and the agent's instructions), a returned ask's `carry`, decision reasons and `afterModel` feedback, the agent's instructions, and `run.error` messages, which may carry an adapter's internals. The full error stays in the server's `RunResult`.
- **Client input is untrusted:** the body's `tools`, `context`, `state` and `forwardedProps` never reach the model; only `start` sees them. The input `start` returns becomes a user message, never system content.

## Deployment notes

- **A proxy must not buffer the response**: configure it to pass `text/event-stream` through as it arrives. The handler sends no keep-alive comments.
- **The server's idle timeout cuts a silent stream, and the cut aborts the run.** The handler sends no keep-alive comment and ties the run to `request.signal`, so when a stream stays silent longer than the server's idle timeout (a slow model call or tool call), the server closes the connection and the run stops as aborted. `Bun.serve` closes an idle connection after 10 s by default, and Elysia's `listen` after 30 s (its Bun adapter passes `idleTimeout: 30`). Set `idleTimeout` above the longest silent gap of a run, in seconds: `Bun.serve({ fetch: handle, idleTimeout: 255 })`, or `app.listen({ port: 3000, idleTimeout: 255 })` with Elysia; 255 is Bun's maximum and 0 turns the timeout off. Other servers have a setting of their own.
- **The request body size limit is the server's configuration**: the handler reads whatever body the server hands it.
- **Cross-site requests.** A run or a resume whose `content-type` is not `application/json` gets 415 before its body is read or a hook runs, so a page on another site cannot make a browser post one, with the cookies it holds for your site, unless a CORS preflight allows that site. The handler reads no `Origin` header and sets no CORS header: do not let your CORS policy accept any origin with credentials. As a second barrier, when `start` or `resume` identify the caller from a cookie, or from other credentials the browser attaches on its own, check the `Origin` header against your own origins in that hook and answer any other, or none, with a 403 `Response`.

## Non-goals

- No server and no framework binding: the handler takes a `Request` and returns a `Response`.
- No keep-alive timer and no protocol-buffer encoding.
- No business policy: who may start or resume a run is decided by the caller's hooks.
- No frontend tools, shared state or message snapshots; one AG-UI run is one lugos run with one input.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
