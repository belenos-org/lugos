# @lugos/tools

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestone M2; M5 adds `idempotent`; M12 adds `retrying`; M13 adds `todoTool` and `agentTool`; M20 lets a tool return tool content.

**Guide:** [Tools from a schema](https://github.com/belenos-org/lugos/blob/main/docs/guides/tools.md), a task-oriented walk-through with a complete program.

**Usage tests:** [packages/tools/test/usage/](https://github.com/belenos-org/lugos/tree/main/typescript/packages/tools/test/usage), one complete offline program per task (define a tool from a schema, bring your own JSON Schema, validate its output, report a failure to the model, bound it in time, cap its result, ask approval, declare it idempotent, retry an idempotent tool, fix a refused definition, plan a long run with a todo list, delegate a task to a subagent).

## Purpose

Defines a tool from a schema once: the model sees its JSON Schema, its input and output are validated, and each tool call is bounded in time and result size. `defineTool` returns a plain `Tool` from `@lugos/core`, so any agent accepts it.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/tools @lugos/core
```

`@lugos/tools` has no runtime dependency besides `@lugos/core`. Bring your own schema library: any Standard Schema that also implements Standard JSON Schema works, such as `zod` 4.

## Example

```ts runnable
import { defineAgent } from '@lugos/core'
import { fakeModel } from '@lugos/testing'
import { defineTool } from '@lugos/tools'
import { z } from 'zod'

const findEvents = defineTool({
  name: 'find_events',
  description: 'List published cultural events in a city.',
  input: z.object({ city: z.string(), limit: z.number().int().default(3) }),
  output: z.array(z.string()),
  effect: 'read',
  timeoutMs: 2_000,
  maxResultBytes: 4_000,
  // `city` is a string and `limit` a number: the input type comes from the schema.
  execute: async ({ city, limit }) => [`Jazz night in ${city}`, `${city} museum late opening`].slice(0, limit),
})

console.log(findEvents.inputSchema.$schema) // 'https://json-schema.org/draft/2020-12/schema'

// A scripted model, so the example runs offline.
const model = fakeModel([
  [
    { type: 'tool-call', callId: 'call-1', name: 'find_events', input: '{"city":"Paris"}' },
    { type: 'finish', finishReason: { unified: 'tool-calls' }, usage: { inputTokens: 40, outputTokens: 12 } },
  ],
  [
    { type: 'text-delta', delta: 'Try the jazz night.' },
    { type: 'finish', finishReason: { unified: 'stop' }, usage: { inputTokens: 70, outputTokens: 6 } },
  ],
])
const guide = defineAgent({ name: 'guide', model, tools: [findEvents], budget: { maxSteps: 4 } })

const run = guide.run('What can I see in Paris tonight?')
for await (const event of run) {
  if (event.type === 'tool.result') console.log(event.result.output) // the two events
}
console.log((await run.result).output) // 'Try the jazz night.'
```

## API surface

| Export | Kind | Description |
|---|---|---|
| `defineTool(definition)` | function | Returns a core `Tool` whose `inputSchema` is the input schema's draft-2020-12 **input** form (defaults are optional there) and whose `validate` is the schema, so the core refuses invalid input with an `input_invalid` error result before `execute` runs. `effect`, `needsApproval` and `idempotent` pass through unchanged. Throws `LugosConfigError` for a schema without a JSON Schema form, a `timeoutMs` that is not a positive number, or a `maxResultBytes` that is not an integer of at least 64. |
| `ToolDefinition.input` | option | A `ToolInputSchema`: a Standard Schema that also implements Standard JSON Schema, or `{ schema, validate }`, a JSON Schema plus a Standard Schema validator. `execute` receives the validated value, typed from the schema. |
| `ToolDefinition.output` | option | A `ToolValidator` (any Standard Schema). A value it refuses goes back to the model as an error result `{ code: 'output_invalid', message }`, and the run continues; a valid value is replaced by the validated one. Give the end tool of an agent with `endOn` an output schema: only a value it accepts can end the run. |
| `ToolDefinition.timeoutMs`, `timeoutSignal` | options | When the signal `timeoutSignal(timeoutMs)` returns fires (default `AbortSignal.timeout`), the tool's own signal, which also follows the run's signal, is aborted and the tool call returns `{ code: 'tool_timeout', message }` at once, even if `execute` ignores its signal; the run continues. Inject `timeoutSignal` for deterministic tests. A run abort still ends the run with `aborted`. |
| `ToolDefinition.maxResultBytes` | option | When the UTF-8 size of the result's JSON text exceeds it, the result becomes a `TruncatedResult { truncated: true, originalBytes, preview }`: valid JSON, at most `maxResultBytes` once serialized, whose `preview` is the longest prefix of the JSON text that fits and never splits a character. |
| `ToolDefinition.execute(input, ctx)` | method | The tool's work, with the core's `ToolContext { context, signal, step, callId, idempotencyKey }`; `idempotencyKey` is `runId:step:index`, stable across an interrupt, a resume and a recovery of a durable run: forward it to the service, for example as an HTTP `Idempotency-Key` header. It may return a value, a promise, or `toolError(code, message)` from `@lugos/core`, which passes through unchanged, past the output schema and the size cap; `isToolError` from `@lugos/core` is the test. A plain `{ code, message }` object is a value, checked by the output schema. It may also return `toolContent(parts, output)` from `@lugos/core` to give the model images or PDFs, inline only: the output schema and `maxResultBytes` apply to its `output` alone, and its parts pass unchanged, uncapped (the run's budget counts each as `mediaTokens`). |
| `ToolDefinition.idempotent` | option | Declare `true` only when executing the tool again with the same `ctx.idempotencyKey` has no further effect, because the tool or its service deduplicates by key. In a durable run (`RunOptions.durable` in `@lugos/core`), an unknown outcome then runs the tool again with the same key instead of asking a human. |
| `retrying(tool, policy)` | function | Returns `tool` itself unless `tool.idempotent` is `true`, so a tool that is not idempotent is never retried. Otherwise returns a copy of the tool (every other field kept) whose `execute` runs again, with the very same `ctx` and so the same `idempotencyKey` and `callId`, after a throw or a `tool_failed` or `tool_timeout` tool error, up to `policy.maxRetries` times. `input_invalid`, `output_invalid`, `denied`, any other tool error, a value and a `toolElicitation` are returned at once. Once `ctx.signal` is aborted no further attempt runs; the last outcome is returned or thrown as is. Throws `LugosConfigError` for a `maxRetries` that is not an integer of at least 0. |
| `RetryPolicy` | type | `{ maxRetries, delayMs(attempt), sleep? }`, with no default count or delay. `delayMs` receives 1 for the first retry and returns the wait in milliseconds; add jitter there, since lugos reads no randomness. `sleep(ms, signal)` waits it; by default a timer, started only when a retry happens, that rejects with `signal.reason` when the signal aborts. A sleep that rejects propagates its rejection. |
| `ToolDefinition`, `ToolInputSchema`, `ToolValidator`, `TruncatedResult` | types | The definition, its schemas and the truncated result. |
| `todoTool(options?)` | function | Returns `{ tool, middleware }`: an opt-in planning tool and the middleware that goes with it; give the agent both. The tool's input is the whole list, `{ todos: [{ content, status }] }`, with a non-empty `content` and a `status` of `pending`, `in_progress` or `completed`; each call replaces the list, and its result is the validated list. Any other input is refused with `input_invalid` before the tool runs. `effect: 'read'`, `idempotent: true`, no approval. `options.name` defaults to `write_todos` and `options.description` to the tool's own planning guidance; both are the caller's to replace. The middleware's `beforeTool` denies every call to the tool when one reply holds more than one, since their order would be ambiguous; the model receives the denials and may call it once again. |
| `agentTool(options)` | function | Returns a tool, input `{ task }`, that runs a child agent inside the tool call: the task is the child's user input, and the child starts with a fresh transcript and its own instructions, tools and budget, under the parent's signal. A child that ends with `end` gives its output (or `options.output(result)`) as the tool's value, untrusted content in a tool message; one that stops with `max_steps`, `budget`, `denied` or `aborted` gives a `tool_failed` error naming the reason, and a `run.error` gives `tool_failed` with its code and message. The usage of each child segment is reported with `ctx.reportUsage`, so the parent's budget, `RunResult.usage` and traces count it. The tool is never `idempotent`: a durable parent journals the call, and an unknown outcome of a `write` or `external` agent tool asks a human. |
| `AgentToolOptions` | type | `{ name, description, effect, child, context?, output?, onEvent? }`. `effect` is required: the caller knows what the child's tools do. `child(ids)` builds the child agent; pass `ids` to `defineAgent` so that the child's run id is `<idempotencyKey>:<segment>/0` and its tools' idempotency keys derive from it, which keeps them equal when a durable parent runs the call again after a recovery. `context(ctx)` maps the parent's `ToolContext` to the child's context (default: the parent's context), for example to carry a depth counter. `onEvent` receives every child event in order; the parent's stream holds none. An `onEvent` that throws aborts the child; the child's usage is still reported, and the call fails with `tool_failed` and the error. |

## Retrying a tool: caveats

- **Retry at one layer only.** A tool that calls an HTTP client which already retries should not be wrapped by `retrying` too: the attempts multiply.
- **A retried `tool_timeout` may overlap the attempt that timed out.** `defineTool` returns `tool_timeout` at once and aborts the tool's signal, but an `execute` that ignores its signal keeps running, so the next attempt can run beside it. This is safe only when the service deduplicates by `ctx.idempotencyKey`.
- **Long delays hold a durable run's lease.** While `retrying` sleeps, the run keeps its lease without writing: keep the sum of the delays well inside `leaseMs`.
- **Jitter is the caller's.** Put it inside `delayMs`, with the application's own randomness.

## The todo list: what to know

- **Opt-in.** Nothing adds it to an agent. It helps long runs on models that do not plan on their own, and costs tokens at every update, since the whole list is sent each time.
- **The list lives only in tool results.** The tool keeps no state and never writes to the system role, so the list survives an interrupt, a resume and a recovery with the transcript. A compaction that summarizes the steps holding the list summarizes the list too.
- **No rule on the list's content.** How many items may be `in_progress` is guidance in the description, not validation.

## Subagents: what to know

- **Interrupts surface in the parent.** A child that ends `interrupted` becomes a returned ask of the parent's tool call, whose `carry` holds the child's serialized state (server state: it never reaches a client). Approvals only: one form with one boolean field per child request, described by its reason and, for a tool call, the tool's name and effect; a field `true` approves that request, any other value denies it. One elicitation and nothing else: its own message and schema are asked, and the content approves it. Anything else (two elicitations, or an elicitation with approvals) gives `tool_failed`, since a flat form holds one question. On an approved resume the call runs again and the child resumes; a declined or cancelled ask gives the parent's call the denied result, and the child is not resumed.
- **A child's `authorize`: two limits.** When the child agent has an `authorize` (`@lugos/core`) and the rights service is down, the child's approved call is held, and the child ends `interrupted` like any other: its request becomes a new ask in the parent, so **the first approval is lost and a human is asked a second time**. And the child gets only answers from the ask: its `ctx.approval` and the request its `authorize` receives hold neither the `approver`, nor the `authorization`, nor the `parties` of the parent run. Until this changes, put `authorize` on the parent agent, which is asked before the agent tool starts or resumes under an approval, and pass the parties to the child through `context`.
- **Ids.** A factory that ignores `ids` gives the child random ids, so a recovered parent runs it under a new run id with new idempotency keys.
- **Usage on an abort** is lost with the discarded outcome, as for any tool. The child's own end is visible through `onEvent`.
- **Limits are the caller's**: the child's own `budget` and `maxSteps`, and a depth counter carried in `context`. lugos sets no depth limit, since recursion exists only when the caller wires it.
- **Traces.** `tracedAgent` from `@lugos/otel` traces a child too, but the tool receives no OpenTelemetry context: the child's spans nest under the parent's tool span only when the caller propagates a context it holds.

## Non-goals

- No schema library of its own: any Standard Schema that also implements Standard JSON Schema works.
- No retry unless asked: a tool that fails returns an error result to the model. `retrying` retries only a tool declared idempotent, with the caller's policy; there is no default count or delay.
- No default provider, no network call of its own and no telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
