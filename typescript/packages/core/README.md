# @lugos/core

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestones M1 and M2: a run streams text, runs the tool loop, enforces its step and token limits, honours cancellation, applies middleware decisions, pauses for approvals and resumes, and validates structured output; M2 adds the vector and approval ports, coded tool errors and per-run models; M3 adds the tool's effect to approval requests and the request's reason to approval records; M5 adds durable runs: save points through a `SavePort`, a journal of tool calls by idempotency key, unknown outcomes and recovery from checkpoints; M12 adds the usage details and `addUsage`; M13 adds the `prepareModel` request hook, `request_invalid`, `tool_not_offered` and usage reported by a tool (`ctx.reportUsage`); M20 adds images and PDFs in the run input and in tool results (tool content), counted in the input bound as `budget.mediaTokens` each ([ADR 0025](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0025-multimodal-message-parts.md)).

**Guide:** [Your first agent](https://github.com/belenos-org/lugos/blob/main/docs/guides/core.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/core/test/usage) holds one complete, offline program per user task (answer with a tool, limit tokens, cancel, approve and resume, durable runs, send an image or a PDF, return an image from a tool and more), each named after what it shows.

## Purpose

`@lugos/core` holds agents, the tool loop, budgets, cancellation, middleware decisions and the typed event stream. It depends only on interfaces it owns (ports) and uses only Web-standard APIs, so it runs on Bun, Node and any other Web-standard runtime. Every model, store and service is an adapter that the application constructs and passes in.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/core
```

## Minimal example

```ts runnable
import { defineAgent, type ModelPort } from '@lugos/core'

// Any adapter implementing ModelPort; this one streams a fixed reply.
const model: ModelPort = {
  id: 'example:echo',
  async *stream() {
    yield { type: 'text-delta', delta: 'Hello' }
    yield { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 3, outputTokens: 1 } }
  },
}

const agent = defineAgent({ name: 'greeter', instructions: 'Greet the user.', model, budget: { maxSteps: 4 } })
const run = agent.run('Hi')
for await (const event of run) {
  if (event.type === 'text.delta') console.log(event.delta)
}
const { output, usage, stopReason } = await run.result
console.log(output, usage, stopReason) // 'Hello' { inputTokens: 3, outputTokens: 1 } 'end'
```

An agent with a tool that needs approval, an output-token limit and the caller's own cost cap. lugos computes no money: a price policy is a `beforeModel` hook that reads the run's usage so far. The run pauses before the tool call, and resumes from its serialized state once a human has answered. The scripted model comes from `@lugos/testing`:

```ts runnable
import { defineAgent, type Middleware, type Tool } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

const publish: Tool = {
  name: 'publish',
  description: 'Publish a summary.',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  effect: 'write',
  needsApproval: true,
  execute: () => 'published',
}
const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'publish', input: '{"id":"s1"}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 30, outputTokens: 10 } },
    ],
    [
      { type: 'text-delta', delta: 'Summary s1 is published.' },
      { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 50, outputTokens: 6 } },
    ],
  ],
  { id: 'fake:editor' },
)
// The caller's prices, in EUR per million tokens, and its cap: no model call once 0.01 EUR is spent.
const price = { inputPerMillion: 0.2, outputPerMillion: 0.6 }
const costCap: Middleware = {
  beforeModel: ({ usage }) =>
    (usage.inputTokens * price.inputPerMillion + usage.outputTokens * price.outputPerMillion) / 1e6 >= 0.01
      ? { kind: 'deny', reason: 'cost cap reached' }
      : { kind: 'proceed' },
}
const editor = defineAgent({
  name: 'editor',
  model,
  tools: [publish],
  middleware: [costCap],
  budget: { maxSteps: 4, maxOutputTokens: 1000 },
})

const paused = await editor.run('Publish summary s1.').result
console.log(paused.stopReason) // 'interrupted'
if (paused.state === undefined) throw new Error('an interrupted run carries its state')

// The state is JSON-safe: store it, then resume in any process once a human has answered.
const approvals = Object.fromEntries(
  paused.state.approvals.map((request) => [request.requestId, { answer: 'approved' as const }]),
)
const resumed = await editor.run(undefined, { resume: paused.state, approvals }).result
console.log(resumed.stopReason, resumed.output, resumed.usage) // 'end' 'Summary s1 is published.' { inputTokens: 50, outputTokens: 6 }
```

### Bound a run in time

lugos sets no time limit: no timer runs unless you start one. A run ends at its budget, its end condition or its signal, so give it a deadline through its signal. When the signal fires, the model call and the tools see it, and the run ends with stop reason `aborted`, its usage counted:

```ts runnable
import { defineAgent, type ModelPort } from '@lugos/core'

// A model that never answers: it waits for its signal, as a silent endpoint would.
const silent: ModelPort = {
  id: 'example:silent',
  async *stream(request) {
    await new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)))
  },
}
const agent = defineAgent({ name: 'waiter', model: silent, budget: { maxSteps: 4 } })
const { stopReason } = await agent.run('Hi', { signal: AbortSignal.timeout(50) }).result
console.log(stopReason) // 'aborted'
```

A deadline bounds the whole run. To bound each model call instead, and retry the one that went silent, set `timeoutMs` and `idleTimeoutMs` on `httpProvider` (`@lugos/provider-http`, "Time limits").

## Images and files

A run input is a text or a list of parts: text, **image parts** (PNG, JPEG, GIF or WebP) and **file parts** (PDF only), each inline as base64 `data` or by an `https:` `url`. A tool gives the model an image or a PDF by returning `toolContent(parts, output)`. The provider adapter maps the parts to its wire format, or refuses what that format cannot carry:

```ts runnable
import { defineAgent, LugosConfigError, type RunInput, type Tool, toolContent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'

// A 1×1 PNG: `data` is padded base64, without a `data:` prefix.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const plotSales: Tool = {
  name: 'plot_sales',
  description: 'Plot the monthly sales as a chart.',
  inputSchema: { type: 'object' },
  effect: 'read',
  // Tool content: inline parts for the model, and a JSON output for every other reader.
  execute: () => toolContent([{ type: 'image', mediaType: 'image/png', data: PIXEL }], { peak: 'June' }),
}
const model = fakeModel(
  [
    [
      { type: 'tool-call', callId: 'call-1', name: 'plot_sales', input: '{}' },
      { type: 'finish', finishReason: { unified: 'tool-calls' } },
    ],
    [
      { type: 'text-delta', delta: 'Sales peak in June, as the report says.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ],
  { id: 'fake:analyst' },
)
// Each media part counts 1,500 input tokens in the bound (2,000 by default): an estimate.
const analyst = defineAgent({
  name: 'analyst',
  model,
  tools: [plotSales],
  budget: { maxSteps: 3, maxInputTokens: 20_000, mediaTokens: 1_500 },
})

const input: RunInput = [
  { type: 'text', text: 'Does the sales chart match the report?' },
  { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', url: 'https://files.example.com/report.pdf' },
]
const { stopReason, output } = await analyst.run(input).result
console.log(stopReason, output) // 'end' 'Sales peak in June, as the report says.'

// A faulty part throws before any model call, naming the part and its rule.
try {
  analyst.run([{ type: 'image', mediaType: 'image/png', url: 'http://files.example.com/chart.png' }])
} catch (error) {
  if (!(error instanceof LugosConfigError)) throw error
  console.log(error.message) // run input part 0: url must be an absolute https: URL …
}
```

What to know:

- **A URL is fetched by the provider, never by lugos.** The model call carries the URL, and the provider's server contacts that host. Only absolute `https:` URLs without userinfo (`user:pass@`) are accepted.
- **URLs and bytes persist.** A run with inline media writes the bytes in every checkpoint, run record and conversation exchange, and a URL, signed ones included, stays in them as written; `@lugos/evals` cases keep both. `tool.result` events carry tool content whole. Only OpenTelemetry spans withhold them (`@lugos/otel`). Size your stores for it, and prefer short-lived URLs you can afford to keep.
- **Tool content is inline only.** A tool content part with a `url`, a faulty part, or tool content from the end tool gives a `tool_failed` result, and the run goes on: a tool, or a remote server behind it, must not choose a URL that the provider fetches. The result is of kind `content`, with `output` (the JSON value, default `null`) for readers that ignore media, and a durable run journals it as the outcome `attached`.
- **The tool has already run** when an adapter refuses its tool content (Chat Completions does, with `mapping_unsupported`; see `@lugos/provider-http` for the remedy).
- **The core checks syntax only:** a non-empty list, a media type of the part's kind, padded base64 `data` with no `data:` prefix, exactly one of `data` and `url`, a non-empty `filename`. It caps no size and reads no bytes: limits are the provider's (see `@lugos/provider-http`), and a size policy is yours, in your code before `run` or in a tool.
- **The input bound is an estimate with media.** Each image or file part counts `budget.mediaTokens` (default `MEDIA_TOKENS`, 2,000) instead of its base64 `data`; a URL part's own bytes still count. An image can cost more and a long PDF much more, so the bound no longer guarantees `maxInputTokens` for a request with media; the provider's reported usage stays the charge.
- **No provider file ids.** No part refers to a file stored at the provider (`file_id`): that needs an upload endpoint, which lugos does not have.
- **Older readers.** Python and Rust releases before their port of this change refuse a state or record holding a media part or tool content (it fails closed, it is not dropped), and a TypeScript release before this one is not promised to read it ([`docs/versioning.md`](https://github.com/belenos-org/lugos/blob/main/docs/versioning.md)).

## API surface

| Export | Kind | Description |
|---|---|---|
| `defineAgent(config)` | function | Validates the configuration (`LugosConfigError` for an invalid limit or `maxParallelTools`) and returns an `Agent`. No I/O, no timer. |
| `AgentConfig.tools`, `maxParallelTools` | options | The tools the model may call. The tool calls of one reply run concurrently, at most `maxParallelTools` at a time (default 4); their `tool.result` events and tool-result parts follow call order. A thrown tool, an unknown name, invalid JSON input or a failed `validate` goes back to the model as an error tool result whose output is a tool error `{ code, message }`, with code `tool_failed`, `unknown_tool` or `input_invalid`; a denied tool call gives a denied result with code `denied`. A call to one of the agent's tools that a `prepareModel` hook hid at that step never runs: it gets an error result coded `tool_not_offered`, and the run goes on. The offered names are not saved, so after a recovery from a `reply` save point every tool of the agent is accepted for that step's calls: tool selection is not an authorization boundary across a recovery, and a caller who narrows tools per tenant or by effect also denies those calls in `beforeTool`. The run ends with `max_steps` after `budget.maxSteps` steps. Tool names are unique: `defineAgent` throws `LugosConfigError` naming the tool when two tools share a name, so that a tool cannot silently replace another (for example a remote tool shadowing a local one). |
| `AgentConfig.budget` | option | `budget: { maxSteps, maxInputTokens?, maxOutputTokens?, mediaTokens? }`, where `maxSteps` is a positive integer and the token limits are non-negative integers, else `defineAgent` throws `LugosConfigError`; `mediaTokens` is what each image or file part counts in the input bound (default `MEDIA_TOKENS`, 2,000). Token limits are totals for the run, checked before each model call against the usage counted so far: the call starts only if its input bound, `requestByteLength` of its request, fits the input tokens left, and its request then carries the output tokens left as `maxOutputTokens`; otherwise the run ends with `budget` without calling the model. Each model call emits a `usage` event with the tokens counted for it. A count the provider reports is counted as reported; a count that is missing or is not a non-negative integer is replaced by its worst case (the input bound; the request's `maxOutputTokens`, or 0 when no output limit is set) and the usage is marked `estimated: true`, also for a call that fails or is aborted after it was sent. A model call whose request was never sent is not counted and emits no `usage` event: the adapter says so with `requestSent: false` on its `error` part or on the error it rejects with. The limits are only as good as the provider's counts: an under-report cannot be detected, and lugos does not cut a reply short, so a reply that reports more output tokens than its request's `maxOutputTokens` is counted as reported and the run's total exceeds `maxOutputTokens` by that excess, visible in its `usage` event; the next model call then does not start. Tokens a model port spends on its own retries are counted only as far as it reports them. lugos computes no money: prices, cost caps and quotas are the caller's policy, applied by a `beforeModel` hook that reads `ctx.usage` (example above). |
| `AgentConfig.middleware` | option | `Middleware` hooks `beforeModel(ctx)`, `afterModel(ctx, reply)`, `beforeTool(ctx, call)` and `afterTool(ctx, call, result)`, where `ctx` is a `StepContext { runId, step, messages, usage, context }`; `usage` is the run's usage so far, the sum of its `usage` events, including those before a resume, so `afterModel` sees the reply's own usage. Each returns a `Decision`, possibly as a promise: `proceed`, `deny { reason }`, `guide { feedback }` or `interrupt { reason }`. Hooks run in declaration order; the first decision other than `proceed` stops the chain and emits a `decision` event. `beforeModel`: `deny` ends the run with `denied` without a model call, `guide` adds the feedback as a user message before the model call, and `interrupt` pauses the run before the model call. `afterModel`: `deny` ends the run with `denied`, `guide` discards the reply (it is still charged), adds the feedback and starts a new step. `beforeTool`: the tool does not run, and a denied result (`deny`) or the feedback (`guide`) goes back to the model; `interrupt` asks for approval of the tool call. `afterTool`: the result is replaced by a denied result or by the feedback. An `interrupt` from `afterModel` or `afterTool` ends the run with `run.error` carrying `{ name: 'LugosConfigError', code: 'config_invalid' }`, and a hook that throws or rejects ends it with `run.error` carrying the thrown error; `result` resolves in both cases. |
| `AgentConfig.authorize`, `authorizeTimeoutMs` | options | `authorize(request, { context, signal })` is asked before each tool call start that an approval allows: at the resume, and at each recovery after it. The `AuthorizeRequest` holds `{ runId, callId, name, input, effect, idempotencyKey, approval }`, `input` validated and edited if a human edited it. `proceed` starts the call. `deny` stops it: the model reads `denied` with the reason, or `tool_outcome_unknown` when the call may have run, and a `decision` event names the hook `authorize` and the `requestId`; the approval stays approved. A throw, no answer within `authorizeTimeoutMs`, or any other answer **holds** the call: the other calls settle, and the run ends `interrupted` with the same request and `held: n`, which the same answer resumes later. A journaled outcome is used without asking. `beforeTool` decides the starts that no human approved, and is not asked again about an approved one; it uses the same words for the model. `authorizeTimeoutMs` is required with `authorize` (1 to 2147483647) and must be shorter than the lease, which is not renewed meanwhile. |
| `ToolContext.approval` | value | The approval that allowed this start: `CallApproval { requestId, approver?, authorization?, parties? }`. `approver` and `authorization` come from the answer, `parties` from the save port (`SavePort.parties`). They are references, never tokens: a tool exchanges one for a fresh credential. Absent when no approval was needed. |
| `Middleware.prepareModel` | hook | `prepareModel(ctx, request)` rewrites the `messages` and `tools` of the next model request (`PreparedRequest`), possibly as a promise; `ctx` is a `PrepareContext`, a `StepContext` whose `step` is the step about to start, plus the run's `signal`, so that a summarizer or a retriever it calls stops with the run. It runs after `beforeModel` proceeds or guides (its feedback is already in the messages), and before the model call and its `step.started` event. The hooks of every middleware that implements it form a pipeline in declaration order: each receives the previous one's request, the first the planned one; it makes no decision and emits no `decision` event. Before the pipeline, the run ends with `budget` when no output token or no input token is left, so no hook runs for a model call that cannot happen; after it, the input bound and the output allowance are computed on the prepared request, which ends the run with `budget` when it does not fit. The core then checks the request: its `messages` and `tools` are arrays (a JavaScript hook may return another shape), its system messages, with their indexes, are unchanged, and each tool is one of the agent's specs, unedited (tools may be hidden and reordered); otherwise the run ends with `run.error` coded `request_invalid`, naming the check, before `step.started` and with no model call charged. A missing end tool or chosen tool is left to the provider. `toolChoice`, the response format, `maxOutputTokens` and the model stay the core's. The prepared request is a view: the transcript, the run state, the save points, the conversation store, the events and `RunResult` keep the untransformed one, and a resume or a recovery runs the pipeline again. Recovery from a `model` save point charges the untransformed request's input bound and the output tokens left, without the fit test. A hook that throws ends the run with `run.error` carrying its error, and an abort ends it `aborted`, before `step.started` and with no model call charged. Usage spent inside a hook is not charged to the run. |
| `Tool.needsApproval`, `RunOptions.resume`, `approvals` | options | A tool call whose `needsApproval` is `true`, or whose predicate holds for the validated input, does not run: the other tool calls of the reply run first, then the run emits one `interrupt { request, state }` per `ApprovalRequest { requestId, reason, call?, effect?, elicitation?, carry?, outcomeUnknown?, held? }` (`outcomeUnknown` under `RunOptions.durable`; `held` counts the resumes at which `authorize` gave no decision about this answered request) and ends with `interrupted` (`result.state` holds the state). The state is a versioned, JSON-safe `SerializedRunState { version: 1, runId, agent, messages, step, usage, pendingToolCalls, toolResults, approvals, endOutput?, conversation?, saved? }`, where `saved: { point }` marks a checkpoint of a durable run (`RunOptions.durable`). `agent.run(undefined, { resume: state, approvals: { [requestId]: answer } })` resumes it in any process, on any agent with the same tools, where an `ApprovalAnswer` is `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`. `run.started` carries the original `runId`; an approved tool call runs; a denied one goes back to the model as a denied result `{ code: 'denied', message }`, whose message is the `reason` or a default text. An approved answer with `input` runs the tool with that edited input, validated again (an invalid edit gives an `input_invalid` error result, and `beforeTool` does not run again); the model's original tool call stays in the transcript, and a value result goes back as `{ editedInput, output }`. A request about a tool call, from `needsApproval` or a `beforeTool` interrupt, carries the tool's `effect`; a request from `beforeModel` has no tool call and no effect. For a request without a tool call (from `beforeModel`), approved calls the model and denied ends the run with `denied`. Request ids come from `ids`. The resumed execution enforces `maxSteps` and the token limits from the steps and usage the state carries, and hooks see that usage, so interrupting cannot bypass a limit or a caller's quota; each execution's `result` folds its own events. A resume without an answer to every request, with an input, or with another state version throws `LugosConfigError`. **Stored run state is sensitive**: a request's `carry` (see `toolElicitation`) is server state, such as an MCP `requestState` that may act as a short-lived credential, and it is kept verbatim in the state, at rest in every store of run state (an `ApprovalStore`'s `saveRun`, a `RunStore`). Protect those stores, and never send a raw `AgentEvent` stream to a client: its `interrupt` events hold the whole state. |
| `Tool.elicitation`, `ToolContext.answer` | options | A tool with `elicitation(input)` asks the user a question instead of acting at once: once its input is validated and `beforeTool` let it through (`deny` or `guide` still apply), its call always interrupts, whatever `needsApproval` says, with an `ApprovalRequest` whose `elicitation` is the `Elicitation { message, requestedSchema }` the tool returned (MCP's field names; lugos does not read `requestedSchema`) and whose `effect` is the tool's; `execute` does not run. Resume it with `{ answer: 'approved', content }`: the tool then runs once with `ctx.answer` equal to `content`, and its value is the result the model receives. `ctx.answer` exists only on that resumed call, so the model's input can never supply it. `{ answer: 'denied', action: 'decline' \| 'cancel', reason? }` gives the model the usual denied result. An elicitation answered with `input`, or approved without `content`, and any other request answered with `content` or `action`, throws `LugosConfigError`. Checking `content` against `requestedSchema` is the tool's job (`askTool` in `@lugos/hitl` does it). |
| `toolElicitation(elicitation, carry?)`, `isToolElicitation(value)`, `ToolElicitation`, `ToolContext.carry` | functions, type | A **returned ask**: a tool asks the user from inside `execute` by returning `toolElicitation(elicitation, carry?)`, for example when a remote service asks a question mid-call. The call then interrupts like a static elicitation: an `ApprovalRequest` with the `elicitation`, the tool call, the tool's `effect` and the opaque JSON `carry` when one was given; `afterTool` is not consulted for the ask, and no promise is kept across the interrupt. Its `reason` is `<tool> needs an answer`, or `<tool> needs another answer` when the tool also has an `elicitation`, so that the two differ. Resumed with `{ answer: 'approved', content }`, the same tool call runs again, with the same `callId` and `idempotencyKey`, `ctx.answer` equal to `content` and `ctx.carry` equal to the request's `carry`; it may return its value or ask again (`ctx.answer` holds only the latest answer, so keep earlier ones in the `carry`). Denied by a human, the model gets the usual denied result and `execute` does not run again: the tool had stopped to ask. Refused by `authorize`, the model gets `tool_outcome_unknown`, unless the tool's effect is `read`: the call had begun. Under `RunOptions.durable`, an approved elicitation request, static or returned, allows one attempt like an approved unknown outcome: the call's next `begin` carries the request id as `attempt`, so each round of an ask runs once per human answer, an ask produces no `settle`, and a crash during the re-run raises an unknown-outcome request. Approved, that request runs the tool again without `answer` and `carry`: the tool starts over. `ToolElicitation` carries a private brand like `ToolError`: a plain object with the same keys is a value, and `isToolElicitation(value)` is true only for a value `toolElicitation` made. |
| `RunOptions.model` | option | A `ModelPort` that replaces the agent's model for that run only, for example one built with a user's own key, so the credential stays in the caller's closure and never reaches events, results or the serialized state. It must have the same `id` as the agent's model, so a caller's policy keyed by model id still applies; another `id` throws `LugosConfigError`. A resumed run uses the agent's model unless `model` is given again. |
| `RunOptions.conversation` | option | `{ store, id?, last? }`: the run belongs to conversation `id` of a `ConversationStore`, an adapter the application supplies. A new run needs a non-empty `id`, and `last` must be a positive integer (else `LugosConfigError`, with no store call). After `run.started` and before the first step, it loads the last `last` exchanges (default 10) and sends each as a `user` message with the exchange's input and an `assistant` message with its output (a string as is, any other value as its JSON text), after the system message and before the new input: the only history that reaches the model comes from the store. A run that ends with `end` appends one `ConversationExchange { runId, input, output }`: the output is the text, the end tool's value with `endOn`, or with `output` the parsed JSON answer before any transform the schema applies. The append is the run's commit point: `run.finished { stopReason: 'end' }` comes only after the store accepted it; an abort that fires before the append starts ends the run with `aborted` and stores nothing, and once it has started only the store's answer decides. A store that rejects a load or an append ends the run with `run.error` code `conversation_failed`, before any model call or instead of `run.finished`. Runs that end otherwise append nothing. A resume never loads: it takes `conversation: { store }` and appends under the id its state carries (`SerializedRunState.conversation`); resuming a conversation run without `conversation` or with another `id` throws `LugosConfigError`, and a run without a conversation ignores the store. Derive the `id` from your authenticated user and the thread, for example `JSON.stringify([user, threadId])`, never from a client-chosen id alone. |
| `RunOptions.durable` | option | A `SavePort` makes the run **durable**: at each save point the run hands the port a `Save` and waits for its answer before going on, with at most one save in flight. The points are `created` (a new run, before `run.started` is emitted), `model` (before each model call), `reply` (once a reply is kept, before its text and tool calls), `begin` and `settle` (around each `write` or `external` tool call), `interrupt` (before the `interrupt` events) and `end` (with the `RunEnd`, before the terminal event, whatever the stop reason). `created`, `model` and `reply` carry a **checkpoint**, a `SerializedRunState` with `saved: { point }`. A save answered `lost` ends the run with `run.error` code `lease_lost` (another execution holds the run), and a save that rejects or throws ends it with code `run_store_failed` and the error's message; `run.started` still comes first, and nothing is saved afterwards. A save is never abortable, so a hung store blocks an abort; aborting a durable run saves its `end` and ends it for good, so a graceful shutdown must not abort it. Resuming a checkpoint without `durable` throws `LugosConfigError`; with it the run **recovers**: from `created` it starts its first step; from `model` the lost model call is charged its worst case, marked `estimated`, and is not counted as a step, so a crash during a model call costs one more model call; from `reply` it makes no model call, re-emits held text as one `text.delta` with a new `messageId` (live text is not re-emitted) and goes on with the reply's tool calls. The **journal** (`SavePort.journal`, `JournalEntry { key, attempt?, outcome? }`) records the tool calls by idempotency key: `begin` before `execute` runs, `settle` with the outcome before the call settles (an input refused by validation is not journaled). A tool call whose key has an outcome in the journal is never executed or asked about again: its journaled outcome is its result, and `afterTool` still sees it. A begun entry without an outcome is an **unknown outcome**: an `idempotent` tool runs again with the same key; any other interrupts the run with an `ApprovalRequest` whose `outcomeUnknown` is `{ key }`. Approved, it runs once more with the same key (one approval allows one attempt, and `begin` carries the request id as `attempt`); denied, the model gets the error result `tool_outcome_unknown` with the reason; approved with `input`, it throws `LugosConfigError`. The guarantee: `execute` of a `write` or `external` tool runs at most once per idempotency key and per human approval unless the tool is `idempotent`; `read` tools and hooks run at least once. The desk of `@lugos/hitl` implements `SavePort` over a `RunStore`; a durable run with `write` tools needs it. |
| `Tool.idempotent`, `ToolContext.idempotencyKey` | options | Every tool call gets `ctx.idempotencyKey`, `runId:step:index` (its index in the reply), stable across an interrupt, a resume and a recovery: forward it to the service, for example as an HTTP `Idempotency-Key` header. Declare `idempotent: true` only when executing the tool again with the same key has no further effect, because the tool or its service deduplicates by key: an unknown outcome then runs it again without asking a human. |
| `ToolContext.reportUsage(usage)` | option | A tool reports the usage it spent, such as a subagent's model calls, as a `Partial<Usage>`; `execute` receives the reporter, a `needsApproval` predicate does not. The reports of one tool call are summed and charged when the call settles, whatever its outcome (a value, a tool error, a returned ask or a throw): one `usage` event, after the batch's `tool.call` events and before the call's `tool.result`, or before the `interrupt` event for a returned ask, whose state then includes it. A missing count is zero, a tool's worst case, and leaves the usage exact; a count that is not a non-negative integer is dropped and the usage marked `estimated`, as for a model call; a report marked `estimated: true`, such as a child run's `RunResult.usage`, keeps the charge estimated. The usage counts toward the token limits, `RunResult.usage` and the next `StepContext.usage`. A report made after the call settled is ignored, and the usage of a call whose outcome an abort discards is lost. In a durable run the `settle` save point journals the usage with the outcome, so a recovery charges it exactly once. |
| `AgentConfig.output` | option | An `OutputSchema`: a Standard Schema that also implements Standard JSON Schema (its `draft-2020-12` output schema is used), or `{ schema, validate }`, a JSON Schema plus a Standard Schema validator. Every request then carries `responseFormat: { type: 'json', schema }`. The final answer is parsed as JSON and validated: a valid answer ends the run with `end` and `result.output` typed from the schema (`string` without `output`); invalid JSON or failed validation ends it with `run.error` carrying `code: 'output_invalid'`, without a retry. |
| `AgentConfig.toolChoice`, `endOn`, `streamText` | options | `toolChoice` (a `ToolChoice`: `'auto'`, `'none'`, `'required'` or `{ type: 'tool', name }`) is sent with every model request; it defaults to `'auto'`, or `'required'` with `endOn`. `endOn` names the **end tool**: once the reply's tool calls are settled, the value the end tool *returned* ends the run with `end` and becomes `result.output`, typed `JsonValue` (for an edited call, the tool's value for the edited input, not the `{ editedInput, output }` the model receives). An error or denied result, a value a `beforeTool` or `afterTool` hook built, or a value an `afterTool` hook did not let through is never an end value: it goes back to the model, which repairs it within `maxSteps`. With several end tool calls in one reply, the last kept one in reply order wins; a recorded end value survives an interrupt as `SerializedRunState.endOutput: { value }`, and the run ends with it once the rest of the batch is settled, whatever the approvers answered. With `endOn` the run is in **tool-only answer mode**: no `text.delta` is ever emitted (text sent along with tool calls stays in the transcript), and a complete reply without tool calls is charged, dropped and ends the run with `run.error` code `tool_call_missing`, without a retry; a caller who wants another attempt guides such a reply in an `afterModel` hook. The loop enforces this whatever the provider does with `toolChoice`, so `endOn` with `toolChoice: 'auto'` suits providers that refuse `'required'`. A core `Tool` has no output schema: give the end tool one (for example with `defineTool` from `@lugos/tools`), so that only a valid value can end the run. `defineAgent` throws `LugosConfigError` for `'required'` or a named choice without `endOn`, a named choice of another tool than the end tool, `endOn` naming an unknown tool, `endOn` with `output` or with `toolChoice: 'none'`, and `streamText: 'live'` with `endOn` (`'held'` or omitted is accepted). Without `endOn`, `streamText` is `'live'` by default: each text delta is emitted as it arrives. With `'held'`, a reply's text reaches no event until `afterModel` proceeds (or at once when no middleware implements it): the run then emits it as **one** `text.delta` with the reply's `messageId`, after the model call's `usage` event and before its first `tool.call`. A reply that `afterModel` guides or denies, an incomplete reply and an aborted model call emit no `text.delta`. |
| `Agent.run(input, options?)` | method | `input` is a `RunInput`: a text (one text part) or the parts of the user message; a faulty part throws `LugosConfigError` naming its index and rule (see [Images and files](#images-and-files)). Returns a `RunHandle<Output>`: a single-consumer `AsyncIterable<AgentEvent>` plus `result: Promise<RunResult<Output>>`. Nothing runs until it is iterated or `result` is read. Tools receive `options.context` in `ctx: { context, signal, step, callId, idempotencyKey, answer?, carry? }`. When `options.signal` fires, the model and the tools see it, and the run ends at once with `aborted`, without waiting for a tool that ignores its signal, a middleware hook or the output validator; an interrupted model call is still charged. Breaking out of the iteration before `result` is read aborts the run the same way, which closes the model stream, and `result` then ends with `aborted`; once `result` was read, breaking hands it the rest of the run. A signal aborted before the run starts gives `run.started` then `run.finished`, without a model call. A failed model call ends the run with `run.error { error: { name, message, code? } }`. A reply the model did not complete, whose `finish` part says `length`, `content-filter`, `error` or `interrupted` or which ends without a `finish` part, is charged, its text is not an answer and its tool calls do not run: the run ends with `run.error` carrying `{ name: 'LugosError', code: 'model_incomplete' }` and a message naming the finish reason. |
| `AgentConfig.name`, `instructions`, `model`, `clock`, `ids` | options | `instructions` is a static string sent as the system message. `clock` and `ids` default to the system time and random UUIDs; pass fixed ones for deterministic runs and tests. |
| `AgentEvent` | type | The 11 event types: `run.started { runId, agent, model? }` (`model` is the id of the run's `ModelPort`, the agent's or the per-run one; the core always sets it, and it is optional only for streams built outside the core), `step.started { step }`, `text.delta { messageId, delta }`, `object.delta { messageId, partial }` (declared, not emitted yet), `tool.call { call }`, `tool.result { result }`, `decision { hook, decision }`, `interrupt { request, state }`, `usage { usage }`, and the terminal `run.finished { stopReason, output? }` or `run.error { error }`. A `StopReason` is `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`. |
| `toolError(code, message)`, `isToolError(value)` | functions | What a tool returns to produce an error result `{ code, message }` without throwing, with a `ToolErrorCode`: `input_invalid`, `output_invalid`, `tool_timeout`, `tool_failed`, `unknown_tool`, `tool_not_offered`, `denied` or `tool_outcome_unknown` (a denied unknown outcome, `RunOptions.durable`). The returned `ToolError` carries a private brand: a plain object of the same shape is a value. `isToolError(value)` tells them apart: true only for a value `toolError` made. |
| `resultFromEvents(events)` | function | Folds events into a `RunResult { output?, usage, stopReason?, error?, state? }`, as `result` does. |
| `addUsage(a, b)` | function | Sums two `Usage` values, as the run does for `RunResult.usage` and `StepContext.usage`: the totals add up, a sum is `estimated` when either term is, and a detail count is summed when either side has it, the missing side counting 0, and omitted when neither has it. A detail summed over model calls of which only some report it is therefore a lower bound. |
| `requestByteLength(request, options?)` | function | The input-token bound of a model call: the UTF-8 bytes of the JSON request without its signal, where each image or file part counts `options.mediaTokens` (default `MEDIA_TOKENS`) instead of its base64 `data`, and a URL part's own bytes still count. Text stays bytes, an upper bound for byte-level tokenizers; a media part's count is an estimate. |
| `MEDIA_TOKENS` | value | 2,000: what a media part counts when the budget sets no `mediaTokens`. |
| `toolContent(content, output?)`, `isToolContent(value)`, `ToolContent` | functions, type | What a tool returns to give the model text, images or PDFs besides its JSON `output` (default `null`): the result has kind `content`, with `output` and `content`. Its parts are inline only; a `url` part, a faulty part or tool content from the end tool gives a `tool_failed` result. `ToolContent` carries a private brand like `ToolError`, and `isToolContent(value)` is true only for a value `toolContent` made. `afterTool` sees the result like any other. |
| `LugosError`, `LugosConfigError` | classes | Errors with a stable `code`. |
| `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock`, `IdGen`, `Tool`, `Middleware` | ports | Interfaces that adapters and the application implement. `ModelPort.stream(request)` always streams; the request carries its `signal`. `EmbeddingPort.embed({ values, dimensions?, signal })` and `TranscriptionPort.transcribe({ audio, mediaType, language?, signal })` return promises. |
| `randomIds` | value | The default `IdGen` of `defineAgent`: random UUIDs from `crypto.randomUUID`, the only place the core reads randomness. Adapters that need ids default to it too, and take an `IdGen` so that tests can pass fixed ones. |
| `matchesFilter(metadata, filter)` | function | The one filter predicate. A `Filter` is a list of `FilterClause`s that must all hold; a clause holds when, for each of its own keys, the metadata has that own key with a strictly equal value. A missing key never matches, not even `null`, and inherited keys such as `__proto__` never count. An empty filter or clause holds: failing closed on it is the caller's check. |
| `VectorPort` | port | A vector store adapter: `replaceDocument({ documentId, fingerprint, chunks })` replaces a document's chunks atomically, `fingerprint(documentId)`, `deleteDocument(documentId)`, and `query({ vector, topK, filter })` returns `VectorHit { id, documentId, content, metadata, similarity }`s whose metadata satisfies `filter`, higher similarity first. A chunk is a `VectorRecord { id, documentId, content, metadata, vector }`. |
| `ConversationStore` | port | Stores conversations as `ConversationExchange { runId, input, output }`s, where `input` is the run's `RunInput` (a text or its parts), the unit that keeps a loaded history starting with a user message. `load(conversationId, { last })` returns the last `last` exchanges in append order, `[]` for an unknown id; `append(conversationId, exchange)` stores the exchange whole or not at all, and stores nothing (and resolves) when the conversation already holds an exchange with the same `runId`, so that an append repeated after a crash keeps one exchange per run (a breaking rule for third-party stores); ids are isolated from one another. `memoryConversationStore` in `@lugos/testing` is an in-memory one; a durable adapter is the application's. |
| `ApprovalStore` | port | Persists approval requests and the latest state of their runs; conflicts are values. `saveRun(runId, state)` stores a new latest state with a new version, unclaimed; `loadRun(runId)` returns a `StoredRun { state, version, claimed }`; `claimRun(runId, version)` is a compare-and-set returning a `RunClaim` (`ok`, `conflict` or `missing`). `put(record)` never overwrites an existing `requestId` (`conflict`); `answer(requestId, version, update)` is a compare-and-set that increments `version` (`ok`, `conflict` with the stored record, or `missing`); `get`, `pendingFor({ assignee? })` (stored `pending` records by `createdAt`) and `forRun(runId)` read. An `ApprovalRecord` holds `requestId`, `runId`, `callId?`, `toolName?`, `input?`, `effect?` (absent for a middleware interrupt), `assignees`, `createdAt`, `expiresAt`, `status` (`pending`, then exactly one of `approved`, `edited`, `denied` or `expired`), `answeredBy?`, `answeredAt?`, `reason?` (the answer's reason), `requestReason?` (the request's own reason), `editedInput?`, and for an elicitation `elicitation?`, `content?` and `action?` (`accept`, `decline` or `cancel`, MCP's action), for an unknown outcome `outcomeUnknown? { key }`, and `version`. An `ApprovalUpdate` writes `status` and any of `answeredBy`, `answeredAt`, `reason`, `editedInput`, `content` and `action`. |
| `RunStore` | port | Keeps one `RunRecord { runId, state, status, end?, version, lease?, journal }` per run; conflicts and lost leases are values, and the store never reads a clock. `create(record)` writes nothing and gives `conflict` when the run id exists; `load(runId)`; `acquire(runId, version, lease, now)` succeeds only when `version` is current, the record is not `ended` and its lease is absent or expired at `now`, then increments `version` (the fencing token), sets the lease and the status `running`; `write(runId, lease, update)` applies a `RunWrite { state?, status?, end?, entry?, expiresAt }` only under the lease's owner at the current version, else gives `lost`, and never changes `version`. Distinct journal entries written concurrently both persist; an `ended` record never changes. `memoryRunStore()` in `@lugos/hitl` is an in-memory one; a durable adapter is the application's. |
| `SavePort` | port | `{ journal, parties?, save(save) }`: what a durable run's shell calls at its save points (`RunOptions.durable`). `parties` is the stored `RunParties` of the run, handed to `authorize` and to the tool. `save` answers `ok` or `lost` and never throws; a misused port answers `lost`. |
| `Agent`, `AgentConfig`, `RunOptions`, `RunHandle`, `RunResult`, `OutputSchema`, `StepContext`, `PrepareContext`, `PreparedRequest`, `ToolContext`, `Effect` | types | The agent, its configuration and run options, the run handle and result, and what hooks and tools receive. `Effect` is `read`, `write` or `external`. |
| `ApprovalPredicate`, `CheckpointPoint`, `ToolOutcome` | types | Named in public signatures: the shape of `Tool.needsApproval` as a predicate, the save point a `SerializedRunState` or a `Save` command records (`created`, `model` or `reply`), and how one tool call ended (validation, then execution), as a settled `JournalEntry` records it; tool content is the outcome `attached`, with its `value` and `content`. |
| `ModelRequest`, `ModelStreamPart`, `FinishReason`, `ResponseFormat`, `ToolChoice`, `ToolSpec`, `EmbeddingRequest`, `EmbeddingResponse`, `TranscriptionRequest`, `TranscriptionResponse`, `TranscriptionSegment` | types | What the ports exchange. A completed model stream ends with exactly one `finish` or `error` part; an `error` part may carry `requestSent: false`. |
| `Message`, `SystemMessage`, `UserMessage`, `AssistantMessage`, `ToolMessage`, `TextPart`, `ToolCallPart`, `ToolResultPart`, `ToolCall`, `ToolResult` | types | The conversation. User input and tool results travel only in `user` and `tool` messages, never in the system message. A `ToolResult` has kind `value`, `error`, `denied` or `content` (tool content, with its `content` parts). |
| `ContentPart`, `ImagePart`, `FilePart`, `RunInput` | types | A user message's parts: a `TextPart`, an `ImagePart` (`image/png`, `image/jpeg`, `image/gif` or `image/webp`) or a `FilePart` (`application/pdf`, optional `filename`), each media part with base64 `data` or a `url`. A media part has no `text`, so reading `part.text` on it gives `undefined`. `RunInput` is `string \| readonly ContentPart[]`. Assistant and system messages stay text. |
| `ProviderDataPart` | type | *Provider data* `{ type: 'provider-data', source, data }`: state a model returned that the next model call must send back unchanged, such as thinking blocks and their signatures or encrypted reasoning items. A model adapter streams it as a `ModelStreamPart`, with `source` naming its wire format and provider (for example `messages/p`), and sends back only the parts of its own `source`. The core never reads `data`; it checks only that `data` is JSON (otherwise the model call is charged and the run ends with `run.error` code `provider_data_invalid`), keeps the parts in arrival order first in the `AssistantMessage`, before its text and tool calls, and keeps them in the run's history and serialized state, so a resume sends them back. The conversation store does not keep them, and no event carries them, except the serialized state of `interrupt` (and `RunResult.state`). **Privacy:** hooks see them, in `afterModel`'s `reply` and in every hook's `ctx.messages`; thinking may repeat what the user wrote, so a hook that logs messages logs it too. |
| `Decision`, `HookName`, `ApprovalRequest`, `Approvals`, `ApprovalAnswer`, `PartyRef`, `RunParties`, `AuthorizationRef`, `CallApproval`, `Authorize`, `AuthorizeRequest`, `Elicitation`, `ToolError`, `ToolErrorCode`, `SerializedRunState`, `StopReason`, `SerializableError` | types | Middleware decisions, approvals and the resumable state. |
| `Save`, `JournalEntry`, `RunEnd`, `RunRecord`, `RunWrite`, `Lease` | types | What a durable run saves and a run store keeps. A `Save` is a checkpoint or `interrupt` `{ point, state }`, a journal entry `{ point: 'begin' \| 'settle', entry }` or the `end` `{ point, state, end }`; a `RunEnd` is `{ stopReason, output? }` or `{ error }`; a `Lease { owner, version, expiresAt }` has expired once `expiresAt ≤ now`. |
| `Filter`, `FilterClause`, `VectorRecord`, `VectorHit`, `ApprovalRecord`, `ApprovalStatus`, `ApprovalUpdate`, `ApprovalWrite`, `StoredRun`, `RunClaim` | types | What the vector and approval ports exchange. |
| `Budget`, `Usage`, `ReportedUsage`, `JsonValue`, `JsonSchema` | types | Limits, token counts and JSON data. `Usage { inputTokens, outputTokens, cachedInputTokens?, cacheWriteInputTokens?, reasoningTokens?, estimated? }`: the three optional **usage details** are subsets of the totals (input tokens read from and written to the provider's prompt cache, output tokens spent on reasoning). An adapter sets a detail only when its wire reports it: absent means unknown, 0 means zero. The loop copies a reported detail that is a non-negative integer and drops any other; a detail is never estimated and never sets `estimated`. Budgets read only the totals. `ReportedUsage` is `Partial<Omit<Usage, 'estimated'>>`, what a `finish` part carries. |

## Non-goals

- No tool-definition helpers or schema conversion: they arrive with `@lugos/tools` (M2). A `Tool` here is a plain object with a JSON Schema.
- No retries of model calls: retries belong in provider adapters.

- No `node:*` imports and no runtime-specific globals. Runtime-specific code belongs in adapters.
- No default provider, no default model and no network call of its own.
- No telemetry.
- No business rules: lugos provides mechanisms, and applications decide policies.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
