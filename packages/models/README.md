# @lugos/models

> **Status: pre-alpha, not published.** Milestone M12: `fallbackModel` moves a model call to another model when one fails before its first part, and `routedModel` sends each model call to the model the caller chooses. Both are plain `ModelPort`s, built over any adapter.

**Guide:** [Falling back and routing between models](https://github.com/belenos-org/lugos/blob/main/docs/guides/models.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/packages/models/test/usage), one complete, runnable program per task (fall back to another model, route each model call), each run offline in CI.

## Purpose

Wraps model ports to make an agent resilient to a failing provider, with no change to the core ([ADR 0015](../../docs/decisions/0015-prompts-and-model-resilience.md), section 7). Each combinator returns a `ModelPort`, so it goes wherever a model goes: `defineAgent({ model })`, a per-run model, or inside another combinator.

- **Mechanisms, not policies.** lugos ships no default model, fallback chain or routing rule: the caller lists the ports, chooses when to fall back and how to route.
- **Stateless.** A combinator keeps its state inside each `stream()` call, so one port is shared by every run, and two concurrent model calls decide apart.
- **Depends on `@lugos/core` only.** It works over any adapter, a provider package's or one you wrote, and never imports a provider package.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/models
```

## Minimal example

Two scripted ports stand in for two providers: the first answers that it is overloaded, as a provider adapter reports a transient failure (`retryable: true`), and the second answers.

```ts runnable
import { defineAgent } from '@lugos/core'
import { fallbackModel } from '@lugos/models'
import { fakeModel } from '@lugos/testing'

const overloaded = Object.assign(new Error('overloaded'), { retryable: true })
const primary = fakeModel([[{ type: 'error', error: overloaded }]], { id: 'main:large' })
const backup = fakeModel(
  [
    [
      { type: 'text-delta', delta: 'Hello from the backup.' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ],
  { id: 'backup:small' },
)

const switches: string[] = []
const model = fallbackModel([primary, backup], {
  onFallBack: (error, port) => switches.push(`${port.id} failed: ${String(error)}`),
})
const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })
const result = await agent.run('Hi').result
if (result.output !== 'Hello from the backup.') throw new Error('the backup did not answer')
if (switches[0] !== 'main:large failed: Error: overloaded') throw new Error('no switch reported')
```

## API surface

### `fallbackModel(ports, options?): ModelPort`

Tries `ports` in order. `options` is a `FallbackOptions`:

| Option | Default | Meaning |
|---|---|---|
| `shouldFallBack(error)` | `error.retryable === true` | Whether this failure moves on to the next port |
| `onFallBack(error, port)` | none | Called at each switch, with the failure and the port that failed |

- **Only before the first part.** It moves to the next port when the current one throws before yielding anything, or yields an `error` part as its first part, and `shouldFallBack` accepts the failure. Once any part is yielded (text, a tool call, provider data), the stream passes through unchanged: a part already shown cannot be withdrawn.
- **The default predicate reads `retryable` structurally.** A provider adapter sets `retryable: true` on a failure a later attempt may fix (a rate limit, an overload, a retryable status); any adapter can set it. A permanent failure (credentials, an invalid request, a context overflow, a quota) does not fall back by default, since another model would most often fail the same way or hide a configuration fault. Pass your own `shouldFallBack` to choose otherwise.
- **Never on abort.** When the request's signal is aborted, it rejects with `signal.reason`, unwrapped, and calls no other port. The signal is checked again after `onFallBack`, before the next port is called.
- **A finish is never a failure.** A refusal (`content-filter`), a truncated reply (`length`) or a stream with no part at all passes through; the core reports a missing finish.
- **The last port's failure keeps its form**: an `error` part stays a part, a throw stays a throw.
- **The id is the first port's**, so a per-run model check and the traces stay stable. `onFallBack` is the only way to learn which port answered: no event or part is added.
- An empty list throws `LugosConfigError`.

### `routedModel(choose, { id }): ModelPort`

Hands each model call to the port `choose(request)` returns, and yields its parts unchanged. `choose` receives the whole request, its signal included; the policy (by size, tools, tenant, cost) is yours. `id` is required, since no chosen port's id can stand for all of them. When `choose` throws, the stream rejects with its error and no port is called.

### `FallbackOptions`

The type of `fallbackModel`'s options.

## What to know before using it

- **Retry at one layer.** A provider adapter may retry a transient failure itself before it reports it (provider-http's `maxRetries`). Its retries run before each fallback, so lower `maxRetries` rather than multiply attempts.
- **A failed attempt is not charged.** It reported no usage, so the run's usage is the answering port's.

## Non-goals

- No default model, fallback chain or routing policy.
- No fallback after a part was yielded, by buffering whole replies: it would end live streaming.
- No fallback on a finish reason. Choosing another model after a refusal is a content policy, which a caller can build on `routedModel`.
- No timer, clock or randomness, and no network call of its own.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
