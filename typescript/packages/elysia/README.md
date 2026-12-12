# @lugos/elysia

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M4: the plugin, its two routes, approvals and elicitations answered through an AG-UI resume, and server-side conversations.

**Guide:** [Serving an agent over HTTP](https://github.com/belenos-org/lugos/blob/main/docs/guides/elysia.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/elysia/test/usage), one complete program per task (serving agents, approving, editing or denying a tool call, deciding who may answer, asking through a form, the queue, conversations, durable runs, wrapping the approval desk), run offline in CI.

## Purpose

Mounts lugos agents in an Elysia application:

- **an AG-UI run route per agent**, served by `aguiHandler` from `@lugos/ag-ui`: a new run, or the resume of an interrupted one when the body carries `resume` entries;
- **an approval queue**, the pending requests assigned to the caller.

Answers are written only by a resume, after every check passed; there is no separate answer route. The plugin keeps no thread, session or run registry: the approval store and the conversation store, the caller's adapters, are the only persistence. It makes no network call of its own.

## Install

Version 0.9.0 is on npm; install it with its peer, Elysia 1.4 (`>=1.4.32 <2`):

```sh
bun add @lugos/elysia elysia
```

The peer is optional from the next version: [`@lugos/elysia/router`](#without-elysia) works without it.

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
    // A resume needs no input: the stored run continues (this agent has no context or model).
    start: ({ body, resuming }) => {
      if (resuming) return {}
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

In a real application, `app.listen({ port: 3000, idleTimeout: 255 })` serves the same routes, and a front end runs them with the official AG-UI client (`HttpAgent`); see [Deployment notes](#deployment-notes) for `idleTimeout`.

## Routes and status codes

| Route | Does |
|---|---|
| `POST <prefix>/agents/:name/runs` | The AG-UI endpoint of the agent `name`: a new run, or a resume when the body has `resume` entries |
| `GET <prefix>/approvals` | The actor's queue: the requests assigned to them, pending and not expired, by creation time. Mounted only with `approvals` |

Before a run starts, a refusal is an HTTP status with no event stream; once it starts, a failure is a `RUN_ERROR` event.

| Status | When |
|---|---|
| 200 | An event stream, or the queue as a JSON array of approval records |
| 415 | The `content-type` is not `application/json`, with or without parameters; the body is not read and no hook runs |
| 400 | The body is not a `RunAgentInput`; a new run's `start` gives no input; resume entries without `approvals`, naming requests of two runs or one request twice, or with an invalid `resolved` payload (see below), including an `input` on an unknown-outcome request, before anything is written; an answer the desk refuses as `invalid` when it is written |
| 401 (or any `Response`) | The `actor` hook's `Response`, sent as is, before any lookup |
| 403 | An elicitation answered by anyone but its asker, before `canAnswer` is asked; or `canAnswer` did not return `true` for every entry and its answer; an answer the desk refuses as `forbidden` when it is written |
| 404 | An unknown agent; a resume naming an unknown request, a run whose state the store does not hold, a request gone by the time its answer is written, or a run of another agent; `GET /approvals` without `approvals` |
| 409 | An answer that differs from the one recorded (also when another writer answers between the checks and the writes), or a run that another resume already claimed. With a durable desk, the claim is a lease: 409 means a run whose lease is live (another execution runs it) or a run that has ended |
| 429 (or any `Response`) | A `start` hook's `Response`, sent as is, for a new run or a resume |
| 500 | A hook or the approval desk threw, on either route (including `onRefusal`, before a refusal), or a claimed run could not start (for example a per-run model with another id); the body is generic. A run that could not start is released: its answers stay written and the same resume can be sent again |

**Resume entries.** Each entry names a stored request by `interruptId`. For a tool approval, `status: 'resolved'` carries the payload `{ answer: 'approved', input? }`, where `input` replaces the tool call's input, or `{ answer: 'denied', reason? }`, where `reason` goes back to the model; `status: 'cancelled'` answers denied with the reason `cancelled`. For an elicitation (an interrupt with `reason: 'elicitation'`, raised by `askTool()` from `@lugos/hitl`), the payload is MCP's `ElicitResult`, as the interrupt's `responseSchema` describes: `{ action: 'accept', content }`, whose `content` must pass `checkElicitation` against the form, or `{ action: 'decline' }` or `{ action: 'cancel' }`; `status: 'cancelled'` is the action `cancel`. A bare `content` object, an `{ answer }` payload on an elicitation and an `ElicitResult` on an approval get 400. An unknown-outcome request (an interrupt with `reason: 'outcome_unknown'`, raised when a durable run's `write` or `external` tool call may have run) takes the tool approval payloads without `input`: approved, the call runs again, once, under the same idempotency key; denied, the model receives the tool error `tool_outcome_unknown` with the reason; an `input` gets 400. A request past its time to live resumes as denied with the reason `expired`. When some requests of the run are still pending, the stream lists them in an `interrupt` outcome and nothing runs. An editor answering days later sends a raw `RunAgentInput` (any `threadId`, a new `runId`, `messages: []`, `resume`) or uses a client restored with the pending interrupts of the queue.

**The resume order.** 1) the content type (415) and the body check; 2) the actor, before any lookup; 3) the lookups of the named requests and of the agent that recorded their run, the payload checks (400), then the asker check of each elicitation (403); 4) `canAnswer` for every entry; 5) `start` with `resuming: true`; 6) the answers are written, and a desk outcome other than `ok` or `expired` stops the resume with its status (an expired request resumes as denied); 7) the run is claimed and resumed, with a durable desk under a new lease and with the save port the desk gives; when the run's interrupts were saved but never recorded, they are recorded now through `actor` and `assign`, as after a run that interrupts, and streamed as the outcome, and nothing runs. Steps 1 to 5 write nothing, so a refusal at any of them leaves the store unchanged. A resumed run is detached from the client: a disconnect never aborts it, so an approved tool is never left half done.

## Options

`lugos(options)` returns an Elysia plugin, for `app.use(...)`.

| Option | Required | What it is |
|---|---|---|
| `agents` | yes | The agents, by the name used in the route. Their `defineAgent` names must be distinct: two agents with the same name throw `LugosConfigError` naming it |
| `start(ctx)` | yes | `aguiHandler`'s `start` hook: returns `{ input?, context?, model?, conversationId?, durable? }` or a `Response`. It sees `{ request, body, resuming }`; on a resume it gives the run's `context` and `model`, since a resumed run inherits neither. `conversationId` and `durable` are ignored on a resume. With a durable desk, a new run's `durable` is `desk.durableRun()` (see [Durable runs](#durable-runs)) |
| `approvals.desk` | with `approvals` | An `ApprovalDesk` from `createApprovals({ store, clock })` in `@lugos/hitl`, or a `DurableDesk` from `createApprovals({ store, clock, runs })` |
| `approvals.actor(request)` | with `approvals` | The caller, as a string, or a `Response` sent as is (for example 401). Also called when a run interrupts, on the request whose execution raised the interrupts, to find the asker; a `Response` or a throw then records nothing and ends the run with `RUN_ERROR` `interrupt_not_recorded` |
| `approvals.canAnswer(actor, record, answer)` | with `approvals` | Consent to give `answer` to one request: only `true`, awaited, consents. `answer` is `{ answer: 'approved', input? }`, where `input` edits the tool call, `{ answer: 'approved', content }` for an accepted elicitation, or `{ answer: 'denied', reason?, action? }` |
| `approvals.identify(actor, record, answer)` | no | Gives the references stored with the answer, `{ approver?, authorization? }`: who approves, and the grant behind the approval. Asked once per entry after step 5 of the resume order and before any answer is written; a throw gives 500 with nothing written, and the desk refuses a signed token with 400. The client cannot give them: an entry whose payload holds another key gets 400 |
| `approvals.assign(interrupts, { request, actor })` | with `approvals` | `{ assignees, ttlMs }` for the requests of an interrupted run, given the request that raised them and its actor. An elicitation is assigned to that actor alone, whatever `assign` returns |
| `approvals.onRefusal(refusal)` | no | Awaited before each resume the plugin refuses at steps 3 and 4 of the resume order, before the desk: a run of another agent (404), a refusal of the resume entries (400, 403, 404 or 409) or by `canAnswer` (403). `refusal` is `{ status, actor, runId?, requestIds }`: `runId` when the requests read name one run, `requestIds` the entries' `interruptId`s. If it throws or rejects, the answer is 500 and the desk is not called. Not called for the desk's own refusals (an audited desk audits them), the `Response`s of `actor` and `start`, or a `canAnswer` that throws (500). Building the plugin with an `onRefusal` that is not a function throws `LugosConfigError` |
| `activities(event)` | no | `aguiHandler`'s `activities`, for example `a2uiActivity(catalog)` from `@lugos/a2ui` |
| `conversations` | no | A `ConversationStore`, passed to every handler: a new run whose `start` returns a `conversationId` loads and extends that conversation; a resume extends the conversation of the run it resumes. Without a `conversationId` the store is not called |
| `prefix` | no | A path prefix for both routes, such as `/ai` |

Without `approvals`, the queue route is not mounted, resume requests get 400, and a run that interrupts ends with `RUN_ERROR` `interrupt_not_recorded`: an interrupt nobody can answer never looks resumable.

## Durable runs

With a desk created with `runs` (`@lugos/hitl`), run state lives in the run store under leases, and a run whose process dies can be recovered. The application makes each new run durable in its `start` hook; the plugin passes the resumed run's save port itself:

```ts
import type { AguiStartContext } from '@lugos/ag-ui'
import { createApprovals, memoryApprovalStore, memoryRunStore } from '@lugos/hitl'

const desk = createApprovals({
  store: memoryApprovalStore(),
  clock: { now: () => Date.now() },
  // Lease owners must be unique across processes.
  runs: { store: memoryRunStore(), ids: { next: () => crypto.randomUUID() }, leaseMs: 60_000 },
})
const start = ({ resuming }: AguiStartContext) => ({
  input: 'Publish the summary.',
  ...(!resuming && { durable: desk.durableRun() }),
})
```

Pass `desk` as `approvals.desk` and `start` as the plugin's `start`. The memory stores keep runs for one process only; a run that must survive its process needs a run store and an approval store over a database, the application's adapters.

The guarantee, the idempotency keys and how to size `leaseMs` are in the `@lugos/hitl` README. For the plugin:

- **A resend recovers a resumed run.** When the process running a resumed run dies, the same resume, sent again by the actor who wrote its answers, gets 409 while the lease is live, then recovers the run once the lease has expired, from its latest save; once the run has ended it gets 409. A resend by another actor contradicts the recorded answers and gets 409: recovery through a resend works only for the actor who wrote them.
- **A stranded new run is the application's to recover.** A new run has no resume entries, and the plugin keeps no run registry, so it has no route to recover one: call `desk.resumeOptions(runId, { agent })` and run `agent.run(undefined, { resume, approvals, durable })` with the same per-run `context` and `model` the run started with. A run answered `missing` never saved anything; start it again from its input only once the first process is known to be dead, otherwise its work may run twice under different keys.
- **Interrupts saved but not recorded are recorded again.** When a process dies between an interrupt's save and its recording, a resend records the requests through `actor` and `assign`, as after a run that interrupts; nothing is denied for lack of a record. A re-recorded elicitation is bound to the actor who resent the resume, who may differ from the original resumer when several actors answered the first interrupt; nothing already recorded is re-assigned. That is the application's policy, applied through `assign` and `canAnswer`.
- **Aborting a durable run ends it for good.** A client that disconnects from a new run aborts it, and the aborted run ends and is never recovered; a graceful shutdown must not abort its runs. A resumed run is detached and is never aborted by the plugin. A hung run store blocks an abort, like a hung append.

## Deployment notes

- **Set `idleTimeout` when you call `listen`.** Elysia's Bun adapter passes `idleTimeout: 30` to `Bun.serve` (whose own default is 10 s), so a connection silent for 30 s is closed. A run's stream is silent while a model call or a tool call runs, and the plugin sends no keep-alive comment: when the connection closes, `request.signal` aborts and the run stops as aborted. Set it above the longest silent gap of a run, in seconds: `app.listen({ port: 3000, idleTimeout: 255 })`; 255 is Bun's maximum and 0 turns the timeout off.
- **A proxy must not buffer the response**: configure it to pass `text/event-stream` through as it arrives.

## Security notes

- **Approvals fail closed.** `actor`, `canAnswer` and `assign` are required: building the plugin without one throws `LugosConfigError` naming it. `canAnswer` consents only by returning exactly `true`; any other value, such as `'yes'` or `1`, refuses with 403, and a throw gives 500 with nothing written.
- **The parties of a run and a held call need no route.** Give `desk.durableRun({ parties })` in `start`, as `durable`. When the agent's `authorize` gives no decision, the stream ends with the same interrupt, marked `metadata.lugos.held`; the same answer, sent again later by the same actor, resumes the run, even once its `validUntil` has passed: the stream then ends with a new interrupt to ask about. Wait between two attempts.
- **The application decides who may edit.** `canAnswer` receives the answer each entry gives, so a policy can let an actor approve but not edit the tool input (`answer.answer === 'approved' && answer.input === undefined`), or not deny. A policy that ignores `answer` lets anyone it allows approve, edit the input freely, or deny.
- **The client's ids are never trusted.** The AG-UI `runId` is chosen by the client and is never used to look anything up. A resume reaches a stored run only through the request ids it names, checked as above; a new-run body that repeats an earlier run id starts a new lugos run.
- **A run resumes only on its own agent's route.** A resume posted to another agent's route gets 404, as an unknown run would, and the run stays resumable on its own route; it never runs with the other agent's tools. This check comes with the lookups at step 3, so nothing is written: the requests stay pending until a resume on the run's own route answers them. The stored state records the agent's `defineAgent` name, so two agents sharing one would accept each other's resumes: building the plugin with two agents of the same name throws `LugosConfigError` naming it.
- **Conversations are keyed by the application.** History reaches the model only from the run and the store, never from the client's `messages`: whatever `start` picks from the body is user content. Derive the conversation id from the authenticated user and the thread, with an unambiguous encoding such as `JSON.stringify([user, body.threadId])`, never from the `threadId` alone, which the client chooses. Overlapping runs of one conversation append in the order they finish.
- **An elicitation is bound to its asker.** The asker is the actor of the request whose execution raised the question: when a reviewer's resume lets a run continue and the model then asks, the reviewer is asked. Only the asker may answer (403 otherwise, even if `canAnswer` would consent). `ask` messages and form titles are model text: guard them with a `beforeTool` hook if the channel must stay closed. A form must never ask for passwords, API keys, access tokens or payment credentials; MCP `default` values let the model pre-fill a form that the user reviews.
- **A claimed run whose process dies.** A run that cannot start after its claim is released. Without `runs`, a run whose process dies while it is resumed stays claimed, a later resume gets 409, and resuming it by other means could run its tools twice. With a durable desk, its lease expires and a resend recovers it (see [Durable runs](#durable-runs)); a `write` or `external` tool's `execute` runs at most once per idempotency key and per human approval, unless the tool declares itself idempotent.
- **What reaches the browser.** Tool results reach the client as they reach the model, including error messages, deny reasons and guide feedback: write tools and policies with that in mind. Run state, instructions, decision reasons and `run.error` messages never leave the server. The `carry` of an ask returned with `toolElicitation` reaches no frame, no `GET /approvals` body and no resume response, but it is stored with the run state: the run and approval stores are sensitive, and the interrupt events that `assign` receives hold that whole state, so never send them to a client.
- **Proxies and heartbeats.** A proxy in front of the app must not buffer `text/event-stream` responses. The plugin sends no keep-alive comment; configure idle timeouts accordingly.
- **Body size.** The request body size limit is the server's configuration (for example Elysia's or the reverse proxy's), not the plugin's.
- **Cross-site requests.** A run or a resume whose `content-type` is not `application/json` gets 415 before its body is read or a hook runs, so a page on another site cannot make a browser post one, with the cookies it holds for your site, unless a CORS preflight allows that site: do not let your CORS policy accept any origin with credentials. The routes read no `Origin` header. As a second barrier, when `actor` or `start` identify the caller from a cookie, or from other credentials the browser attaches on its own, check `Origin` there: `request.headers.get('origin') === 'https://app.example'`, else a 403 `Response`.

## API surface

| Export | What it does |
|---|---|
| `lugos(options)` | Returns the Elysia plugin with the routes above |
| `LugosOptions<Context>` | Its options |
| `LugosApprovals` | The `approvals` option: `desk`, `actor`, `canAnswer`, `assign(interrupts, { request, actor })`, and the optional `identify(actor, record, answer)` and `onRefusal(refusal)` |

### Without Elysia

Version 0.9.0 does not have it yet: `@lugos/elysia/router` serves the same routes from any server or framework that takes a fetch handler, and never loads Elysia, which need not be installed:

| Export | What it does |
|---|---|
| `aguiRouter(options)` | Takes the plugin's options and returns `(request: Request) => Promise<Response>` |
| `LugosOptions<Context>`, `LugosApprovals` | The same types as above |

```ts runnable
import { aguiRouter, type LugosOptions } from '@lugos/elysia/router'

const options: LugosOptions = { agents: {}, start: () => ({ input: 'Hi' }), prefix: '/ai' }
export const fetch = aguiRouter(options) // Bun.serve({ fetch, idleTimeout: 255 }), Deno.serve(fetch)…
```

The plugin and the router share one implementation: the same refusals, resume order and queue. The router matches the request's path exactly, below `prefix`, and decodes the agent name once, leaving an encoded slash as `%2F`, as the plugin does; an unknown name gets 404 `Unknown agent.` and any other path or method 404 `Not found.`. Elysia's own routing differs at the edges: it also accepts a trailing slash, answers `HEAD` on the queue and reads `:name` in a prefix as a parameter; the router takes the prefix as literal text. Behind a mount point, set `prefix` to its path when the host passes the full request path; a host that strips it needs none. The [usage test](https://github.com/belenos-org/lugos/blob/main/typescript/packages/elysia/test/usage/serve-agents-without-elysia.test.ts) is a complete program. (The Python port has the same router, `agui_router`.)

## Non-goals

- No authentication or authorization policy: the caller's hooks decide who acts and who may answer.
- No storage engine: approvals go through the caller's `ApprovalStore`, conversations through its `ConversationStore`.
- No server of its own: the application owns the Elysia instance.
- No keep-alive comments, rate limiting, quotas, sessions or body size limits.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
