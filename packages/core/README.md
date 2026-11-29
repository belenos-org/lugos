# @lugos/core

> **Status: pre-alpha, not published.** Milestone M1 is in progress: a run streams text; tools, budgets, middleware decisions, interrupts and structured output arrive in the next M1 tasks.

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
| `Agent.run(input, options?)` | method | Returns a `RunHandle`: a single-consumer `AsyncIterable<AgentEvent>` plus `result: Promise<RunResult>`. Nothing runs until it is iterated or `result` is read. |
| `resultFromEvents(events)` | function | Folds events into a `RunResult`, as `result` does. |
| `requestByteLength(request)` | function | UTF-8 bytes of the JSON request without its signal: the input-token upper bound of a model call. |
| `LugosError`, `LugosConfigError` | classes | Errors with a stable `code`. |
| `ModelPort`, `EmbeddingPort`, `TranscriptionPort`, `Clock`, `IdGen`, `Tool`, `Middleware` | ports | Interfaces that adapters and the application implement. |
| `AgentEvent`, `ModelRequest`, `ModelStreamPart`, `Message`, `Decision`, `Usage`, `Money`, `Budget`, `PriceTable`, `SerializedRunState`, `RunResult`… | types | Readonly, JSON-safe data. |

## Non-goals

- No `node:*` imports and no runtime-specific globals. Runtime-specific code belongs in adapters.
- No default provider, no default model and no network call of its own.
- No telemetry.
- No business rules: lugos provides mechanisms, and applications decide policies.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
