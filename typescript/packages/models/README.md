# @lugos/models

> **Status: pre-alpha, not on npm yet: it is published with the next release.** Milestone M12: `fallbackModel` moves a model call to another model when one fails before its first part, `routedModel` sends each model call to the model the caller chooses, `cachedModel` replays a stored reply from the caller's cache, and `rateLimited` waits for the caller's rate limiter. Each is a plain `ModelPort`, built over any adapter. `cachedPromptSource` reads an agent's instructions from the caller's prompt source through a cache that keeps serving when the source is slow or down.

**Guide:** [Falling back, routing, caching and limiting model calls, and reading prompts](https://github.com/belenos-org/lugos/blob/main/docs/guides/models.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/models/test/usage), one complete, runnable program per task (fall back to another model, route each model call, replay a cached reply, wait for your rate limiter, read a prompt through a cache), each run offline in CI.

## Purpose

Wraps model ports to make an agent resilient to a failing provider, with no change to the core ([ADR 0015](../../../docs/decisions/0015-prompts-and-model-resilience.md), section 7). Each combinator returns a `ModelPort`, so it goes wherever a model goes: `defineAgent({ model })`, a per-run model, or inside another combinator. The package also holds the prompt source port and its cache (sections 2 and 8), so that an application reads its instructions by name and by immutable version or movable label.

- **Mechanisms, not policies.** lugos ships no default model, fallback chain, routing rule, cache store, cache lifetime or rate: the caller lists the ports, chooses when to fall back and how to route, and brings the cache and the limiter.
- **Stateless.** A combinator keeps its state inside each `stream()` call, so one port is shared by every run, and two concurrent model calls decide apart.
- **Depends on `@lugos/core` only.** It works over any adapter, a provider package's or one you wrote, and never imports a provider package.

## Install

Not on npm yet: it is published with the next release. Until then, use it from a clone of the repository, where the Bun workspace links `@lugos/models` and the packages it depends on:

```sh
git clone https://github.com/belenos-org/lugos
cd lugos
bun install
bun run build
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

### `cachedModel(port, cache, options?): ModelPort`

Replays a stored reply instead of calling `port`. `cache` is your `ModelCache`, `options` a `CachedModelOptions`:

| Option | Default | Meaning |
|---|---|---|
| `key(request)` | the lowercase hex SHA-256 of `JSON.stringify([port.id, request without signal])` | The cache key of a model call, used verbatim; it may return a promise |
| `onError(error)` | none | Receives each cache failure: a rejecting `get` or `set`, or an invalid stored entry (`LugosError` coded `cache_entry_invalid`, naming the key) |

- **Only complete replies are stored**: a stream that ends in a `finish` with unified `stop` or `tool-calls`, and whose every `provider-data` part holds JSON data. A `finish` `length`, `content-filter`, `error`, `interrupted` or `other`, an `error` part, a throw, an abort or a missing finish is never stored.
- **`set` is not awaited.** The `finish` is yielded at once, and `set` starts when the stream ends with that `finish` last: a slow store never delays the reply, and a lost write costs only a later miss.
- **A hit replays the stored parts with the `finish` usage set to `{ inputTokens: 0, outputTokens: 0 }`.** Nothing was spent, so the budget stays honest and the usage is not estimated. The signal is checked before each replayed part; on abort the stream rejects with `signal.reason`.
- **A cache failure degrades, it does not fail the model call.** A rejecting `get` is a miss, a rejecting `set` is ignored, and both reach `onError`. A stored entry is checked when read: one that is not an array, does not end in exactly one `finish` `stop` or `tool-calls`, or holds non-JSON provider data, is a miss reported to `onError`.
- `id` is the port's.

### `rateLimited(port, limiter): ModelPort`

Waits for your `RateLimiter` before each model call:

- **`acquire(request, signal)`** settles before the port is called. When it rejects, the stream rejects with its error and the port is not called; on abort it must reject with `signal.reason`. When it resolves after an abort, its `release` is called and the stream rejects with `signal.reason`.
- **The `release` it may return is called exactly once**: when the stream ends in any way, an early `break` included, or on the signal's `abort` event, whichever comes first. A port that ignores its signal cannot hold a slot forever.
- **`record(usage, request)`**, optional, receives a `finish` part's usage, when it has one, before that part is yielded, so that a token bucket can reconcile its estimate.
- `id` is the port's.

### `cachedPromptSource(source, options): PromptSource`

Caches what your `PromptSource` resolves, by reference. `options` is a `CachedPromptSourceOptions`:

| Option | Default | Meaning |
|---|---|---|
| `maxAgeMs` | required | How long a prompt fetched by label or bare name stays fresh, in milliseconds; a finite number ≥ 0, or `LugosConfigError` is thrown |
| `clock` | required | The `Clock` that measures the age of entries; lugos reads no clock of its own |
| `fallback(ref)` | none | A prompt you bundle with the application, returned when a miss fails |
| `onError(error)` | none | Receives each source failure no caller sees: a failed revalidation, or a miss answered by `fallback` |

```ts
import type { Prompt, PromptSource } from '@lugos/models'
import { cachedPromptSource } from '@lugos/models'

declare const registry: PromptSource // your client
const bundled: Prompt = { name: 'triage', version: 'bundled-1', text: 'Sort the ticket.' }
const prompts = cachedPromptSource(registry, {
  maxAgeMs: 60_000,
  clock: { now: () => Date.now() },
  fallback: () => bundled,
})
const prompt = await prompts.get({ name: 'triage', label: 'production' })
// defineAgent({ name: 'triage', instructions: prompt.text, model }), and prompt.version for traces
```

- **A version is cached forever**, since it is immutable. **A label or a bare name is cached for `maxAgeMs`.** Once stale, the cached prompt is returned at once and one revalidation starts (stale-while-revalidate). No timer runs: a revalidation starts only inside a `get`.
- **Single flight.** Concurrent fetches of one reference share one source call, and a stale fetch during a revalidation starts no second one.
- **Signals.** Every fetch checks its `signal` first, a hit included. The shared source call receives no signal: each caller races its own, so an aborted caller rejects alone with `signal.reason`, the source call goes on, and its result is cached for the next fetch.
- **Failures are never cached.** A failed miss rejects, and the next fetch calls the source again. A failed revalidation keeps the stale entry (stale-if-error) and reaches `onError`.
- **`fallback` covers an outage, not an answer.** It is used only on a miss whose source call fails with something other than a `prompt_not_found` or `config_invalid` code, and never once the caller's signal is aborted. Its prompt is returned unmodified, keeps its own version so that a trace never claims the registry's, and is not cached.
- A reference with both `version` and `label` rejects with `LugosConfigError`.

### `PromptSource`, `PromptRef`, `Prompt`

The prompt source port. Your source implements `get(ref, { signal? })`:

- a `PromptRef` names a prompt by `name`, and by an immutable `version` or a movable `label`, never both; with neither, the source decides what the name resolves to (lugos has no default label);
- the `Prompt` it resolves carries a concrete `version` always, its `text` unmodified, and the `label` it was resolved through, if any;
- a missing name, version or label rejects with a `LugosError` coded `prompt_not_found`; an aborted `signal` rejects with `signal.reason`, unwrapped.

`promptSourceContract` and `memoryPromptSource` in `@lugos/testing` check a source and stand in for one in tests.

### `ModelCache`

Your store: `get(key)` resolves to the stored parts or `undefined`, `set(key, parts)` stores them. A `Map`, a key-value service or a file: the lifetime is yours. `cachedModel` copies nothing: `set` receives the very part objects the consumer received, and a hit replays the objects `get` returns (all but `finish`). A store that keeps objects in memory, such as a `Map`, shares them with every consumer, so a consumer that mutates a part changes the next replay: copy the parts in your store (`structuredClone`), or serialise them, if a consumer may mutate them.

### `RateLimiter`

Your limiter: `acquire(request, signal)` and an optional `record(usage, request)`. A concurrency limit returns a `release`; a token bucket may return nothing and use `record`.

### `FallbackOptions`, `CachedModelOptions`, `CachedPromptSourceOptions`

The types of `fallbackModel`'s, `cachedModel`'s and `cachedPromptSource`'s options.

## What to know before using it

- **Retry at one layer.** A provider adapter may retry a transient failure itself before it reports it (provider-http's `maxRetries`). Its retries run before each fallback, so lower `maxRetries` rather than multiply attempts.
- **A failed attempt is not charged.** It reported no usage, so the run's usage is the answering port's.
- **A replay is not a new sample.** With a `temperature` above 0 or a `seed`, caching changes behaviour: the same reply comes back every time. Provider prompt caching is a different thing, reported through `cachedInputTokens`.
- **The cache key and the budget.** With an output budget, the core writes the remaining allowance into `request.maxOutputTokens`. A hit charges zero, so the next step's allowance differs from the recorded run and the default key misses. When replays of whole runs matter, pass a `key` that omits `maxOutputTokens`; a reply cut by a smaller allowance is never stored anyway (finish `length`).
- **The cache key and the tenant.** The provider configuration (base URL, `body` fields, credentials, caller identity) is not in the request, and `port.id` names only `provider:model`. Two tenants whose ports share an id and send the same request share the default key: put in your `key` any scope that changes the answer (tenant, endpoint, body fields), or give each tenant its own cache.
- **A prompt becomes the system message.** A prompt source must hold only your application's own trusted text. lugos renders no variables into a prompt; read it once and build the agent from it.
- **The prompt cache grows with the references you fetch.** It keeps one entry per distinct reference, with no bound and no eviction: references come from your code (a handful of names, versions and labels). Never build a reference from user input.
- **Releasing on abort may undercount.** A port that ignores its signal may still have a request in flight after `rateLimited` freed its slot.

## Non-goals

- No default model, fallback chain, routing policy, cache store, cache lifetime, rate, bucket or wait policy.
- No prompt storage, editing, label promotion or templating, and no default label: moving a label is the registry's.
- No fallback after a part was yielded, by buffering whole replies: it would end live streaming.
- No fallback on a finish reason. Choosing another model after a refusal is a content policy, which a caller can build on `routedModel`.
- No timer, clock or randomness of its own (the prompt cache reads the clock you pass), and no network call of its own.
- No telemetry.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
