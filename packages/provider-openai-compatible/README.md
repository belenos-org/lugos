# @lugos/provider-openai-compatible

> **Status: pre-alpha, not published.** Milestones M1 and M2: chat, embeddings, transcription and authentication modes. Milestone M7: an Open Responses model, so the provider serves two wire formats.

## Purpose

An adapter for OpenAI-compatible endpoints, in two wire formats. It turns a chat-completions endpoint, or an Open Responses endpoint (`provider.responses`), into a lugos `ModelPort`: streamed text, tool calls assembled from their fragments, reported usage and a mapped finish reason. It turns the embeddings endpoint into an `EmbeddingPort` and the audio-transcriptions endpoint into a `TranscriptionPort`. It has no default URL, model or key, resolves credentials at every request and makes no network call until a model is called.

## Install

Not published yet. Once it is published:

```sh
bun add @lugos/core @lugos/provider-openai-compatible
```

## Example

```ts
import { openAICompatible } from '@lugos/provider-openai-compatible'

declare function readSecret(name: string): string // your secret store, read at each request

const provider = openAICompatible({
  name: 'my-provider',
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})
const model = provider.chat('my-chat-model') // id 'my-provider:my-chat-model'

for await (const part of model.stream({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})) {
  if (part.type === 'text-delta') console.log(part.delta)
}
```

Pass `model` to `defineAgent` from `@lugos/core` rather than streaming it yourself.

Embeddings and transcription come from the same provider:

```ts
import { openAICompatible } from '@lugos/provider-openai-compatible'

declare function readSecret(name: string): string // your secret store, read at each request
declare const recording: Uint8Array // audio bytes, for example read from a file

const provider = openAICompatible({
  name: 'my-provider',
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})
const signal = new AbortController().signal

const { embeddings, usage } = await provider
  .embedding('my-embedding-model')
  .embed({ values: ['first text', 'second text'], signal })
console.log(embeddings.length, usage?.inputTokens) // one vector per value, in input order

const { text, segments } = await provider
  .transcription('my-transcription-model')
  .transcribe({ audio: recording, mediaType: 'audio/wav', language: 'fr', signal })
console.log(text, segments.length) // segments is empty when the endpoint returns none
```

## Authentication

Credentials are supplied only by the caller, as callbacks or static headers. They are resolved before every attempt, retries included, and never reach events, `RunResult` or serialized run state.

- **Application key.** `apiKey` returns the key, synchronously or asynchronously, and is sent as `Authorization: Bearer <key>`. Read it from your secret store inside the callback.
- **Personal key per run.** Build a model with its own credentials, `provider.chat(modelId, { apiKey })`, and pass it as `RunOptions.model`. It must have the same `id` as the agent's model. The key lives only in your closure; a resumed run gets its key from the model you pass again.
- **Short-lived tokens.** An asynchronous `apiKey` or `headers` callback can fetch or refresh a token. Caching it is up to the callback. Each callback receives `{ signal }`, the request's signal, and an abort ends the model call even while it is pending.
- **Other header schemes and tenant headers.** `headers`, an object or a callback returning one, is applied after `apiKey`, so `{ 'api-key': key }` or `{ 'x-api-key': key }` works without `apiKey`. Request signing can be done in a `fetch` you pass.
- **No authentication.** Without `apiKey` and without an `authorization` header, requests carry no `Authorization` header, for local servers or trusted gateways.

Headers are merged case-insensitively in this order, a later source winning: provider `apiKey`, provider `headers`, model `apiKey`, model `headers`. The adapter sets `content-type` and `accept` last.

When a credential cannot be resolved (the callback throws or rejects, or `apiKey` returns an empty or non-string value), no request is sent and nothing is retried: the model call fails with a `ProviderError` of code `credentials_unavailable`, `retryable: false`, with the original error as `cause` and no header value in its message. In a stream, the `error` part carries `requestSent: false` when no attempt was sent, so the agent counts no usage for that model call.

```ts
import { defineAgent } from '@lugos/core'
import { openAICompatible } from '@lugos/provider-openai-compatible'

declare function readSecret(name: string): string // your secret store
declare function keyOf(userId: string): Promise<string> // your per-user key store
declare function fetchToken(signal: AbortSignal): Promise<string> // your token endpoint

// An application key, an async token, another header scheme, and a local server with no key.
const shared = openAICompatible({
  baseURL: 'https://inference.example.com/v1',
  name: 'my-provider',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})
const withToken = openAICompatible({
  baseURL: 'https://llm.example.org/v1',
  apiKey: ({ signal }) => fetchToken(signal),
})
const withHeader = openAICompatible({
  baseURL: 'https://llm.example.org/v1',
  headers: () => ({ 'api-key': readSecret('LLM_API_KEY') }),
})
const local = openAICompatible({ baseURL: 'http://localhost:8080/v1' })
console.log(withToken.chat('m').id, withHeader.chat('m').id, local.chat('m').id)

// A personal key per run: same model id, credentials of the end user.
const modelId = 'my-chat-model'
const agent = defineAgent({ name: 'assistant', model: shared.chat(modelId), budget: { maxSteps: 4 } })
const userId = 'user-42'
const run = agent.run('Say hello.', { model: shared.chat(modelId, { apiKey: () => keyOf(userId) }) })
console.log((await run.result).output)
```

## API surface

| Export | Kind | Description |
|---|---|---|
| `openAICompatible(config)` | function | Returns an `OpenAICompatibleProvider`. Throws `LugosConfigError` without an absolute `baseURL`, with an `apiKey` that is not a function, `headers` that are neither an object nor a function, an invalid `maxRetries`, an empty `name` or a `maxTokensField` other than `'max_tokens'` and `'max_completion_tokens'`. Performs no I/O. |
| `OpenAICompatibleConfig` | type | `baseURL` (required), `apiKey?` and `headers?` (the `CredentialOptions` of every model, see [Authentication](#authentication)), `name?` (id prefix, default `openai-compatible`), `fetch?` (default: `globalThis.fetch`, read at each request), `maxRetries?` (default 2), `sleep?(ms, signal)` and `random?()` (retry timing, injectable for tests), `maxTokensField?` (the chat request field that carries `maxOutputTokens`: `'max_tokens'`, the default, or `'max_completion_tokens'` for endpoints that ignore `max_tokens`). |
| `OpenAICompatibleProvider` | type | `chat(modelId, credentials?)` and `responses(modelId, credentials?)` return a `ModelPort`, `embedding(modelId, credentials?)` an `EmbeddingPort` and `transcription(modelId, credentials?)` a `TranscriptionPort`. `credentials` are `CredentialOptions` applied after the provider's, for that model only. Each `id` is `<name>:<modelId>`. Each throws `LugosConfigError` for an empty `modelId` or credentials of the wrong type. |
| `CredentialOptions` | type | `apiKey?: Resolvable<string>` (sent as `Authorization: Bearer <key>`) and `headers?` (an object, or a `Resolvable` of one), resolved at every attempt. |
| `Resolvable<T>` | type | `(options: { signal }) => T \| Promise<T>`: a value supplied by the caller at each request. |
| `ProviderError` | class | A failed exchange, carried by a stream's `error` part or thrown by `embed` and `transcribe`. It extends `LugosError` from `@lugos/core`; `code` is `'provider_error'`, or `'credentials_unavailable'` when credentials could not be resolved and no request was sent. `status` (HTTP status, `0` when no response arrived), `providerCode?` (the provider's own error code or type), `retryable`, `message`. |
| `ProviderErrorCode` | type | `'provider_error' \| 'credentials_unavailable'`. |
| `ProviderErrorOptions` | type | The `ProviderError` constructor options, `code?` defaulting to `'provider_error'`. |
| `Fetch` | type | The shape of the `fetch` function the adapter calls. |

Behaviour of `chat(modelId).stream(request)`:

- It posts to `<baseURL>/chat/completions` with `stream: true` and `stream_options: { include_usage: true }`. `responseFormat: json` becomes `response_format: { type: 'json_schema', json_schema: { name: 'output', schema } }`; `maxOutputTokens` becomes `max_tokens`.
- Network errors, 408, 409, 429 and 5xx are retried up to `maxRetries` times, after `Retry-After` (in seconds, up to 60 s), else after an exponential backoff with jitter (0.5 s doubled per retry, capped at 8 s). Other statuses are not retried. The final failure comes out as an `error` part holding a `ProviderError`, parsed from either error envelope, with `requestSent` telling whether any attempt was sent. Only the usage of the attempt that streamed is reported: tokens a provider spent on a failed attempt are not counted.
- Text deltas come out as they arrive. Tool calls, assembled by `index` and passed through unmodified (a server that sends no `index` starts a new call with each new `id`, and a fragment with neither continues the last call), and the `finish` part come at the end. Usage is the last one reported. A stream that ends without `[DONE]` and without a finish reason finishes with `{ unified: 'interrupted' }`.
- When `request.signal` aborts, iteration rejects with `signal.reason`, unwrapped, and no further part comes out. An abort is never retried.

Behaviour of `responses(modelId).stream(request)` (Open Responses 2026-04-24, [ADR 0011](../../docs/decisions/0011-open-responses-and-a2a.md)):

- It posts to `<baseURL>/responses` with the same credentials, retries, errors and `fetch` as `chat`; its id is `<name>:<modelId>`, the same as `chat`'s for the same model.
- **Stateless.** Each model call sends the whole history as input items, with `store: false`, no item ids and never `previous_response_id`. System messages go as `system` input items, never as `instructions`; tool results go as `function_call_output` items with the matching `call_id`. Function tools carry `strict: false`.
- `maxOutputTokens` is sent as `max_output_tokens` as is, even below the standard's minimum of 16: on a server that enforces that minimum, a run near the end of its budget may end with `run.error` instead of `budget`. `seed` has no field and is not sent.
- Text deltas come out as they arrive. Tool calls come out at the end of the stream, before `finish`, in output index order, each from its finished item, or assembled from its argument deltas when the item never finished; a function call found only in the terminal response's output comes after them. Arguments are passed through unmodified. Unknown events are ignored, and only the terminal event is required. After `response.completed` the finish reason is `tool-calls` when a tool call came out, else `stop`; after `response.incomplete` it is `length`, `content-filter` or `other`, from the incomplete reason; a stream that ends without a terminal event finishes `interrupted`, after any tool call it streamed.
- Reasoning items, refusals, annotations, log probabilities and cached and reasoning token counts are dropped.
- **Checked live against Scaleway Generative APIs** (2026-12-02, replayed offline by `test/acceptance/responses-live-replay.test.ts`): with `gpt-oss-120b`, its `/v1/responses` accepts the `system` input item, a tool loop with `function_call` and `function_call_output` items, a named `tool_choice` and `max_output_tokens: 8` (ending with `length`). It serves that route only for some models: a chat model such as `mistral-small-3.2-24b-instruct-2506` answers `422 route_not_supported` there, so use `chat` for it. A model's route on a given server decides which method works.

Behaviour of `embedding(modelId).embed(request)`:

- It posts `{ model, input, dimensions?, encoding_format: 'float' }` to `<baseURL>/embeddings`, with `input` in the order of `request.values` and `dimensions` only when set.
- The embeddings come back in input order, placed by each item's `index`. `usage.inputTokens` is the reported `prompt_tokens`, and `usage` is absent when none is reported.
- Retries and aborts work as for chat. A failure, or a response without exactly one vector of numbers per value, rejects with a `ProviderError`.

Behaviour of `transcription(modelId).transcribe(request)`:

- It posts a multipart form to `<baseURL>/audio/transcriptions`: `file` (the audio, typed with `mediaType` and named `audio.<extension>` after it, `audio/mpeg` giving `mp3`), `model`, `language` when set, and `response_format: 'verbose_json'`.
- It returns `text`, `language` when the endpoint reports one (as sent, for example `french`), and the `start`, `end` and `text` of each segment, or `segments: []` when none are returned.
- Retries and aborts work as for chat. A failure, or a response without `text`, rejects with a `ProviderError`.

## Non-goals

- No telemetry and no network call of its own: requests go only to the `baseURL` you pass, through the `fetch` you pass or the global one.
- No token caching, refresh or request signing of its own: those belong in your callbacks or your `fetch`.
- No default provider, model, URL or key, and no prices: the adapter reports tokens, and lugos computes no money.
- No non-streaming mode, no legacy completions endpoint, and no server-side conversation state for Open Responses (`store`, `previous_response_id`, `/responses/compact`).
- For Open Responses: no multimodal input, no hosted tools (they would make the server act on the network for lugos), no `parallel_tool_calls` or `reasoning` options, and no WebSocket mode.
- No repair of model output: invalid tool-call JSON is passed through for the agent loop to handle.
- No base64 embeddings, no timestamp granularities other than segments, and no other transcription response formats.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
