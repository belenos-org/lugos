# @lugos/elysia

> **Status: pre-alpha, not published.** Milestone M3: the plugin, its two routes and approvals answered through an AG-UI resume.

## Purpose

Mounts lugos agents in an Elysia application:

- **an AG-UI run route per agent**, served by `aguiHandler` from `@lugos/ag-ui`: a new run, or the resume of an interrupted one when the body carries `resume` entries;
- **an approval queue**, the pending requests assigned to the caller.

Answers are written only by a resume, after every check passed; there is no separate answer route. The plugin keeps no thread, session or run registry: the approval store, the caller's adapter, is the only persistence. It makes no network call of its own.

## Install

Not published yet. Once it is published, install it with its peer, Elysia 1.4 (`>=1.4.32 <2`):

```sh
bun add @lugos/elysia elysia
```

## Minimal example

A scripted agent mounted under `/ai`, with approvals, served to in-process requests, offline:

```ts runnable
import { type Clock, defineAgent } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'

const reader = defineAgent({
  name: 'reader',
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'Hello, reader.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  budget: { maxSteps: 2 },
})

// The application's clock and session lookup; a header stands in for the session here.
const clock: Clock = { now: () => Date.now() }
const sessionUser = (request: Request) => request.headers.get('x-demo-user')

const app = new Elysia().use(
  lugos({
    agents: { reader },
    // One AG-UI run is one lugos run: `start` picks its input, here the last user message.
    start: ({ body }) => {
      const last = body.messages.findLast((message) => message.role === 'user')
      return typeof last?.content === 'string'
        ? { input: last.content }
        : new Response('No question.', { status: 400 })
    },
    approvals: {
      desk: createApprovals({ store: memoryApprovalStore(), clock }),
      actor: (request) => sessionUser(request) ?? new Response(null, { status: 401 }),
      canAnswer: (actor) => actor === 'editor',
      assign: () => ({ assignees: ['editor'], ttlMs: 7 * 86_400_000 }),
    },
    prefix: '/ai',
  }),
)

const response = await app.handle(
  new Request('http://localhost/ai/agents/reader/runs', {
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

const queue = await app.handle(
  new Request('http://localhost/ai/approvals', { headers: { 'x-demo-user': 'editor' } }),
)
console.log(queue.status, await queue.json()) // 200 []
```

In a real application, `app.listen(3000)` serves the same routes, and a front end runs them with the official AG-UI client (`HttpAgent`).

## Routes and status codes

| Route | Does |
|---|---|
| `POST <prefix>/agents/:name/runs` | The AG-UI endpoint of the agent `name`: a new run, or a resume when the body has `resume` entries |
| `GET <prefix>/approvals` | The actor's queue: the requests assigned to them, pending and not expired, by creation time. Mounted only with `approvals` |

Before a run starts, a refusal is an HTTP status with no event stream; once it starts, a failure is a `RUN_ERROR` event.

| Status | When |
|---|---|
| 200 | An event stream, or the queue as a JSON array of approval records |
| 400 | The body is not a `RunAgentInput`; a new run's `start` gives no input; resume entries without `approvals`, naming requests of two runs or one request twice, or with an invalid `resolved` payload |
| 401 (or any `Response`) | The `actor` hook's `Response`, sent as is, before any lookup |
| 403 | `canAnswer` did not return `true` for every entry and its answer |
| 404 | An unknown agent; a resume naming an unknown request, a run whose state the store does not hold, or a run of another agent; `GET /approvals` without `approvals` |
| 409 | An answer that differs from the one recorded, or a run that another resume already claimed |
| 429 (or any `Response`) | A `start` hook's `Response`, sent as is, for a new run or a resume |
| 500 | A hook or the approval desk threw, on either route; the body is generic |

**Resume entries.** Each entry names a stored request by `interruptId`. `status: 'resolved'` carries the payload `{ answer: 'approved', input? }`, where `input` replaces the tool call's input, or `{ answer: 'denied', reason? }`, where `reason` goes back to the model. `status: 'cancelled'` answers denied with the reason `cancelled`. A request past its time to live resumes as denied with the reason `expired`. When some requests of the run are still pending, the stream lists them in an `interrupt` outcome and nothing runs. An editor answering days later sends a raw `RunAgentInput` (any `threadId`, a new `runId`, `messages: []`, `resume`) or uses a client restored with the pending interrupts of the queue.

**The resume order.** 1) the body check; 2) the actor, before any lookup; 3) the lookups of the named requests and of the agent that recorded their run; 4) `canAnswer` for every entry; 5) `start` with `resuming: true`; 6) the answers are written; 7) the run is claimed and resumed. Steps 1 to 5 write nothing, so a refusal at any of them leaves the store unchanged. A resumed run is detached from the client: a disconnect never aborts it, so an approved tool is never left half done.

## Options

`lugos(options)` returns an Elysia plugin, for `app.use(...)`.

| Option | Required | What it is |
|---|---|---|
| `agents` | yes | The agents, by the name used in the route. Their `defineAgent` names must be distinct: two agents with the same name throw `LugosConfigError` naming it |
| `start(ctx)` | yes | `aguiHandler`'s `start` hook: returns `{ input?, context?, model? }` or a `Response`. It sees `{ request, body, resuming }`; on a resume it gives the run's `context` and `model`, since a resumed run inherits neither |
| `approvals.desk` | with `approvals` | An `ApprovalDesk` from `createApprovals({ store, clock })` in `@lugos/hitl` |
| `approvals.actor(request)` | with `approvals` | The caller, as a string, or a `Response` sent as is (for example 401) |
| `approvals.canAnswer(actor, record, answer)` | with `approvals` | Consent to give `answer` to one request: only `true`, awaited, consents. `answer` is `{ answer: 'approved', input? }`, where `input` edits the tool call, or `{ answer: 'denied', reason? }` |
| `approvals.assign(interrupts)` | with `approvals` | `{ assignees, ttlMs }` for the requests of an interrupted run |
| `activities(event)` | no | `aguiHandler`'s `activities`, for example `a2uiActivity(catalog)` from `@lugos/a2ui` |
| `prefix` | no | A path prefix for both routes, such as `/ai` |

Without `approvals`, the queue route is not mounted, resume requests get 400, and a run that interrupts ends with `RUN_ERROR` `interrupt_not_recorded`: an interrupt nobody can answer never looks resumable.

## Security notes

- **Approvals fail closed.** `actor`, `canAnswer` and `assign` are required: building the plugin without one throws `LugosConfigError` naming it. `canAnswer` consents only by returning exactly `true`; any other value, such as `'yes'` or `1`, refuses with 403, and a throw gives 500 with nothing written.
- **The application decides who may edit.** `canAnswer` receives the answer each entry gives, so a policy can let an actor approve but not edit the tool input (`answer.answer === 'approved' && answer.input === undefined`), or not deny. A policy that ignores `answer` lets anyone it allows approve, edit the input freely, or deny.
- **The client's ids are never trusted.** The AG-UI `runId` is chosen by the client and is never used to look anything up. A resume reaches a stored run only through the request ids it names, checked as above; a new-run body that repeats an earlier run id starts a new lugos run.
- **A run resumes only on its own agent's route.** A resume posted to another agent's route gets 404, as an unknown run would, and the run stays resumable on its own route; it never runs with the other agent's tools. This check comes with the lookups at step 3, so nothing is written: the requests stay pending until a resume on the run's own route answers them. The stored state records the agent's `defineAgent` name, so two agents sharing one would accept each other's resumes: building the plugin with two agents of the same name throws `LugosConfigError` naming it.
- **What reaches the browser.** Tool results reach the client as they reach the model, including error messages, deny reasons and guide feedback: write tools and policies with that in mind. Run state, instructions, decision reasons and `run.error` messages never leave the server.
- **Proxies and heartbeats.** A proxy in front of the app must not buffer `text/event-stream` responses. The plugin sends no keep-alive comment; configure idle timeouts accordingly.
- **Body size.** The request body size limit is the server's configuration (for example Elysia's or the reverse proxy's), not the plugin's.

## API surface

| Export | What it does |
|---|---|
| `lugos(options)` | Returns the Elysia plugin with the routes above |
| `LugosOptions<Context>` | Its options |
| `LugosApprovals` | The `approvals` option: `desk`, `actor`, `canAnswer`, `assign` |

## Non-goals

- No authentication or authorization policy: the caller's hooks decide who acts and who may answer.
- No storage engine: approvals go through the caller's `ApprovalStore`.
- No server of its own: the application owns the Elysia instance.
- No keep-alive comments, rate limiting, quotas, sessions or body size limits.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
