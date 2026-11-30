# @lugos/core

> **Status: pre-alpha, not published.** Milestones M1 and M2: a run streams text, runs the tool loop, enforces its step and token limits, honours cancellation, applies middleware decisions, pauses for approvals and resumes, and validates structured output; M2 adds the vector and approval ports, coded tool errors and per-run models; M3 adds the tool's effect to approval requests and the request's reason to approval records.

## Purpose

`@lugos/core` holds agents, the tool loop, budgets, cancellation, middleware decisions and the typed event stream. It depends only on interfaces it owns (ports) and uses only Web-standard APIs, so it runs on Bun, Node and any other Web-standard runtime. Every model, store and service is an adapter that the application constructs and passes in.

## Install

Not published yet. Once it is published:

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

## API surface

| Export | Kind | Description |
|---|---|---|
| `defineAgent(config)` | function | Validates the configuration (`LugosConfigError` for an invalid limit or `maxParallelTools`) and returns an `Agent`. No I/O, no timer. |
| `AgentConfig.tools`, `maxParallelTools` | options | The tools the model may call. The tool calls of one reply run concurrently, at most `maxParallelTools` at a time (default 4); their `tool.result` events and tool-result parts follow call order. A thrown tool, an unknown name, invalid JSON input or a failed `validate` goes back to the model as an error tool result whose output is a tool error `{ code, message }`, with code `tool_failed`, `unknown_tool` or `input_invalid`; a denied tool call gives a denied result with code `denied`. The run ends with `max_steps` after `budget.maxSteps` steps. |
| `AgentConfig.budget` | option | `budget: { maxSteps, maxInputTokens?, maxOutputTokens? }`, where `maxSteps` is a positive integer and the token limits are non-negative integers, else `defineAgent` throws `LugosConfigError`. Token limits are totals for the run, checked before each model call against the usage counted so far: the call starts only if its input bound, `requestByteLength` of its request, fits the input tokens left, and its request then carries the output tokens left as `maxOutputTokens`; otherwise the run ends with `budget` without calling the model. Each model call emits a `usage` event with the tokens counted for it. A count the provider reports is counted as reported; a count that is missing or is not a non-negative integer is replaced by its worst case (the input bound; the request's `maxOutputTokens`, or 0 when no output limit is set) and the usage is marked `estimated: true`, also for a call that fails or is aborted after it was sent. A model call whose request was never sent is not counted and emits no `usage` event: the adapter says so with `requestSent: false` on its `error` part or on the error it rejects with. The limits are only as good as the provider's counts: an under-report cannot be detected, and lugos does not cut a reply short, so a reply that reports more output tokens than its request's `maxOutputTokens` is counted as reported and the run's total exceeds `maxOutputTokens` by that excess, visible in its `usage` event; the next model call then does not start. Tokens a model port spends on its own retries are counted only as far as it reports them. lugos computes no money: prices, cost caps and quotas are the caller's policy, applied by a `beforeModel` hook that reads `ctx.usage` (example above). |
| `AgentConfig.middleware` | option | `Middleware` hooks `beforeModel(ctx)`, `afterModel(ctx, reply)`, `beforeTool(ctx, call)` and `afterTool(ctx, call, result)`, where `ctx` is a `StepContext { runId, step, messages, usage, context }`; `usage` is the run's usage so far, the sum of its `usage` events, including those before a resume, so `afterModel` sees the reply's own usage. Each returns a `Decision`, possibly as a promise: `proceed`, `deny { reason }`, `guide { feedback }` or `interrupt { reason }`. Hooks run in declaration order; the first decision other than `proceed` stops the chain and emits a `decision` event. `beforeModel`: `deny` ends the run with `denied` without a model call, `guide` adds the feedback as a user message before the model call, and `interrupt` pauses the run before the model call. `afterModel`: `deny` ends the run with `denied`, `guide` discards the reply (it is still charged), adds the feedback and starts a new step. `beforeTool`: the tool does not run, and a denied result (`deny`) or the feedback (`guide`) goes back to the model; `interrupt` asks for approval of the tool call. `afterTool`: the result is replaced by a denied result or by the feedback. An `interrupt` from `afterModel` or `afterTool` ends the run with `run.error` carrying `{ name: 'LugosConfigError', code: 'config_invalid' }`, and a hook that throws or rejects ends it with `run.error` carrying the thrown error; `result` resolves in both cases. |
| `Tool.needsApproval`, `RunOptions.resume`, `approvals` | options | A tool call whose `needsApproval` is `true`, or whose predicate holds for the validated input, does not run: the other tool calls of the reply run first, then the run emits one `interrupt { request, state }` per `ApprovalRequest { requestId, reason, call?, effect? }` and ends with `interrupted` (`result.state` holds the state). The state is a versioned, JSON-safe `SerializedRunState { version: 1, runId, agent, messages, step, usage, pendingToolCalls, toolResults, approvals, endOutput?, conversation? }`. `agent.run(undefined, { resume: state, approvals: { [requestId]: answer } })` resumes it in any process, on any agent with the same tools, where an `ApprovalAnswer` is `{ answer: 'approved', input? }` or `{ answer: 'denied', reason? }`. `run.started` carries the original `runId`; an approved tool call runs; a denied one goes back to the model as a denied result `{ code: 'denied', message }`, whose message is the `reason` or a default text. An approved answer with `input` runs the tool with that edited input, validated again (an invalid edit gives an `input_invalid` error result, and `beforeTool` does not run again); the model's original tool call stays in the transcript, and a value result goes back as `{ editedInput, output }`. A request about a tool call, from `needsApproval` or a `beforeTool` interrupt, carries the tool's `effect`; a request from `beforeModel` has no tool call and no effect. For a request without a tool call (from `beforeModel`), approved calls the model and denied ends the run with `denied`. Request ids come from `ids`. The resumed execution enforces `maxSteps` and the token limits from the steps and usage the state carries, and hooks see that usage, so interrupting cannot bypass a limit or a caller's quota; each execution's `result` folds its own events. A resume without an answer to every request, with an input, or with another state version throws `LugosConfigError`. |
| `Tool.elicitation`, `ToolContext.answer` | options | A tool with `elicitation(input)` asks the user a question instead of acting at once: once its input is validated and `beforeTool` let it through (`deny` or `guide` still apply), its call always interrupts, whatever `needsApproval` says, with an `ApprovalRequest` whose `elicitation` is the `Elicitation { message, requestedSchema }` the tool returned (MCP's field names; lugos does not read `requestedSchema`) and whose `effect` is the tool's; `execute` does not run. Resume it with `{ answer: 'approved', content }`: the tool then runs once with `ctx.answer` equal to `content`, and its value is the result the model receives. `ctx.answer` exists only on that resumed call, so the model's input can never supply it. `{ answer: 'denied', action: 'decline' \| 'cancel', reason? }` gives the model the usual denied result. An elicitation answered with `input`, or approved without `content`, and any other request answered with `content` or `action`, throws `LugosConfigError`. Checking `content` against `requestedSchema` is the tool's job (`askTool` in `@lugos/hitl` does it). |
| `RunOptions.model` | option | A `ModelPort` that replaces the agent's model for that run only, for example one built with a user's own key, so the credential stays in the caller's closure and never reaches events, results or the serialized state. It must have the same `id` as the agent's model, so a caller's policy keyed by model id still applies; another `id` throws `LugosConfigError`. A resumed run uses the agent's model unless `model` is given again. |
| `RunOptions.conversation` | option | `{ store, id?, last? }`: the run belongs to conversation `id` of a `ConversationStore`, an adapter the application supplies. A new run needs a non-empty `id`, and `last` must be a positive integer (else `LugosConfigError`, with no store call). After `run.started` and before the first step, it loads the last `last` exchanges (default 10) and sends each as a `user` message with the exchange's input and an `assistant` message with its output (a string as is, any other value as its JSON text), after the system message and before the new input: the only history that reaches the model comes from the store. A run that ends with `end` appends one `ConversationExchange { runId, input, output }`: the output is the text, the end tool's value with `endOn`, or with `output` the parsed JSON answer before any transform the schema applies. The append is the run's commit point: `run.finished { stopReason: 'end' }` comes only after the store accepted it; an abort that fires before the append starts ends the run with `aborted` and stores nothing, and once it has started only the store's answer decides. A store that rejects a load or an append ends the run with `run.error` code `conversation_failed`, before any model call or instead of `run.finished`. Runs that end otherwise append nothing. A resume never loads: it takes `conversation: { store }` and appends under the id its state carries (`SerializedRunState.conversation`); resuming a conversation run without `conversation` or with another `id` throws `LugosConfigError`, and a run without a conversation ignores the store. Derive the `id` from your authenticated user and the thread, for example `JSON.stringify([user, threadId])`, never from a client-chosen id alone. |
| `AgentConfig.output` | option | An `OutputSchema`: a Standard Schema that also implements Standard JSON Schema (its `draft-2020-12` output schema is used), or `{ schema, validate }`, a JSON Schema plus a Standard Schema validator. Every request then carries `responseFormat: { type: 'json', schema }`. The final answer is parsed as JSON and validated: a valid answer ends the run with `end` and `result.output` typed from the schema (`string` without `output`); invalid JSON or failed validation ends it with `run.error` carrying `code: 'output_invalid'`, without a retry. |
| `AgentConfig.toolChoice`, `endOn`, `streamText` | options | `toolChoice` (a `ToolChoice`: `'auto'`, `'none'`, `'required'` or `{ type: 'tool', name }`) is sent with every model request; it defaults to `'auto'`, or `'required'` with `endOn`. `endOn` names the **end tool**: once the reply's tool calls are settled, the value the end tool *returned* ends the run with `end` and becomes `result.output`, typed `JsonValue` (for an edited call, the tool's value for the edited input, not the `{ editedInput, output }` the model receives). An error or denied result, a value a `beforeTool` or `afterTool` hook built, or a value an `afterTool` hook did not let through is never an end value: it goes back to the model, which repairs it within `maxSteps`. With several end tool calls in one reply, the last kept one in reply order wins; a recorded end value survives an interrupt as `SerializedRunState.endOutput: { value }`, and the run ends with it once the rest of the batch is settled, whatever the approvers answered. With `endOn` the run is in **tool-only answer mode**: no `text.delta` is ever emitted (text sent along with tool calls stays in the transcript), and a complete reply without tool calls is charged, dropped and ends the run with `run.error` code `tool_call_missing`, without a retry; a caller who wants another attempt guides such a reply in an `afterModel` hook. The loop enforces this whatever the provider does with `toolChoice`, so `endOn` with `toolChoice: 'auto'` suits providers that refuse `'required'`. A core `Tool` has no output schema: give the end tool one (for example with `defineTool` from `@lugos/tools`), so that only a valid value can end the run. `defineAgent` throws `LugosConfigError` for `'required'` or a named choice without `endOn`, a named choice of another tool than the end tool, `endOn` naming an unknown tool, `endOn` with `output` or with `toolChoice: 'none'`, and `streamText: 'live'` with `endOn` (`'held'` or omitted is accepted). Without `endOn`, `streamText` is `'live'` by default: each text delta is emitted as it arrives. With `'held'`, a reply's text reaches no event until `afterModel` proceeds (or at once when no middleware implements it): the run then emits it as **one** `text.delta` with the reply's `messageId`, after the model call's `usage` event and before its first `tool.call`. A reply that `afterModel` guides or denies, an incomplete reply and an aborted model call emit no `text.delta`. |
| `Agent.run(input, options?)` | method | Returns a `RunHandle<Output>`: a single-consumer `AsyncIterable<AgentEvent>` plus `result: Promise<RunResult<Output>>`. Nothing runs until it is iterated or `result` is read. Tools receive `options.context` in `ctx: { context, signal, step, callId }`. When `options.signal` fires, the model and the tools see it, and the run ends at once with `aborted`, without waiting for a tool that ignores its signal, a middleware hook or the output validator; an interrupted model call is still charged. Breaking out of the iteration before `result` is read aborts the run the same way, which closes the model stream, and `result` then ends with `aborted`; once `result` was read, breaking hands it the rest of the run. A signal aborted before the run starts gives `run.started` then `run.finished`, without a model call. A failed model call ends the run with `run.error { error: { name, message, code? } }`. A reply the model did not complete, whose `finish` part says `length`, `content-filter`, `error` or `interrupted` or which ends without a `finish` part, is charged, its text is not an answer and its tool calls do not run: the run ends with `run.error` carrying `{ name: 'LugosError', code: 'model_incomplete' }` and a message naming the finish reason. |
| `AgentConfig.name`, `instructions`, `model`, `clock`, `ids` | options | `instructions` is a static string sent as the system message. `clock` and `ids` default to the system time and random UUIDs; pass fixed ones for deterministic runs and tests. |
| `AgentEvent` | type | The 11 event types: `run.started { runId, agent }`, `step.started { step }`, `text.delta { messageId, delta }`, `object.delta { messageId, partial }` (declared, not emitted yet), `tool.call { call }`, `tool.result { result }`, `decision { hook, decision }`, `interrupt { request, state }`, `usage { usage }`, and the terminal `run.finished { stopReason, output? }` or `run.error { error }`. A `StopReason` is `end`, `max_steps`, `budget`, `aborted`, `interrupted` or `denied`. |
| `toolError(code, message)`, `isToolError(value)` | functions | What a tool returns to produce an error result `{ code, message }` without throwing, with a `ToolErrorCode`: `input_invalid`, `output_invalid`, `tool_timeout`, `tool_failed`, `unknown_tool` or `denied`. The returned `ToolError` carries a private brand: a plain object of the same shape is a value. `isToolError(value)` tells them apart: true only for a value `toolError` made. |
| `resultFromEvents(events)` | function | Folds events into a `RunResult { output?, usage, stopReason?, error?, state? }`, as `result` does. |
| `requestByteLength(request)` | function | UTF-8 bytes of the JSON request without its signal: the input-token upper bound of a model call. |
| `LugosError`, `LugosConfigError` | classes | Errors with a stable `code`. |
| `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock`, `IdGen`, `Tool`, `Middleware` | ports | Interfaces that adapters and the application implement. `ModelPort.stream(request)` always streams; the request carries its `signal`. `EmbeddingPort.embed({ values, dimensions?, signal })` and `TranscriptionPort.transcribe({ audio, mediaType, language?, signal })` return promises. |
| `matchesFilter(metadata, filter)` | function | The one filter predicate. A `Filter` is a list of `FilterClause`s that must all hold; a clause holds when, for each of its own keys, the metadata has that own key with a strictly equal value. A missing key never matches, not even `null`, and inherited keys such as `__proto__` never count. An empty filter or clause holds: failing closed on it is the caller's check. |
| `VectorPort` | port | A vector store adapter: `replaceDocument({ documentId, fingerprint, chunks })` replaces a document's chunks atomically, `fingerprint(documentId)`, `deleteDocument(documentId)`, and `query({ vector, topK, filter })` returns `VectorHit { id, documentId, content, metadata, similarity }`s whose metadata satisfies `filter`, higher similarity first. A chunk is a `VectorRecord { id, documentId, content, metadata, vector }`. |
| `ConversationStore` | port | Stores conversations as `ConversationExchange { runId, input, output }`s, the unit that keeps a loaded history starting with a user message. `load(conversationId, { last })` returns the last `last` exchanges in append order, `[]` for an unknown id; `append(conversationId, exchange)` stores the exchange whole or not at all; ids are isolated from one another. `memoryConversationStore` in `@lugos/testing` is an in-memory one; a durable adapter is the application's. |
| `ApprovalStore` | port | Persists approval requests and the latest state of their runs; conflicts are values. `saveRun(runId, state)` stores a new latest state with a new version, unclaimed; `loadRun(runId)` returns a `StoredRun { state, version, claimed }`; `claimRun(runId, version)` is a compare-and-set returning a `RunClaim` (`ok`, `conflict` or `missing`). `put(record)` never overwrites an existing `requestId` (`conflict`); `answer(requestId, version, update)` is a compare-and-set that increments `version` (`ok`, `conflict` with the stored record, or `missing`); `get`, `pendingFor({ assignee? })` (stored `pending` records by `createdAt`) and `forRun(runId)` read. An `ApprovalRecord` holds `requestId`, `runId`, `callId?`, `toolName?`, `input?`, `effect?` (absent for a middleware interrupt), `assignees`, `createdAt`, `expiresAt`, `status` (`pending`, then exactly one of `approved`, `edited`, `denied` or `expired`), `answeredBy?`, `answeredAt?`, `reason?` (the answer's reason), `requestReason?` (the request's own reason), `editedInput?`, and for an elicitation `elicitation?`, `content?` and `action?` (`accept`, `decline` or `cancel`, MCP's action), and `version`. An `ApprovalUpdate` writes `status` and any of `answeredBy`, `answeredAt`, `reason`, `editedInput`, `content` and `action`. |
| `Agent`, `AgentConfig`, `RunOptions`, `RunHandle`, `RunResult`, `OutputSchema`, `StepContext`, `ToolContext`, `Effect` | types | The agent, its configuration and run options, the run handle and result, and what hooks and tools receive. `Effect` is `read`, `write` or `external`. |
| `ModelRequest`, `ModelStreamPart`, `FinishReason`, `ResponseFormat`, `ToolChoice`, `ToolSpec`, `EmbeddingRequest`, `EmbeddingResponse`, `TranscriptionRequest`, `TranscriptionResponse`, `TranscriptionSegment` | types | What the ports exchange. A completed model stream ends with exactly one `finish` or `error` part; an `error` part may carry `requestSent: false`. |
| `Message`, `SystemMessage`, `UserMessage`, `AssistantMessage`, `ToolMessage`, `TextPart`, `ToolCallPart`, `ToolResultPart`, `ToolCall`, `ToolResult` | types | The conversation. User input and tool results travel only in `user` and `tool` messages, never in the system message. |
| `Decision`, `HookName`, `ApprovalRequest`, `Approvals`, `ApprovalAnswer`, `Elicitation`, `ToolError`, `ToolErrorCode`, `SerializedRunState`, `StopReason`, `SerializableError` | types | Middleware decisions, approvals and the resumable state. |
| `Filter`, `FilterClause`, `VectorRecord`, `VectorHit`, `ApprovalRecord`, `ApprovalStatus`, `ApprovalUpdate`, `ApprovalWrite`, `StoredRun`, `RunClaim` | types | What the vector and approval ports exchange. |
| `Budget`, `Usage`, `ReportedUsage`, `JsonValue`, `JsonSchema` | types | Limits, token counts and JSON data. |

## Non-goals

- No tool-definition helpers or schema conversion: they arrive with `@lugos/tools` (M2). A `Tool` here is a plain object with a JSON Schema.
- No retries of model calls: retries belong in provider adapters.

- No `node:*` imports and no runtime-specific globals. Runtime-specific code belongs in adapters.
- No default provider, no default model and no network call of its own.
- No telemetry.
- No business rules: lugos provides mechanisms, and applications decide policies.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
