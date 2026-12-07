# Guide: fall back, route, cache and limit model calls, and read prompts, with `@lugos/models`

This guide keeps an assistant answering when its provider is overloaded, sends each model call to the model the application chooses, replays repeated answers from a cache, keeps model calls under a provider's limits, and reads the assistant's instructions from a prompt registry. The reference for every option is the [`@lugos/models` README](../../typescript/packages/models/README.md).

## The problem

A support assistant runs on a large hosted model. At peak hours the provider sometimes answers "overloaded" or "rate limited", and the run fails although a second provider could have answered. The team also wants short questions to go to a cheaper small model, and long ones to the large model; the same frequent questions answered from a cache instead of paid for again; no more model calls at once than the provider's plan allows; and the instructions read from the team's prompt registry, where a label such as `production` moves from one version to the next without a deploy.

`@lugos/models` wraps model ports. `fallbackModel([primary, backup])` moves a model call to the next port when the current one fails before its first part, by default only on a failure marked `retryable: true`. `routedModel(choose, { id })` calls your `choose(request)` for each model call and streams from the port it returns. `cachedModel(port, cache)` replays a complete reply stored in your cache, and `rateLimited(port, limiter)` waits for your limiter before each model call. Each returns a `ModelPort`, so they combine: a router can choose between fallback chains, each behind a limiter and a cache. `cachedPromptSource(source, options)` caches what your prompt source resolves. There is no default model, chain, rule, cache store, rate or label: the policy is yours. The program below uses scripted ports from `@lugos/testing`; in production each port is a provider adapter.

## A complete program

```ts runnable
import { defineAgent, type ModelRequest, requestByteLength } from '@lugos/core'
import { fallbackModel, routedModel } from '@lugos/models'
import { fakeModel } from '@lugos/testing'

const reply = (text: string) => [
  { type: 'text-delta', delta: text } as const,
  { type: 'finish', finishReason: { unified: 'stop' } } as const,
]
// A provider adapter marks a transient failure with retryable: true.
const overloaded = Object.assign(new Error('overloaded'), { retryable: true })

// The large model is overloaded on its first model call; a second provider stands by.
const large = fakeModel([[{ type: 'error', error: overloaded }]], { id: 'main:large' })
const largeBackup = fakeModel([reply('A long, careful answer.')], { id: 'backup:large' })
const small = fakeModel([reply('A short answer.')], { id: 'main:small' })

const answeredBy: string[] = []
const resilientLarge = fallbackModel([large, largeBackup], {
  onFallBack: (error, port) => answeredBy.push(`${port.id} failed (${String(error)})`),
})

// The application's routing rule: long requests go to the large chain.
const choose = (request: ModelRequest) =>
  requestByteLength(request) > 2000 ? resilientLarge : small
const model = routedModel(choose, { id: 'router:support' })

const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })

const short = await agent.run('Where is my order?').result
const long = await agent.run(`Summarise this thread: ${'customer message '.repeat(200)}`).result

if (short.output !== 'A short answer.') throw new Error('the small model did not answer')
if (long.output !== 'A long, careful answer.') throw new Error('the backup did not answer')
if (answeredBy[0] !== 'main:large failed (Error: overloaded)') throw new Error('no switch seen')
```

## The steps

1. **Mark transient failures.** The default predicate falls back only on an error whose `retryable` is `true`. A provider adapter sets it on rate limits, overloads and retryable statuses; your own adapter can set it on its errors, either thrown or carried by an `error` part.
2. **Build the chain.** `fallbackModel(ports, options)` takes a non-empty list. Its `id` is the first port's, so a per-run model check and the traces stay stable; `onFallBack(error, port)` tells you which port failed, and so which one answered.
3. **Choose when to fall back.** `shouldFallBack(error)` replaces the default predicate. Falling back on a permanent failure (invalid credentials, an invalid request) is your choice; it can hide a configuration fault behind a second provider.
4. **Route.** `routedModel(choose, { id })` calls `choose(request)` once per model call, with the whole request and its signal. The `id` is yours, since the chosen ports differ.
5. **Retry at one layer.** An adapter that retries on its own (provider-http's `maxRetries`) does so before each fallback: lower its retries rather than multiply attempts.

### Replay a cached reply

`cachedModel(port, cache, options?)` looks each model call up in your `ModelCache` before calling the port. Only a complete reply is stored (a `finish` `stop` or `tool-calls`, with JSON provider data), and a hit is replayed with zero usage, so the budget counts only tokens spent.

```ts runnable
import { defineAgent, type ModelStreamPart } from '@lugos/core'
import { cachedModel, type ModelCache } from '@lugos/models'
import { fakeModel } from '@lugos/testing'

// The store is yours: a Map here, a key-value service in production, with your own lifetime.
const entries = new Map<string, readonly ModelStreamPart[]>()
const cache: ModelCache = {
  get: async (key) => entries.get(key),
  set: async (key, parts) => {
    entries.set(key, parts)
  },
}
const provider = fakeModel(
  [
    [
      { type: 'text-delta', delta: 'We open at 9.' },
      {
        type: 'finish',
        finishReason: { unified: 'stop' },
        usage: { inputTokens: 40, outputTokens: 5 },
      },
    ],
  ],
  { id: 'host:large' },
)
const failures: unknown[] = []
const model = cachedModel(provider, cache, { onError: (error) => failures.push(error) })
const agent = defineAgent({ name: 'faq', model, budget: { maxSteps: 1 } })

const first = await agent.run('When do you open?').result
const second = await agent.run('When do you open?').result

if (provider.requests.length !== 1) throw new Error('the second run called the model')
if (second.output !== 'We open at 9.') throw new Error('the reply was not replayed')
if (first.usage.inputTokens !== 40 || second.usage.inputTokens !== 0) throw new Error('usage')
if (failures.length !== 0) throw new Error('the cache reported a failure')
```

The default key is the SHA-256 of the port's id and the whole request, signal excluded. Pass `key(request)` to scope it: put in it whatever changes the answer and is not in the request (a tenant, an endpoint, body fields), and leave out `maxOutputTokens` when an output budget makes it differ between a recorded run and its replay.

### Wait for your rate limiter

`rateLimited(port, limiter)` calls `limiter.acquire(request, signal)` before each model call. The `release` it may return is called exactly once, when the stream ends or the signal aborts, and `record(usage, request)` receives each `finish` usage, so that a token bucket can reconcile its estimate.

```ts runnable
import { defineAgent, type ModelStreamPart, type ReportedUsage } from '@lugos/core'
import { type RateLimiter, rateLimited } from '@lugos/models'
import { fakeModel } from '@lugos/testing'

const answer = (text: string): ModelStreamPart[] => [
  { type: 'text-delta', delta: text },
  {
    type: 'finish',
    finishReason: { unified: 'stop' },
    usage: { inputTokens: 30, outputTokens: 4 },
  },
]

// A limiter of one model call at a time, that also counts the tokens reported.
let busy = false
const waiting: (() => void)[] = []
const used: ReportedUsage[] = []
const limiter: RateLimiter = {
  async acquire(_request, signal) {
    while (busy) {
      signal.throwIfAborted()
      await new Promise<void>((resolve) => waiting.push(resolve))
    }
    signal.throwIfAborted() // on abort, a limiter rejects with signal.reason
    busy = true
    return () => {
      busy = false
      waiting.shift()?.()
    }
  },
  record: (usage) => used.push(usage),
}

const model = rateLimited(fakeModel([answer('First.'), answer('Second.')]), limiter)
const agent = defineAgent({ name: 'support', model, budget: { maxSteps: 1 } })
const results = await Promise.all([agent.run('One').result, agent.run('Two').result])

if (results.map((result) => result.output).join(' ') !== 'First. Second.') throw new Error('order')
if (used.length !== 2 || busy) throw new Error('the limiter did not see both model calls end')
```

### Read the instructions from a prompt source

A `PromptSource` is your registry client: `get({ name, version })` or `get({ name, label })` resolves to a `Prompt` with a concrete `version` and its `text`. `cachedPromptSource(source, { maxAgeMs, clock })` keeps a version forever, since it never changes, and a label for `maxAgeMs`; once stale, it serves the cached prompt and revalidates in the background, and keeps serving it while the registry is down. `memoryPromptSource` from `@lugos/testing` stands in for the registry here.

```ts runnable
import { type Clock, defineAgent } from '@lugos/core'
import { cachedPromptSource, type Prompt } from '@lugos/models'
import { fakeModel, memoryPromptSource } from '@lugos/testing'

const registry = memoryPromptSource([
  { name: 'triage', version: '7', text: 'Sort the ticket by urgency.', labels: ['production'] },
])
let now = 0
const clock: Clock = { now: () => now }
// Bundled with the application, for a first read while the registry is down.
const bundled: Prompt = { name: 'triage', version: 'bundled-1', text: 'Sort the ticket.' }
const prompts = cachedPromptSource(registry, {
  maxAgeMs: 60_000, // a label may move: read it again at most once a minute
  clock,
  fallback: () => bundled,
})

const prompt = await prompts.get({ name: 'triage', label: 'production' })
const agent = defineAgent({
  name: 'triage',
  instructions: prompt.text,
  model: fakeModel([
    [
      { type: 'text-delta', delta: 'urgent' },
      { type: 'finish', finishReason: { unified: 'stop' } },
    ],
  ]),
  budget: { maxSteps: 1 },
})
const result = await agent.run('The site is down.').result

now = 10_000
const again = await prompts.get({ name: 'triage', label: 'production' }) // fresh: no registry read
if (prompt.version !== '7' || again.version !== '7') throw new Error('wrong version')
if (result.output !== 'urgent') throw new Error('the agent did not answer')
```

Record `prompt.version` with the run: the [otel guide](otel.md) passes `{ name, version }` to `tracedAgent`, which sets `gen_ai.prompt.name` and `gen_ai.prompt.version` on each model call's span. A prompt becomes the system message, so a source holds only your application's own trusted text, and a reference is never built from user input.

### In Python and Rust

The Python and Rust implementations hold the same combinators, with the same behaviour and the same cache keys (their [READMEs](../../python/models/README.md) list every option).

- **Python** (`lugos.models`): `fallback_model([primary, backup], should_fall_back=..., on_fall_back=...)`, `routed_model(choose, id="router")`, `cached_model(port, cache, key=..., on_error=...)`, `rate_limited(port, limiter)` and `cached_prompt_source(source, max_age_ms=60_000, clock=clock, fallback=...)`. Options are keyword arguments. A `ModelCache` is any object with `get(key)` and `set(key, parts)` returning awaitables; a `RateLimiter(acquire, record=None)` returns a `release` from `acquire(request, signal)`. As in TypeScript, the cache write starts in the background and a stale prompt is revalidated in the background.
- **Rust** ([`lugos-models`](../../rust/models/README.md)): `fallback_model(ports, FallbackOptions::default())`, `routed_model(choose, "router")`, `cached_model(port, cache, CachedModelOptions::default())`, `rate_limited(port, limiter)` and `cached_prompt_source(source, CachedPromptSourceOptions::new(60_000, clock))`, each over `Arc<dyn ModelPort>`. lugos has no executor in Rust, so nothing runs in the background: a cached model queues each new reply until you drive `flush()`, and a prompt cache serves a stale prompt at once and queues its revalidation until you drive `refresh()` (divergences D-34 and D-35). Drive them where your application chooses, after a run or on a task of your executor:

  ```rust
  let model = Arc::new(cached_model(provider, cache, CachedModelOptions::default()));
  let prompts = cached_prompt_source(registry, CachedPromptSourceOptions::new(60_000, clock));
  // … runs that use `model` and read `prompts` …
  model.flush().await; // the replies of those runs are written to your cache now
  prompts.refresh().await; // the stale prompts served meanwhile are read again now
  ```

  A model call is aborted by dropping its stream, and `rate_limited` releases its slot when the stream ends or is dropped (D-3, D-36). The default cache key holds an object's keys sorted, so pass your own `key` to share one cache across languages (D-37).

## Failure cases

- **A part was already yielded.** Once the current port has yielded any part, text, a tool call or provider data, its later failure passes through unchanged: a part already shown cannot be withdrawn. The run then ends with the error.
- **A permanent failure.** With the default predicate, an error with `retryable: false` or none at all stays the run's error; no other port is called.
- **The last port fails too.** Its failure surfaces in its own form: an `error` part fails the run with that error, and a throw rejects the model call.
- **A refusal or a truncated reply.** A `finish` is never a reason to fall back, whatever `shouldFallBack` says: the run ends `model_incomplete` for a refusal, as without the combinator.
- **Cancellation.** When the run is aborted, the model call rejects with the signal's reason and no other port is called, even if the abort happens inside `onFallBack`.
- **No port, or no route.** `fallbackModel([])` throws `LugosConfigError`. A `choose` that throws fails the model call with its error before any port is called.
- **The cache store is down.** A rejecting `get` is a miss and a rejecting `set` is ignored: the model answers, and `onError` receives each failure. A stored entry that is not a complete reply is a miss too, reported as a `LugosError` coded `cache_entry_invalid` that names the key.
- **A replay where a new sample was expected.** With a `temperature` above 0 or a `seed`, a hit returns the same reply every time; cache only the model calls where that is what you want.
- **The limiter refuses.** When `acquire` rejects, the model call rejects with its error and the port is not called; when the run is aborted while it waits, the run ends `aborted`. A port that ignores its signal may still have a request in flight after its slot was released.
- **The prompt registry is down.** A stale prompt keeps serving and `onError` receives the failed revalidation. On a first read, the `fallback` answers with its own version and is not cached; without one, the read rejects, and the next read tries the registry again.
- **A missing prompt.** A name, version or label the registry does not hold rejects with a `LugosError` coded `prompt_not_found`, which `fallback` never replaces. A reference with both `version` and `label` rejects with `LugosConfigError`.

## Next guide

The [otel guide](otel.md) traces each run and model call with OpenTelemetry. A span shows the combinator's `id`, so count your `onFallBack` calls beside it to see how often a backup answers; pass the prompt's name and version to `tracedAgent` to see which prompt each model call used, and read the cached-input and reasoning token counts on each model call's span.
