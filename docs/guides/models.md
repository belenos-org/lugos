# Guide: fall back and route between models with `@lugos/models`

This guide keeps an assistant answering when its provider is overloaded, and sends each model call to the model the application chooses. The reference for every option is the [`@lugos/models` README](../../packages/models/README.md).

## The problem

A support assistant runs on a large hosted model. At peak hours the provider sometimes answers "overloaded" or "rate limited", and the run fails although a second provider could have answered. The team also wants short questions to go to a cheaper small model, and long ones to the large model.

`@lugos/models` wraps model ports. `fallbackModel([primary, backup])` moves a model call to the next port when the current one fails before its first part, by default only on a failure marked `retryable: true`. `routedModel(choose, { id })` calls your `choose(request)` for each model call and streams from the port it returns. Both return a `ModelPort`, so they combine: a router can choose between fallback chains. There is no default model, chain or rule: the policy is yours. The program below uses scripted ports from `@lugos/testing`; in production each port is a provider adapter.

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

## Failure cases

- **A part was already yielded.** Once the current port has yielded any part, text, a tool call or provider data, its later failure passes through unchanged: a part already shown cannot be withdrawn. The run then ends with the error.
- **A permanent failure.** With the default predicate, an error with `retryable: false` or none at all stays the run's error; no other port is called.
- **The last port fails too.** Its failure surfaces in its own form: an `error` part fails the run with that error, and a throw rejects the model call.
- **A refusal or a truncated reply.** A `finish` is never a reason to fall back, whatever `shouldFallBack` says: the run ends `model_incomplete` for a refusal, as without the combinator.
- **Cancellation.** When the run is aborted, the model call rejects with the signal's reason and no other port is called, even if the abort happens inside `onFallBack`.
- **No port, or no route.** `fallbackModel([])` throws `LugosConfigError`. A `choose` that throws fails the model call with its error before any port is called.

## Next guide

The [otel guide](otel.md) traces each run and model call with OpenTelemetry. A span shows the combinator's `id`, so count your `onFallBack` calls beside it to see how often a backup answers.
