# Guide: serve agents over HTTP with `@lugos/elysia`

This guide mounts an agent in an Elysia application: a writer starts a run from a browser, the run pauses before it publishes, an editor finds the request in a queue and approves it, and the run finishes. The reference for every option, route and status code is the [`@lugos/elysia` README](../../typescript/packages/elysia/README.md).

## The problem

A newsroom wants its writing assistant on the web. Writers chat with it through an AG-UI client; when the assistant wants to publish an article, an editor must approve first, maybe hours later, from another browser. The server must decide who is calling, who may answer, and must never trust ids the browser chooses.

`@lugos/elysia` gives the application two routes: `POST <prefix>/agents/:name/runs`, an AG-UI endpoint that starts a run or resumes an interrupted one, and `GET <prefix>/approvals`, the caller's queue of pending approval requests. Who the caller is, who may answer and who is assigned are your hooks; the approval desk of `@lugos/hitl` stores the requests. The program below runs in process with `app.handle`, a scripted model and an in-memory store, so it needs no port and no network.

## A complete program

```ts runnable
import { type Clock, defineAgent, type Tool } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'

const published: string[] = []
const publish: Tool = {
  name: 'publish',
  description: 'Publish an article on the website.',
  inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
  effect: 'write',
  needsApproval: true, // a human approves every publication
  execute: (input) => {
    const slug = typeof input === 'object' && input !== null && 'slug' in input ? String(input.slug) : ''
    published.push(slug)
    return { published: slug }
  },
}

const writer = defineAgent({
  name: 'writer',
  instructions: 'Help the writer and publish articles when asked.',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"slug":"harbour-festival"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'The article is online.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [publish],
  budget: { maxSteps: 4 },
})

// The application's clock and session lookup; a header stands in for the session cookie here.
const clock: Clock = { now: () => Date.now() }
const sessionUser = (request: Request) => request.headers.get('x-demo-user')

const app = new Elysia().use(
  lugos({
    agents: { writer },
    // The run's input is the last user message: user content, never instructions. A resume
    // continues the stored run, so it needs no input (it would get its context and model here).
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
      assign: () => ({ assignees: ['editor'], ttlMs: 2 * 86_400_000 }),
    },
    prefix: '/ai',
  }),
)

const post = (user: string, body: unknown) =>
  app.handle(
    new Request('http://localhost/ai/agents/writer/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', 'x-demo-user': user },
      body: JSON.stringify(body),
    }),
  )

// 1. The writer starts a run. It stops before the tool call, waiting for an editor.
const first = await post('alice', {
  threadId: 'thread-1',
  runId: 'browser-run-1',
  messages: [{ id: 'm1', role: 'user', content: 'Publish the harbour festival article.' }],
  tools: [],
  context: [],
})
const firstStream = await first.text()
console.log(firstStream.includes('"type":"RUN_FINISHED"'), published) // true [] : nothing published yet

// 2. The editor reads the queue: the pending requests assigned to them.
const queue = await app.handle(
  new Request('http://localhost/ai/approvals', { headers: { 'x-demo-user': 'editor' } }),
)
const [pending] = await queue.json()
console.log(pending.toolName, pending.requestReason, pending.status) // 'publish' 'publish needs approval' 'pending'

// 3. The editor approves through a resume: a new AG-UI run of the same lugos run.
const resumed = await post('editor', {
  threadId: 'thread-1',
  runId: 'browser-run-2',
  messages: [],
  tools: [],
  context: [],
  resume: [{ interruptId: pending.requestId, status: 'resolved', payload: { answer: 'approved' } }],
})
const resumedStream = await resumed.text()
console.log(published) // [ 'harbour-festival' ]
console.log(resumedStream.includes('The article is online.')) // true

if (published.join() !== 'harbour-festival') throw new Error('the approved article was not published')
```

## The steps

1. **The agent.** `publish` is a `write` tool with `needsApproval: true`: the model may ask for it, but it never runs before a human approves. Nothing in the agent knows about HTTP.
2. **The plugin.** `lugos({ agents, start, approvals, prefix })` returns an Elysia plugin; `app.use` mounts its two routes. In production, `app.listen(...)` serves them and the browser uses an AG-UI client; here `app.handle` sends in-process requests.
3. **`start`.** For each new run, `start` turns the AG-UI request body into the run's input. It returns `{ input }`, optionally `context` and a per-run `model`, or a `Response` that refuses the request. It is also called for a resume, with `resuming: true`: the stored run needs no input then, but a resumed run inherits no `context` or `model`, so return them again if your agent uses them. Whatever it picks from the body is user content: it reaches the model as a user message, never as instructions.
4. **The approvals policy.** `actor` resolves the caller from the request (your session lookup) or returns a `Response` such as 401. `assign` gives the assignees and time to live of the requests a run raises. `canAnswer` consents to an answer only by returning exactly `true`. All three are required: the plugin fails closed. An optional `identify` gives the references stored with each answer, `{ approver?, authorization? }`, from your session, never from the request body.
5. **The first run.** The stream starts with `RUN_STARTED` and ends with `RUN_FINISHED` whose outcome lists the interrupt. Before that last frame is sent, the desk has recorded the request in the approval store, assigned to `editor`.
6. **The queue.** `GET /ai/approvals` returns the caller's pending, unexpired records, oldest first: the tool name, its input, its `effect`, the request's reason and the `requestId`.
7. **The resume.** The editor posts a body with `resume` entries naming the request by `interruptId`. The plugin checks the body, the actor, the records, then `canAnswer`, and only then writes the answer and resumes the run: the tool runs once and the model writes its final answer. The browser's `runId` is never used to find anything; the request ids are. A resumed run is detached from the client, so a disconnect never leaves an approved tool half done.

### Report the plugin's own refusals

The plugin refuses some resumes itself, before the approval desk sees them: a run of another agent (404), resume entries that are malformed, unknown, already answered otherwise or of several runs (400, 403, 404 or 409), and an answer `canAnswer` refuses (403). An audited desk ([governance guide](governance.md)) never sees those, so give `approvals.onRefusal`: it is awaited before each of them with `{ status, actor, runId?, requestIds }`, and you turn it into your own audit entry. It is fail-closed, as an audit sink is: if it throws or rejects, the answer is 500 and the desk is not called. It is not called for the refusals the desk writes (an audited desk audits them), for the `Response`s of `actor` and `start`, or for a `canAnswer` that throws.

```ts runnable
import { type Clock, defineAgent, type Tool } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'

const publish: Tool = {
  name: 'publish',
  description: 'Publish an article.',
  inputSchema: { type: 'object', properties: { slug: { type: 'string' } } },
  effect: 'write',
  needsApproval: true,
  execute: () => 'published',
}
const writer = defineAgent({
  name: 'writer',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"slug":"a"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
  ]),
  tools: [publish],
  budget: { maxSteps: 2 },
})
const clock: Clock = { now: () => Date.now() }

// Your audit trail: here JSON lines in memory.
const trail: string[] = []
const app = new Elysia().use(
  lugos({
    agents: { writer },
    start: () => ({ input: 'Publish article a.' }),
    approvals: {
      desk: createApprovals({ store: memoryApprovalStore(), clock }),
      actor: (request) => request.headers.get('x-demo-user') ?? new Response(null, { status: 401 }),
      canAnswer: (actor) => actor === 'editor',
      assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
      onRefusal: (refusal) => {
        trail.push(JSON.stringify({ type: 'resume.refused', at: clock.now(), ...refusal }))
      },
    },
  }),
)
const post = (body: unknown, user: string) =>
  app.handle(
    new Request('http://localhost/agents/writer/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-demo-user': user },
      body: JSON.stringify({ threadId: 't', messages: [], tools: [], context: [], ...(body as object) }),
    }),
  )

await (await post({ runId: 'r1' }, 'alice')).text() // the run interrupts
const queue = await app.handle(new Request('http://localhost/approvals', { headers: { 'x-demo-user': 'editor' } }))
const [pending] = await queue.json()
const approve = { runId: 'r2', resume: [{ interruptId: pending.requestId, status: 'resolved', payload: { answer: 'approved' } }] }

console.log((await post(approve, 'alice')).status) // 403: canAnswer refused, and reported
const [line] = trail
console.log(line) // {"type":"resume.refused","at":…,"status":403,"actor":"alice","runId":…,"requestIds":[…]}
if (trail.length !== 1 || JSON.parse(line ?? '{}').status !== 403) throw new Error('the refusal was not reported')
```

### In Python

In a FastAPI application, [`lugos-fastapi`](../../python/fastapi/README.md) is the plugin's counterpart: `app.include_router(lugos_router(agents=..., start=..., approvals=...), prefix="/lugos", dependencies=[Depends(authenticate)])`. Your dependencies run before any hook, the routes are in the OpenAPI document, and a shutdown waits for the approved runs still being served. It needs FastAPI 0.166.0 or later and is not on PyPI yet.

Without FastAPI, its routes are those of `agui_router(agents=..., start=..., approvals=AguiApprovals(desk=..., actor=..., can_answer=..., assign=..., on_refusal=...), activities=..., conversations=..., prefix=...)` in [`lugos-ag-ui`](../../python/ag-ui/README.md) (`lugos.ag_ui`, wave 4). It answers the same routes with the same statuses, content types and bodies, and the same rules: the resume order, `can_answer` consenting only with exactly `True`, `on_refusal` awaited before each refusal it reports, `LugosConfigError` for a missing hook or two agents with one name. The paths Elysia itself answered get Python's own 404 `Not found.`. `asgi_app(agui_router(...))` serves it through any ASGI server, and a Starlette application mounts it with `app.mount("/lugos", asgi_app(router))`. `lugos-ag-ui` depends on neither framework.

### In Rust

In an axum application, [`lugos-axum`](../../rust/axum/README.md) is the plugin's counterpart: `Router::new().nest("/lugos", lugos_router(options)?)`, with your authentication as a layer around it. The options are the `AguiRouterOptions` of [`lugos-ag-ui`](../../rust/ag-ui/README.md), whose `agui_router(options)?` serves the same routes from any server, as a function from an `HttpRequest` to an `HttpResponse`. They answer with the same statuses, content types and bodies as the plugin, and follow the same resume order.

Two things are Rust's own. You give a `spawn` function (`|work| { tracker.spawn(work); }` with a `TaskTracker` of `tokio-util`), in which each request's whole work runs, so that a client that leaves never cuts off an approved tool; to shut down, stop the server, then wait for the tracker. And the required approval hooks are fields to assign on `AguiApprovals::new(desk)`: a missing one is a `config_invalid` error when the router is built. Neither crate is on crates.io yet.

### Serve without Elysia

`aguiRouter` of `@lugos/elysia/router` takes the same options and returns `(request: Request) => Promise<Response>`, for `Bun.serve`, `Deno.serve` or any framework that takes a fetch handler; it never loads Elysia. See the README's [Without Elysia](../../typescript/packages/elysia/README.md#without-elysia). Version 0.9.0 does not have it yet.

## Failure cases

Before a run starts, a refusal is an HTTP status with no event stream. Once it has started, a failure is a `RUN_ERROR` event. This program triggers the usual refusals:

```ts runnable
import { type Clock, defineAgent, type Tool } from '@lugos/core'
import { lugos } from '@lugos/elysia'
import { createApprovals, memoryApprovalStore } from '@lugos/hitl'
import { fakeModel } from '@lugos/testing'
import { Elysia } from 'elysia'

const publish: Tool = {
  name: 'publish',
  description: 'Publish an article.',
  inputSchema: { type: 'object', properties: { slug: { type: 'string' } } },
  effect: 'write',
  needsApproval: true,
  execute: () => 'published',
}
const writer = defineAgent({
  name: 'writer',
  model: fakeModel([
    [
      { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"slug":"a"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Done.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  tools: [publish],
  budget: { maxSteps: 4 },
})
const clock: Clock = { now: () => Date.now() }
const app = new Elysia().use(
  lugos({
    agents: { writer },
    start: () => ({ input: 'Publish article a.' }),
    approvals: {
      desk: createApprovals({ store: memoryApprovalStore(), clock }),
      actor: (request) => request.headers.get('x-demo-user') ?? new Response(null, { status: 401 }),
      canAnswer: (actor) => actor === 'editor',
      assign: () => ({ assignees: ['editor'], ttlMs: 86_400_000 }),
    },
  }),
)
const post = (path: string, body: unknown, user?: string) =>
  app.handle(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(user === undefined ? {} : { 'x-demo-user': user }) },
      body: JSON.stringify(body),
    }),
  )
const newRun = { threadId: 't', runId: 'r1', messages: [], tools: [], context: [] }

console.log((await post('/agents/nobody/runs', newRun, 'alice')).status) // 404: unknown agent
console.log((await post('/agents/writer/runs', { hello: 'world' }, 'alice')).status) // 400: not a RunAgentInput

await (await post('/agents/writer/runs', newRun, 'alice')).text() // the run interrupts
const queue = await app.handle(new Request('http://localhost/approvals', { headers: { 'x-demo-user': 'editor' } }))
const [pending] = await queue.json()
const approve = (runId: string) => ({
  ...newRun,
  runId,
  resume: [{ interruptId: pending.requestId, status: 'resolved', payload: { answer: 'approved' } }],
})

console.log((await post('/agents/writer/runs', approve('r2'))).status) // 401: no actor
console.log((await post('/agents/writer/runs', approve('r2'), 'alice')).status) // 403: canAnswer refused
console.log((await post('/agents/writer/runs', approve('r2'), 'editor')).status) // 200: approved, the run resumes
const contradiction = {
  ...newRun,
  runId: 'r3',
  resume: [{ interruptId: pending.requestId, status: 'resolved', payload: { answer: 'denied' } }],
}
console.log((await post('/agents/writer/runs', contradiction, 'editor')).status) // 409: already answered otherwise
```

- **415**: the `content-type` is not `application/json`. Nothing is read and no hook runs.
- **400**: the body is not an AG-UI `RunAgentInput`, `start` gave no input, or a resume entry is malformed. Nothing is written.
- **401** (or any `Response` from `actor`): the caller is unknown; it is checked before any lookup.
- **403**: `canAnswer` did not return exactly `true`, or someone other than its asker answers an elicitation.
- **404**: an unknown agent, an unknown request, or a run that belongs to another agent's route.
- **409**: an answer that contradicts the recorded one, or a run another resume already claimed. Retry nothing automatically: show the editor the current record.
- **500**: a hook or the desk threw, including an `onRefusal` that throws, whose refusal then answers 500; the body is generic, and a run that could not start is released so the same resume can be sent again.
- **`RUN_ERROR`**: a run that started and failed, with the core's error code, for example `model_incomplete`; without `approvals`, a run that interrupts ends with `interrupt_not_recorded`, because nobody could answer it.

## Next guide

The tools so far live in your process. The [mcp guide](mcp.md) connects an agent to the tools of a remote MCP server and keeps the external ones behind approval.
