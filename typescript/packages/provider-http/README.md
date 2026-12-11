# @lugos/provider-http

> **Status: pre-alpha. Version 0.9.0 is on npm; this repository's code is ahead of it.** Milestones M1 and M2: chat, embeddings, transcription and authentication modes. Milestone M7: an Open Responses model. Milestone M8: a Messages API model, the `body` option and the base URL's query; the provider serves three wire formats. Milestone M13: cache hints documented and tested as `body` fields. Milestone M20: images and PDFs in the three formats, the `mapping_unsupported` refusal, and no HTTP redirect followed.

**Guide:** [Connecting a model endpoint](https://github.com/belenos-org/lugos/blob/main/docs/guides/provider-http.md), a task-oriented walk-through with a complete program.

**Usage tests:** [`test/usage/`](https://github.com/belenos-org/lugos/tree/main/typescript/packages/provider-http/test/usage), one complete, offline program per task (connect an agent to a chat, Open Responses or Messages endpoint, supply credentials, handle failures and retries, branch on why a model call failed, cancel a model call, bound a model call in time, add body fields, use a provider prompt cache, send a tool image through a chat endpoint, embed texts, transcribe audio), which you can copy.

## Purpose

An adapter for HTTP inference endpoints, in three wire formats. It turns a chat-completions endpoint, an Open Responses endpoint (`provider.responses`) or a Messages API endpoint (`provider.messages`, the format Anthropic defines) into a lugos `ModelPort`: streamed text, tool calls assembled from their fragments, reported usage and a mapped finish reason. The usage carries the detail counts each wire format reports: `cachedInputTokens` and `reasoningTokens` on all three, `cacheWriteInputTokens` on chat completions and the Messages API; a count the response leaves out or sets to `null` stays absent. It turns the embeddings endpoint into an `EmbeddingPort` and the audio-transcriptions endpoint into a `TranscriptionPort`. It has no default URL, model or key, resolves credentials at every request and makes no network call until a model is called.

## Install

Version 0.9.0 is on npm:

```sh
bun add @lugos/core @lugos/provider-http
```

## Example

```ts
import { httpProvider } from '@lugos/provider-http'

declare function readSecret(name: string): string // your secret store, read at each request

const provider = httpProvider({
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
import { httpProvider } from '@lugos/provider-http'

declare function readSecret(name: string): string // your secret store, read at each request
declare const recording: Uint8Array // audio bytes, for example read from a file

const provider = httpProvider({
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
import { httpProvider } from '@lugos/provider-http'

declare function readSecret(name: string): string // your secret store
declare function keyOf(userId: string): Promise<string> // your per-user key store
declare function fetchToken(signal: AbortSignal): Promise<string> // your token endpoint

// An application key, an async token, another header scheme, and a local server with no key.
const shared = httpProvider({
  baseURL: 'https://inference.example.com/v1',
  name: 'my-provider',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
})
const withToken = httpProvider({
  baseURL: 'https://llm.example.org/v1',
  apiKey: ({ signal }) => fetchToken(signal),
})
const withHeader = httpProvider({
  baseURL: 'https://llm.example.org/v1',
  headers: () => ({ 'api-key': readSecret('LLM_API_KEY') }),
})
const local = httpProvider({ baseURL: 'http://localhost:8080/v1' })
console.log(withToken.chat('m').id, withHeader.chat('m').id, local.chat('m').id)

// A personal key per run: same model id, credentials of the end user.
const modelId = 'my-chat-model'
const agent = defineAgent({ name: 'assistant', model: shared.chat(modelId), budget: { maxSteps: 4 } })
const userId = 'user-42'
const run = agent.run('Say hello.', { model: shared.chat(modelId, { apiKey: () => keyOf(userId) }) })
console.log((await run.result).output)
```

## Bring your own endpoint

The adapter works with any endpoint that speaks one of its three formats, wherever it runs:

- **A base URL with a query**, such as `https://h.example/openai/deployments/d?api-version=2024-10-21`: the query is kept after each path. A fragment is refused.
- **Any header scheme**: `headers: { 'api-key': key }` without `apiKey`, a tenant header, or `x-api-key` for a server that wants it.
- **Expiring tokens**: `apiKey` and `headers` are callbacks resolved at every attempt, retries included.
- **Request signing**: in a `fetch` you pass; it sees the final body, provider data and `body` fields included.
- **No key**: a local server gets no `Authorization` header.
- **Your own port**: a `ModelPort` you write yourself, in about twenty lines, drives an agent like this adapter's; `modelPortContract` from `@lugos/testing/contracts` checks it.

Give each endpoint its own `name`: it prefixes model ids and names the `source` of the provider data each model sends back.

## Body fields and caller identity

`body` adds the caller's fields to the body of every model call (chat, Open Responses and Messages), on the provider and per model, as an object or a `Resolvable` of one, resolved at every attempt like `headers`. A later source wins, shallowly: the provider's, then the model's. Its uses: `safety_identifier`, `prompt_cache_key` and `metadata`, `include: ['reasoning.encrypted_content']` (see the Open Responses section), and any field a server adds. Embeddings and transcription do not take it.

The fields a model sets are **reserved**: a static `body` holding one throws `LugosConfigError` when the model is built, and a callback returning one ends the model call with an `error` part holding a `LugosConfigError` that names the field, with nothing sent for that attempt. A callback that throws gives `credentials_unavailable`, not retried.

- chat: `model`, `messages`, `stream`, `stream_options`, `n`, `tools`, `tool_choice`, `response_format`, `max_tokens`, `max_completion_tokens`, `temperature`, `seed`;
- Open Responses: `model`, `input`, `tools`, `tool_choice`, `text`, `max_output_tokens`, `temperature`, `stream`, `store`, `previous_response_id`, `conversation`, `background`;
- Messages: `model`, `system`, `messages`, `tools`, `tool_choice`, `output_config.format`, `max_tokens`, `stream`, `temperature`, `top_p`, `top_k`. `output_config` itself is open: `body: { output_config: { effort: 'high' } }` sets the effort, and lugos adds `format` to it for a JSON response format.

For the Messages API, a user id goes in `metadata.user_id`: `body: { metadata: { user_id: hashed } }`.

**Identity is the caller's.** lugos fills no identity field and no identity header on its own. To tell the provider which end user or agent a model call is for, pass it in `headers` or `body` on a per-run model, so it lives only in your closure. A user id sent to a provider is **personal data**: send an opaque or hashed id, never a name, email address or phone number, as the formats themselves advise.

```ts
import { defineAgent } from '@lugos/core'
import { httpProvider } from '@lugos/provider-http'

declare function hashOf(userId: string): string

const provider = httpProvider({
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => 'key',
  body: { metadata: { app: 'support-desk' } },
})
const agent = defineAgent({ name: 'desk', model: provider.chat('m'), budget: { maxSteps: 4 } })

// Per run: this user's hashed id goes with every model call of this run only.
export const runFor = (userId: string, input: string) =>
  agent.run(input, {
    model: provider.chat('m', { body: () => ({ safety_identifier: hashOf(userId) }) }),
  })
```

## Cache hints

Prompt caching is asked through `body`; lugos adds no cache field of its own and no source line is specific to it.

- **Messages API:** `body: { cache_control: { type: 'ephemeral' } }` at the top level asks for automatic caching, which places the breakpoint on the last cacheable block. Cache reads and writes come back as `cachedInputTokens` and `cacheWriteInputTokens`, parts of `inputTokens`.
- **Chat completions and Open Responses:** `body: { prompt_cache_key }` routes requests that share a prefix together (at most 64 characters on Open Responses). Cached reads come back as `cachedInputTokens`.
- **A key per tenant** goes in a per-run model built with its own `body`, from the same model name so that it keeps the agent model's id: `agent.run(input, { model: provider.chat('m', { body: { prompt_cache_key: tenantKey } }) })`.
- **What breaks a cached prefix:** any change to the system prompt, the tools or an earlier message. Compaction and per-step tool selection (`@lugos/context`) change them, so compact in chunks rather than at every step, and keep the tool list stable where caching matters more than a shorter list.
- **Not yet:** a cache mark on one message (a per-message breakpoint) has no vendor-neutral form in lugos; it is a follow-up.

## Images and files

The core's image parts (PNG, JPEG, GIF, WebP) and file parts (PDF), in a user message or in tool content ([ADR 0025](https://github.com/belenos-org/lugos/blob/main/docs/decisions/0025-multimodal-message-parts.md)), map to each format. An inline part is sent as its base64 `data`, in a data URL (`data:<mediaType>;base64,<data>`) where the format takes one; a URL part is sent as its URL, and **the provider's server fetches it**: that host sees the request, and the adapter never fetches it itself.

| Part | Chat Completions | Open Responses | Messages API |
|---|---|---|---|
| Image | `image_url { url }`: the URL or a data URL | `input_image { image_url }`: the URL or a data URL | `image` with a `base64` source (raw base64 and `media_type`) or a `url` source |
| PDF | `file { file_data, filename? }`, a data URL; a PDF by URL is refused | `input_file { file_data, filename? }` (a data URL) or `{ file_url }` | `document` with a `base64` or `url` source, `title` from `filename` |
| Tool content | refused | `function_call_output.output` as a list: an `input_text` holding the output's text, then one item per part | `tool_result.content`: a text block holding the output's text, then one block per part |

A user message of one text part stays a string in Chat Completions; no image `detail` is sent. The Chat Completions `file_data` form is inferred from the Open Responses one, as OpenAI's "File inputs" guide (read on 10 December 2026) shows no base64 example for Chat Completions; no live model call checked it.

**Chat Completions refuses what it cannot carry.** A chat `tool` message holds text only, and `file` has no URL form, so a request with tool content or a PDF by URL is refused before anything is sent: the stream's one `error` part holds a `ProviderError` coded `mapping_unsupported`, status 0, not retryable, with `requestSent: false`, so the run is not charged and ends with `run.error`. With tool content, the tool has already run, side effects included. Nothing is moved silently to a `user` message. The remedy is yours: a `prepareModel` middleware that sends each tool content result as its JSON `output` alone, or a Responses or Messages endpoint, which carries the image:

```ts
import type { Middleware } from '@lugos/core'

/** Each tool content result goes to the model as its JSON output alone. */
export const outputOnly: Middleware = {
  prepareModel: (_ctx, request) => ({
    tools: request.tools,
    messages: request.messages.map((message) =>
      message.role !== 'tool'
        ? message
        : {
            role: 'tool',
            content: message.content.map(({ content: _parts, ...result }) =>
              result.kind === 'content' ? { ...result, kind: 'value' } : result,
            ),
          },
    ),
  }),
}
```

**Limits are the provider's.** The adapter caps no size. As read on 10 December 2026 (ADR 0025): the vendored Open Responses schema allows an `image_url` of at most 20,971,520 characters and a `file_data` of at most 33,554,432; Chat Completions takes PDF files only; servers set their own byte, page and image-count limits, and answer a request that exceeds them with an HTTP error, coded as [Error codes](#error-codes) says. Some servers take inline data only: Messages API endpoints on Amazon Bedrock and Google-managed Vertex AI accept base64 sources, not URL sources, so send inline parts there. No part refers to a file stored at the provider (`file_id`, the Messages `file` source).

## Time limits

lugos sets no time limit by default ([ADR 0022](../../../docs/decisions/0022-rust-http-transport.md), amended on 11 December 2026): a model call waits for a silent endpoint until its signal aborts. Bound a run with its signal, and opt in to two limits per attempt:

```ts
import { defineAgent } from '@lugos/core'
import { httpProvider } from '@lugos/provider-http'

declare function readSecret(name: string): string // your secret store, read at each request

const provider = httpProvider({
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
  timeoutMs: 30_000, // the longest wait for the response headers of each attempt
  idleTimeoutMs: 15_000, // the longest gap between two chunks of a streamed reply
})
const agent = defineAgent({
  name: 'assistant',
  model: provider.chat('my-chat-model'),
  budget: { maxSteps: 4 },
})

// The deadline of the whole run: at 2 minutes, the run ends with stop reason `aborted`.
const result = await agent.run('Say hello.', { signal: AbortSignal.timeout(120_000) }).result
```

- `timeoutMs` bounds each attempt of every request (model calls, `embed`, `transcribe`) until its response headers arrive. A silent attempt fails as a `ProviderError` `provider_error` of status 0, `retryable`, with the message `Timed out: no response within <ms> ms`, and is retried like a network error, up to `maxRetries`.
- `idleTimeoutMs` bounds each wait for the next chunk of a model call's streamed reply, the first one included. The model call then ends with an `error` part holding a `ProviderError` of status 0, `retryable`, with the message `Timed out: no data for <ms> ms`, after the parts already read; the body is cancelled. A reply that has started is not retried.
- Both are measured with the provider's `sleep(ms, signal)`, so a test can drive them without a clock; the wait is ended through its signal as soon as the response or the chunk arrives.
- The run's signal remains the only bound on the whole run: a run of many steps, or a tool that never returns, is ended by `AbortSignal.timeout(ms)` or your own `AbortController`.

## API surface

| Export | Kind | Description |
|---|---|---|
| `httpProvider(config)` | function | Returns an `HttpProvider`. Throws `LugosConfigError` without an absolute `baseURL` or with one holding a fragment, with an `apiKey` that is not a function, `headers` that are neither an object nor a function, an invalid `maxRetries`, an empty `name`, a `maxTokensField` other than `'max_tokens'` and `'max_completion_tokens'`, or a `timeoutMs` or `idleTimeoutMs` that is not a positive number. Performs no I/O. |
| `HttpProviderConfig` | type | `baseURL` (required; its query, such as `?api-version=…`, is kept after each path), `body?` (see [Body fields](#body-fields-and-caller-identity)), `apiKey?` and `headers?` (the `CredentialOptions` of every model, see [Authentication](#authentication)), `name?` (id prefix, default `openai-compatible`), `fetch?` (default: `globalThis.fetch`, read at each request; every request passes `redirect: 'manual'`, so a redirect fails after one request with a `ProviderError` `provider_error` of its 3xx status, or 0 for a browser's opaque redirect, never retried: give `baseURL` the endpoint's final URL), `maxRetries?` (default 2), `timeoutMs?` and `idleTimeoutMs?` (opt-in time limits, none by default, see [Time limits](#time-limits)), `sleep?(ms, signal)` and `random?()` (retry timing and the time limits' measure, injectable for tests), `maxTokensField?` (the chat request field that carries `maxOutputTokens`: `'max_tokens'`, the default, or `'max_completion_tokens'` for endpoints that ignore `max_tokens`). |
| `HttpProvider` | type | `chat(modelId, options?)`, `responses(modelId, options?)` and `messages(modelId, { maxTokens, ...options })` return a `ModelPort`, `embedding(modelId, credentials?)` an `EmbeddingPort` and `transcription(modelId, credentials?)` a `TranscriptionPort`. `options` (`ModelOptions`) and `credentials` are applied after the provider's, for that model only. Each `id` is `<name>:<modelId>`. Each throws `LugosConfigError` for an empty `modelId`, credentials of the wrong type, or a static `body` (the provider's or the model's) that is not an object or sets a reserved field. |
| `ModelOptions` | type | `CredentialOptions` and `body?: BodyOption`. |
| `ResponsesOptions` | type | `ModelOptions` and `reasoningText?: boolean` (default `false`): keep a reasoning item's raw text and send it back, outside the 2026-04-24 schema (see the Open Responses section). |
| `MessagesOptions` | type | `ModelOptions` and `maxTokens`, a required positive integer: `messages` throws `LugosConfigError` without it. |
| `JsonObject`, `MaxTokensField` | types | A JSON object, as `BodyOption` takes it; the values of `maxTokensField`. |
| `BodyOption` | type | `Readonly<JsonObject> \| Resolvable<Readonly<JsonObject>>`: fields added to a model call's body. |
| `CredentialOptions` | type | `apiKey?: Resolvable<string>` (sent as `Authorization: Bearer <key>`) and `headers?` (an object, or a `Resolvable` of one), resolved at every attempt. |
| `Resolvable<T>` | type | `(options: { signal }) => T \| Promise<T>`: a value supplied by the caller at each request. |
| `ProviderError` | class | A failed exchange, carried by a stream's `error` part or thrown by `embed` and `transcribe`. It extends `LugosError` from `@lugos/core`; `code` is `'context_overflow'`, `'rate_limited'`, `'quota_exceeded'` or `'overloaded'` when the wire format signals it (see [Error codes](#error-codes)), `'credentials_unavailable'` when credentials or body fields could not be resolved and no request was sent, `'mapping_unsupported'` when the wire format cannot carry a part of the request and nothing was sent (see [Images and files](#images-and-files)), else `'provider_error'`. `status` (HTTP status, `0` when no response arrived), `providerCode?` (the provider's own error code or type, kept raw), `retryable` (whether a later attempt may succeed), `message`. |
| `ProviderErrorCode` | type | `'provider_error' \| 'credentials_unavailable' \| 'mapping_unsupported' \| 'context_overflow' \| 'rate_limited' \| 'quota_exceeded' \| 'overloaded'`. |
| `ProviderErrorOptions` | type | The `ProviderError` constructor options, `code?` defaulting to `'provider_error'`, and `retryable?`, which overrides the value derived from the code and the status. |
| `Fetch` | type | The shape of the `fetch` function the adapter calls. |

### Error codes

The same rules code every failure, on the three wire formats and for `embed` and `transcribe`. The error's `code`, `type` and `details.error_code` are read apart, in this order:

| Code | When | `retryable` |
|---|---|---|
| `quota_exceeded` | `code` or `type` `insufficient_quota` or ending in `_spend_limit_exceeded`, or `details.error_code` `enforced_spend_limit_reached`: the user must act, so it is never retried, even on a 429 | false |
| `context_overflow` | `code` or `type` `context_length_exceeded`, or a 400 whose message begins `prompt is too long` | false |
| `rate_limited` | status 429, or `code` or `type` `rate_limit_error`, `rate_limit_exceeded` or `too_many_requests` | true |
| `overloaded` | status 529, or `code` or `type` `overloaded_error` or `server_is_overloaded` | true |
| `provider_error` | anything else, a 503 without one of these codes included | by status, as above |

A response with the header `x-should-retry: false` is not retryable and not retried, whatever its code. An error event inside a 200 stream is never retried by the provider, but its `retryable` still tells a caller that another attempt, or another model, may succeed. A refusal is not an error: it stays the finish reason `content-filter`.

Behaviour of `chat(modelId).stream(request)`:

- It posts to `<baseURL>/chat/completions` with `stream: true` and `stream_options: { include_usage: true }`. `responseFormat: json` becomes `response_format: { type: 'json_schema', json_schema: { name: 'output', schema } }`; `maxOutputTokens` becomes `max_tokens`.
- An assistant message's provider data is never sent: Chat Completions has no field for it.
- Network errors, 408, 409, 429 and 5xx are retried up to `maxRetries` times, after `Retry-After` (in seconds, up to 60 s), else after an exponential backoff with jitter (0.5 s doubled per retry, capped at 8 s). Other statuses are not retried, and neither is a failure coded `quota_exceeded` or `context_overflow`, nor a response carrying `x-should-retry: false`. The final failure comes out as an `error` part holding a `ProviderError`, parsed from either error envelope and coded as [Error codes](#error-codes) says, with `requestSent` telling whether any attempt was sent. Only the usage of the attempt that streamed is reported: tokens a provider spent on a failed attempt are not counted.
- Text deltas come out as they arrive. Tool calls, assembled by `index` and passed through unmodified (a server that sends no `index` starts a new call with each new `id`, and a fragment with neither continues the last call), and the `finish` part come at the end. Usage is the last one reported. A stream that ends without `[DONE]` and without a finish reason finishes with `{ unified: 'interrupted' }`.
- When `request.signal` aborts, iteration rejects with `signal.reason`, unwrapped, and no further part comes out. An abort is never retried.

Behaviour of `responses(modelId).stream(request)` (Open Responses 2026-04-24, [ADR 0011](../../../docs/decisions/0011-open-responses-and-a2a.md)):

- It posts to `<baseURL>/responses` with the same credentials, retries, errors and `fetch` as `chat`; its id is `<name>:<modelId>`, the same as `chat`'s for the same model.
- **Stateless.** Each model call sends the whole history as input items, with `store: false`, no item ids and never `previous_response_id`. System messages go as `system` input items, never as `instructions`; tool results go as `function_call_output` items with the matching `call_id`. Function tools carry `strict: false`.
- `maxOutputTokens` is sent as `max_output_tokens` as is, even below the standard's minimum of 16: on a server that enforces that minimum, a run near the end of its budget may end with `run.error` instead of `budget`. `seed` has no field and is not sent.
- Text deltas come out as they arrive. Tool calls come out at the end of the stream, before `finish`, in output index order, each from its finished item, or assembled from its argument deltas when the item never finished; a function call found only in the terminal response's output comes after them. Arguments are passed through unmodified. Unknown events are ignored, and only the terminal event is required. After `response.completed` the finish reason is `tool-calls` when a tool call came out, else `stop`; after `response.incomplete` it is `length`, `content-filter` or `other`, from the incomplete reason; a stream that ends without a terminal event finishes `interrupted`, after any tool call it streamed.
- **Reasoning items** ([ADR 0012](../../../docs/decisions/0012-open-model-boundary.md), section 3b). A finished `reasoning` item that carries `encrypted_content` comes out as a `provider-data` part with `source` `open-responses/<name>`, and is sent back at the next model call as `{ type: 'reasoning', summary, encrypted_content }`, without its id or its raw `content`, at its place among the message and function calls. Servers send `encrypted_content` only when asked: set `body: { include: ['reasoning.encrypted_content'] }`. A reasoning item without it is dropped, unless the model sets `reasoningText` (below). Only provider data whose `source` is this provider's is sent back, so give each endpoint its own `name`: two providers left at the default `name` would send each other their reasoning items.
- **Raw reasoning text, opt-in.** Some servers refuse `include` and return reasoning as raw `reasoning_text` content instead. `responses(modelId, { reasoningText: true })` keeps that text as provider data and sends it back as the item's `content`, so the model keeps its reasoning across a tool loop. The 2026-04-24 input schema allows no reasoning `content`, so set it only for a server known to accept it. Without the option the text is not kept at all: not in the run's history, not in what hooks see.
- Refusals, annotations, log probabilities and cached and reasoning token counts are dropped.
- **Checked live against Scaleway Generative APIs** (2026-12-02, replayed offline by `test/conformance/responses-live-replay.test.ts`): with `gpt-oss-120b`, its `/v1/responses` accepts the `system` input item, a tool loop with `function_call` and `function_call_output` items, a named `tool_choice` and `max_output_tokens: 8` (ending with `length`). It serves that route only for some models: a chat model such as `mistral-small-3.2-24b-instruct-2506` answers `422 route_not_supported` there, so use `chat` for it. A model's route on a given server decides which method works.

Behaviour of `messages(modelId, { maxTokens }).stream(request)` (Messages API, version `2026-10-21`, [ADR 0012](../../../docs/decisions/0012-open-model-boundary.md), section 3):

- It posts to `<baseURL>/messages` with the same credentials, retries, errors and `fetch` as `chat`, and `anthropic-version: 2026-10-21`, set after your headers: the version is the wire format, so a caller's `anthropic-version` header is replaced. `apiKey` goes as `Authorization: Bearer`; a server that wants `x-api-key` gets it through `headers`. Send one credential, not both.
- System messages join `system` in order; tool results go as `tool_result` blocks in a `user` message, a string output as is and other JSON as its text, with `is_error: true` for a tool error; tool calls go as `tool_use` blocks with their input parsed (an input that is not a JSON object is sent as `{}`). `toolChoice` `required` becomes `any`, a named tool `{ type: 'tool', name }`; a JSON response format becomes `output_config.format`.
- `max_tokens` is `maxTokens`, or the request's `maxOutputTokens` when smaller. `temperature` is not sent, because this version refuses it on every model, and `seed` has no field.
- Text deltas come out as they arrive; a tool call at the end of its block, its `partial_json` deltas joined and passed through (no delta gives `{}`). A `thinking` or `redacted_thinking` block comes out at its end as a `provider-data` part with `source` `messages/<name>`, and is sent back unchanged at the next model call, at its place among the text and the tool calls. The text of a reply goes back as one block, so a thinking block that came between two text blocks goes back after the joined text. `ping`, `citations_delta` and unknown events are ignored; an `error` event ends the stream with an `error` part.
- The finish reason: `end_turn` and `stop_sequence` give `stop`, `tool_use` gives `tool-calls`, `max_tokens` and `model_context_window_exceeded` give `length`, `refusal` gives `content-filter`, any other reason `other`, each with `raw`. `pause_turn` gives `interrupted`: the reply is unfinished, so the run ends with `model_incomplete` rather than taking it as the answer. A stream without `message_stop` finishes `interrupted`.
- Usage: `inputTokens` is `input_tokens` plus `cache_creation_input_tokens` and `cache_read_input_tokens` (a null count read as 0), every token read counting toward the budget; `outputTokens` is the last `message_delta`'s count.
- **Current models' defaults.** Thinking is on by default and counts toward `max_tokens`, so a budget-lowered limit can end a reply with `length`. Some models refuse forced tool use (`any` or a named tool, so lugos's `required` and a named tool) with a 400, which ends the run with `run.error`.

Behaviour of `embedding(modelId).embed(request)`:

- It posts `{ model, input, dimensions?, encoding_format: 'float' }` to `<baseURL>/embeddings`, with `input` in the order of `request.values` and `dimensions` only when set.
- The embeddings come back in input order, placed by each item's `index`. `usage.inputTokens` is the reported `prompt_tokens`, and `usage` is absent when none is reported.
- Retries and aborts work as for chat. A failure, or a response without exactly one vector of numbers per value, rejects with a `ProviderError`.

Behaviour of `transcription(modelId).transcribe(request)`:

- It posts a multipart form to `<baseURL>/audio/transcriptions`: `file` (the audio, typed with `mediaType` and named `audio.<extension>` after it, `audio/mpeg` giving `mp3`), `model`, `language` when set, and `response_format: 'verbose_json'`.
- It returns `text`, `language` when the endpoint reports one (as sent, for example `french`), and the `start`, `end` and `text` of each segment, or `segments: []` when none are returned.
- Retries and aborts work as for chat. A failure, or a response without `text`, rejects with a `ProviderError`.

## Non-goals

- No telemetry and no network call of its own: requests go only to the `baseURL` you pass, through the `fetch` you pass or the global one, and no HTTP redirect is followed. The adapter never fetches a part's URL: the provider's server does.
- No token caching, refresh or request signing of its own: those belong in your callbacks or your `fetch`.
- No default provider, model, URL or key, and no prices: the adapter reports tokens, and lugos computes no money.
- No non-streaming mode, no legacy completions endpoint, and no server-side conversation state for Open Responses (`store`, `previous_response_id`, `/responses/compact`).
- No provider file ids and no upload endpoint; no audio or video parts.
- For Open Responses: no hosted tools (they would make the server act on the network for lugos), no `parallel_tool_calls` or `reasoning` options, and no WebSocket mode.
- For the Messages API: no thinking or effort option (set them through `body`), no per-message cache marks (the top-level `cache_control` goes through `body`), citations, server tools, no batches or token counting, and no continuation of a paused turn.
- No repair of model output: invalid tool-call JSON is passed through for the agent loop to handle.
- No base64 embeddings, no timestamp granularities other than segments, and no other transcription response formats.

## Licence

CeCILL-C v1.0 (`CECILL-C`). See the repository's `LICENSE` file.
