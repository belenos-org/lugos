# Guide: connect a model endpoint with `@lugos/provider-http`

This guide connects the order assistant of the [core guide](core.md) to an HTTP inference endpoint, with a key the application supplies at each request. The reference for every option, wire format and behaviour is the [`@lugos/provider-http` README](../../typescript/packages/provider-http/README.md).

## The problem

The assistant so far ran on a scripted model. In production it must talk to an inference endpoint: a hosted service, a server in your own data centre, or a local one. lugos has no default endpoint, model or key, and resolves no model name to a remote service: every outbound request goes to the `baseURL` you pass, with credentials you supply.

`httpProvider` turns an endpoint into ports: `chat(modelId)` for a chat-completions endpoint, `responses(modelId)` for an Open Responses endpoint, `messages(modelId, { maxTokens })` for a Messages API endpoint (the format Anthropic defines), and `embedding` and `transcription` for the other two kinds of model. Each returns a `ModelPort` (or an `EmbeddingPort`, a `TranscriptionPort`) that an agent takes like any other.

To keep this guide offline, the endpoint is an in-memory server: a function with the shape of `fetch` that answers in the chat-completions streaming format. In your application you leave `fetch` out and the adapter uses the global one.

## A complete program

```ts runnable
import { defineAgent, type Tool } from '@lugos/core'
import { type Fetch, httpProvider } from '@lugos/provider-http'

// Your secret store, read at every request. Here a fake value; never a real key in code.
const secrets = new Map([['INFERENCE_API_KEY', 'fake-key-for-the-guide']])
const readSecret = (name: string): string => secrets.get(name) ?? ''

// An in-memory chat-completions server standing in for the network.
const chunk = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
const endpoint: Fetch = async (input, init) => {
  const request = new Request(input, init)
  if (request.headers.get('authorization') !== 'Bearer fake-key-for-the-guide') {
    return new Response(JSON.stringify({ error: { message: 'invalid key', type: 'auth' } }), { status: 401 })
  }
  const body = await request.json()
  const sawTool = body.messages.some((message: { role: string }) => message.role === 'tool')
  const events = sawTool
    ? [
        chunk({ choices: [{ index: 0, delta: { content: 'Order A-1001 has shipped.' }, finish_reason: null }] }),
        chunk({
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 150, completion_tokens: 6 },
        }),
      ]
    : [
        chunk({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', type: 'function', function: { name: 'order_status', arguments: '{"orderId":"A-1001"}' } },
                ],
              },
              finish_reason: null,
            },
          ],
        }),
        chunk({
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 100, completion_tokens: 12 },
        }),
      ]
  return new Response([...events, 'data: [DONE]\n\n'].join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const provider = httpProvider({
  name: 'shop-inference',
  baseURL: 'https://inference.example.com/v1',
  apiKey: () => readSecret('INFERENCE_API_KEY'),
  fetch: endpoint, // leave it out in production: the adapter then uses the global fetch
})

const orderStatus: Tool = {
  name: 'order_status',
  description: 'Look up the delivery status of an order by its id.',
  inputSchema: { type: 'object', properties: { orderId: { type: 'string' } }, required: ['orderId'] },
  effect: 'read',
  execute: () => ({ orderId: 'A-1001', status: 'shipped' }),
}
const assistant = defineAgent({
  name: 'order-assistant',
  instructions: 'Answer questions about orders with order_status.',
  model: provider.chat('support-model'),
  tools: [orderStatus],
  budget: { maxSteps: 4, maxOutputTokens: 1_000 },
})

const run = assistant.run('Where is order A-1001?')
for await (const event of run) {
  if (event.type === 'run.started') console.log('model', event.model) // 'shop-inference:support-model'
  if (event.type === 'tool.call') console.log('tool call', event.call.name, event.call.input)
}
const result = await run.result
console.log(result.stopReason, result.output, result.usage)
// 'end' 'Order A-1001 has shipped.' { inputTokens: 250, outputTokens: 18 }
if (result.output !== 'Order A-1001 has shipped.') throw new Error('unexpected output')
```

## The steps

1. **The credential.** `apiKey` is a callback, not a string. The adapter calls it before every attempt, retries included, and sends its value as `Authorization: Bearer <key>`. Read the key from your secret store inside the callback, so a rotated key takes effect at once and the key never sits in a configuration object. A key never reaches events, results or the serialized run state.
2. **The provider.** `httpProvider` checks its configuration and performs no I/O. `baseURL` is required and absolute; `name` prefixes every model id (`shop-inference:support-model`) and names the source of the provider data a model sends back, so give each endpoint its own name.
3. **The model.** `provider.chat('support-model')` returns a `ModelPort`. Nothing is sent until the agent makes a model call. The agent's budget carries over: the request asks for at most the output tokens left, as `max_tokens`.
4. **The model calls.** The first request carries the system message, the user's question and the tool's JSON Schema. The server streams a tool call in fragments; the adapter assembles them and yields one `tool-call` part, passed through unmodified, and a `finish` part with the reported usage. The agent runs the tool and makes a second model call, which carries the tool result in a `tool` message; the server answers in text.
5. **Usage.** The adapter reports the tokens the server counted for each model call; the run sums them (250 input, 18 output). A count the server does not report is charged at its worst case and marked `estimated`. The detail counts each wire format reports also come through: input tokens served from the provider's prompt cache (`cachedInputTokens`), written to it (`cacheWriteInputTokens`) and output tokens spent on reasoning (`reasoningTokens`); a detail the server does not send is absent.
6. **Other formats.** For an Open Responses endpoint, use `provider.responses(modelId)`; for a Messages API endpoint, `provider.messages(modelId, { maxTokens: 1024 })`. The agent does not change: only the port does.

**A key per user.** When each user brings their own key, build a model for the run with the same model id and that user's credentials, and pass it as `RunOptions.model`. The key then lives only in your closure:

```ts
import { defineAgent } from '@lugos/core'
import { httpProvider } from '@lugos/provider-http'

declare function keyOf(userId: string): Promise<string> // your per-user key store

const provider = httpProvider({ name: 'shop-inference', baseURL: 'https://inference.example.com/v1' })
const assistant = defineAgent({ name: 'order-assistant', model: provider.chat('support-model'), budget: { maxSteps: 4 } })

export const answerFor = (userId: string, question: string) =>
  assistant.run(question, { model: provider.chat('support-model', { apiKey: () => keyOf(userId) }) })
```

### Use a provider's prompt cache

Cache hints are `body` fields, which the adapter sends as you give them: the Messages API's top-level `cache_control: { type: 'ephemeral' }` (automatic caching of the longest cacheable prefix), and `prompt_cache_key` on chat completions and Open Responses (at most 64 characters there), which routes requests that share a prefix together. A key per tenant goes in a per-run model built with its own `body`, from the same model id. Cached reads come back as `cachedInputTokens`, a part of `inputTokens`.

```ts runnable
import { defineAgent } from '@lugos/core'
import { type Fetch, httpProvider, type JsonObject } from '@lugos/provider-http'

// An in-memory chat-completions server standing in for the network; it reports a cached prefix.
const bodies: JsonObject[] = []
const endpoint: Fetch = async (input, init) => {
  bodies.push(await new Request(input, init).json())
  const events = [
    { choices: [{ index: 0, delta: { content: 'Paris.' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 904, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 900 } } },
  ]
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const provider = httpProvider({ name: 'city-guide', baseURL: 'https://inference.example.com/v1', fetch: endpoint })
const guide = defineAgent({
  name: 'city-guide',
  instructions: 'You answer questions about the city guide below. …',
  model: provider.chat('guide-model'),
  budget: { maxSteps: 2 },
})

// One key per tenant, in a per-run model with the agent model's id.
const forTenant = (tenant: string) => provider.chat('guide-model', { body: { prompt_cache_key: `city-guide-${tenant}` } })
const result = await guide.run('What is the capital of France?', { model: forTenant('tenant-a') }).result

if (bodies[0]?.prompt_cache_key !== 'city-guide-tenant-a') throw new Error('no cache key sent')
if (result.usage.cachedInputTokens !== 900) throw new Error('cached reads not reported')
```

For a Messages API model, pass `body: { cache_control: { type: 'ephemeral' } }` to `provider.messages(modelId, { maxTokens, body })`; per-message breakpoints are not offered. A cached prefix holds only while the system message, the tools and the earlier messages stay the same: compaction, per-step tool selection and a redaction changed mid-run each change it. Compact in chunks, keep the tool list stable, and redact the same way from the run's first request (the [context guide](context.md)).

## Failure cases

A failed exchange is a value: the model call ends with an `error` part holding a `ProviderError`, and the run ends with `run.error`. Only a broken configuration throws.

```ts runnable
import { defineAgent, LugosConfigError } from '@lugos/core'
import { type Fetch, httpProvider } from '@lugos/provider-http'

let requests = 0
const answer = (status: number) => {
  const events = [
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\n`,
    'data: [DONE]\n\n',
  ]
  return status === 200
    ? new Response(events.join(''), { headers: { 'content-type': 'text/event-stream' } })
    : new Response(JSON.stringify({ error: { message: 'unavailable', code: 'busy' } }), { status })
}
// The server is down once (503), then answers with a reply cut short by its token limit.
const flaky: Fetch = async () => answer(++requests === 1 ? 503 : 200)
const refusing: Fetch = async () => {
  requests += 1
  return new Response(JSON.stringify({ error: { message: 'invalid key', type: 'auth' } }), { status: 401 })
}

const agentOn = (fetch: Fetch, apiKey: () => string) =>
  defineAgent({
    name: 'assistant',
    model: httpProvider({
      name: 'guide',
      baseURL: 'https://inference.example.com/v1',
      apiKey,
      fetch,
      sleep: async () => {}, // no real wait between retries, for the example
    }).chat('support-model'),
    budget: { maxSteps: 2 },
  })

// 401: not retried; the run ends with run.error and the provider's error.
const rejected = await agentOn(refusing, () => 'wrong-key').run('Hi').result
console.log(rejected.error) // { name: 'ProviderError', code: 'provider_error', message: … }

// 503 is retried; the second attempt streams a reply cut short ('length'): not an answer.
requests = 0
const cut = await agentOn(flaky, () => 'fake-key').run('Hi').result
console.log(requests, cut.error?.code) // 2 'model_incomplete'

// A key that cannot be resolved: nothing is sent, nothing is retried, no usage is counted.
requests = 0
const noKey = await agentOn(refusing, () => {
  throw new Error('secret store unreachable')
}).run('Hi').result
console.log(requests, noKey.error?.code, noKey.usage) // 0 'credentials_unavailable' { inputTokens: 0, outputTokens: 0 }

// A broken configuration throws at once.
try {
  httpProvider({ baseURL: 'inference.example.com' })
} catch (error) {
  if (error instanceof LugosConfigError) console.log(error.code) // 'config_invalid'
}
```

- **An HTTP error** (`ProviderError`, code `provider_error`): `status` holds the HTTP status (0 when no response arrived), `providerCode` the server's own code, and `retryable` whether it was worth retrying. The run ends with `run.error`; `result` resolves.
- **Why it failed**, when the wire format says so, in the error's `code`, the same for a failed response and an error inside the stream: `context_overflow` (the prompt is too long for the model: shorten it, not retried), `rate_limited` (retried), `quota_exceeded` (a quota or spend limit is spent: not retried, since waiting will not help) and `overloaded` (retried). A bare 503 stays `provider_error`. Branch on `run.error.code` to trim the history, switch models or tell the user.
- **Retries**: network errors, 408, 409, 429 and 5xx are retried up to `maxRetries` times (default 2), after `Retry-After` or an exponential backoff. Other statuses and aborts are never retried, nor is a spent quota (`quota_exceeded`, although a 429) or a failed response sent with `x-should-retry: false`. The agent loop itself never retries; `fallbackModel` in the [models guide](models.md) moves a failed model call to another model.
- **`credentials_unavailable`**: the `apiKey` or `headers` callback threw, or returned an empty key. No request is sent, nothing is retried, and the model call is not charged. The error message never holds a header value.
- **`model_incomplete`**: the server ended the reply with `length`, a content filter or no finish reason at all. The reply is charged but is not an answer.
- **Invalid tool-call input**: the adapter passes the model's text through unmodified; the agent loop turns invalid JSON into an `input_invalid` tool result, as in the [core guide](core.md).
- **`LugosConfigError`**: a `baseURL` that is not absolute or holds a fragment (in Python, also one holding credentials, `user:password@`: supply them through `api_key` or headers), an `apiKey` that is not a function, an empty model id, or a `body` field that the adapter sets itself.

## Next guide

The assistant now answers from a tool. The [rag guide](rag.md) lets it answer from your documents, with retrieval, mandatory filters and citations.
