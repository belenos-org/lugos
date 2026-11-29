# @lugos/core

> **Status: pre-alpha, not published.** Milestone M1 is in progress: a run streams text, runs the tool loop, enforces its budget, honours cancellation, applies middleware decisions, pauses for approvals and resumes, and validates structured output.

## Purpose

`@lugos/core` holds agents, the tool loop, budgets, cancellation, middleware decisions and the typed event stream. It depends only on interfaces it owns (ports) and uses only Web-standard APIs, so it runs on Bun, Node and any other Web-standard runtime. Every model, store and service is an adapter that the application constructs and passes in.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/core
```

## Minimal example

```ts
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

## API surface

| Export | Kind | Description |
|---|---|---|
| `defineAgent(config)` | function | Validates the configuration (`LugosConfigError` when `maxCost` has no price for `model.id` or another currency) and returns an `Agent`. No I/O, no timer. |
| `AgentConfig.tools`, `maxParallelTools` | options | The tools the model may call. The tool calls of one reply run concurrently, at most `maxParallelTools` at a time (default 4); their `tool.result` events and tool-result parts follow call order. A thrown tool, an unknown name, invalid JSON input or a failed `validate` goes back to the model as an error tool result. The run ends with `max_steps` after `budget.maxSteps` steps. |
| `AgentConfig.budget`, `prices` | options | `budget: { maxSteps, maxInputTokens?, maxOutputTokens?, maxCost? }`; `prices` maps `model.id` to amounts per million input and output tokens. Before each model call, the request's `maxOutputTokens` is the largest bound that fits the remaining output tokens and money, given `requestByteLength` as the input bound; when nothing fits, the run ends with `budget` without calling the model. Each model call emits a `usage` event, with `cost` when the model has a price; a call that reports no usage is charged at its worst case and marked `estimated: true`. |
| `AgentConfig.middleware` | option | `Middleware` hooks `beforeModel(ctx)`, `afterModel(ctx, reply)`, `beforeTool(ctx, call)` and `afterTool(ctx, call, result)`, where `ctx` is a `StepContext { runId, step, messages, context }`. Each returns a `Decision`, possibly as a promise: `proceed`, `deny { reason }`, `guide { feedback }` or `interrupt { reason }`. Hooks run in declaration order; the first decision other than `proceed` stops the chain and emits a `decision` event. `beforeModel`: `deny` ends the run with `denied` without a model call, `guide` adds the feedback as a user message before the model call, and `interrupt` pauses the run before the model call. `afterModel`: `deny` ends the run with `denied`, `guide` discards the reply (it is still charged), adds the feedback and starts a new step. `beforeTool`: the tool does not run, and a denied result (`deny`) or the feedback (`guide`) goes back to the model; `interrupt` asks for approval of the tool call. `afterTool`: the result is replaced by a denied result or by the feedback. An `interrupt` from `afterModel` or `afterTool` ends the run with `run.error` carrying `{ name: 'LugosConfigError', code: 'config_invalid' }`, and a hook that throws or rejects ends it with `run.error` carrying the thrown error; `result` resolves in both cases. |
| `Tool.needsApproval`, `RunOptions.resume`, `approvals` | options | A tool call whose `needsApproval` is `true`, or whose predicate holds for the validated input, does not run: the other tool calls of the reply run first, then the run emits one `interrupt { request, state }` per `ApprovalRequest { requestId, reason, call? }` and ends with `interrupted` (`result.state` holds the state). The state is a versioned, JSON-safe `SerializedRunState { version: 1, runId, agent, messages, step, usage, cost?, pendingToolCalls, toolResults, approvals }`. `agent.run(undefined, { resume: state, approvals: { [requestId]: 'approved' \| 'denied' } })` resumes it in any process, on any agent with the same tools: `run.started` carries the original `runId`, an approved tool call runs, and a denied one goes back to the model as a denied result. Request ids come from `ids`. The resumed execution enforces `maxSteps` and the token and cost limits from the steps, usage and cost the state carries, so interrupting cannot bypass `maxCost`; each execution's `result` folds its own events. A resume without an answer to every request, with an input, or with another state version throws `LugosConfigError`. |
| `AgentConfig.output` | option | An `OutputSchema`: a Standard Schema that also implements Standard JSON Schema (its `draft-2020-12` output schema is used), or `{ schema, validate }`, a JSON Schema plus a Standard Schema validator. Every request then carries `responseFormat: { type: 'json', schema }`. The final answer is parsed as JSON and validated: a valid answer ends the run with `end` and `result.output` typed from the schema (`string` without `output`); invalid JSON or failed validation ends it with `run.error` carrying `code: 'output_invalid'`, without a retry. |
| `Agent.run(input, options?)` | method | Returns a `RunHandle<Output>`: a single-consumer `AsyncIterable<AgentEvent>` plus `result: Promise<RunResult<Output>>`. Nothing runs until it is iterated or `result` is read. Tools receive `options.context` in `ctx: { context, signal, step, callId }`. When `options.signal` fires, the model and the tools see it, and the run ends at once with `aborted`, without waiting for a tool that ignores its signal; an interrupted model call is still charged. A signal aborted before the run starts gives `run.started` then `run.finished`, without a model call. A failed model call ends the run with `run.error { error: { name, message, code? } }`. |
| `resultFromEvents(events)` | function | Folds events into a `RunResult`, as `result` does. |
| `requestByteLength(request)` | function | UTF-8 bytes of the JSON request without its signal: the input-token upper bound of a model call. |
| `LugosError`, `LugosConfigError` | classes | Errors with a stable `code`. |
| `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock`, `IdGen`, `Tool`, `Middleware`, `OutputSchema` | ports | Interfaces that adapters and the application implement. |
| `AgentEvent`, `ModelRequest`, `ModelStreamPart`, `Message`, `Decision`, `ApprovalRequest`, `Approvals`, `Usage`, `Money`, `Budget`, `PriceTable`, `SerializedRunState`, `RunResult`… | types | Readonly, JSON-safe data. |

## Non-goals

- No `node:*` imports and no runtime-specific globals. Runtime-specific code belongs in adapters.
- No default provider, no default model and no network call of its own.
- No telemetry.
- No business rules: lugos provides mechanisms, and applications decide policies.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
