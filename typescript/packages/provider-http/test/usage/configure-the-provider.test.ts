// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: point the provider at your endpoint, wherever it runs, and name it. `baseURL` is
// required (there is no default) and may carry a query such as `?api-version=…`, kept after each
// path; `name` prefixes every model id. Building the provider and its models sends nothing; a
// broken configuration throws `LugosConfigError` at once. Guide: docs/guides/provider-http.md,
// "The steps" (2, 3); the package README, "Bring your own endpoint".
import { LugosConfigError, type ModelStreamPart } from '@lugos/core'
import {
  type Fetch,
  type HttpProvider,
  type HttpProviderConfig,
  httpProvider,
} from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

/** An endpoint for every route the provider uses, keeping each URL it is sent. */
function endpoint() {
  const urls: string[] = []
  const fetch: Fetch = async (input, init) => {
    const { url } = new Request(input, init)
    urls.push(url)
    const path = new URL(url).pathname
    if (path.endsWith('/embeddings')) return Response.json({ data: [{ index: 0, embedding: [1] }] })
    if (path.endsWith('/audio/transcriptions')) return Response.json({ text: 'Hello.' })
    const events = path.endsWith('/responses')
      ? [{ type: 'response.completed', response: { output: [] } }]
      : path.endsWith('/messages')
        ? [{ type: 'message_delta', delta: { stop_reason: 'end_turn' } }, { type: 'message_stop' }]
        : [{ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }]
    return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  return { fetch, urls }
}

const signal = new AbortController().signal
const question = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
} as const

async function drain(stream: AsyncIterable<ModelStreamPart>) {
  for await (const _ of stream) {
    // read to the end
  }
}

describe('configure the provider', () => {
  it('given a base URL with an api-version query and a trailing slash, when each kind of model makes a request, then each path joins the base path and the query is kept', async () => {
    const { fetch, urls } = endpoint()
    const config: HttpProviderConfig = {
      baseURL: 'https://h.example/openai/deployments/d/?api-version=2024-10-21',
      fetch,
    }
    const provider: HttpProvider = httpProvider(config)

    await drain(provider.chat('m').stream(question))
    await drain(provider.responses('m').stream(question))
    await drain(provider.messages('m', { maxTokens: 10 }).stream(question))
    await provider.embedding('e').embed({ values: ['a'], signal })
    await provider
      .transcription('t')
      .transcribe({ audio: new Uint8Array([1]), mediaType: 'audio/wav', signal })

    expect(urls).toEqual([
      'https://h.example/openai/deployments/d/chat/completions?api-version=2024-10-21',
      'https://h.example/openai/deployments/d/responses?api-version=2024-10-21',
      'https://h.example/openai/deployments/d/messages?api-version=2024-10-21',
      'https://h.example/openai/deployments/d/embeddings?api-version=2024-10-21',
      'https://h.example/openai/deployments/d/audio/transcriptions?api-version=2024-10-21',
    ])
  })

  it('given a provider name, when models are built, then each model id is <name>:<model>, openai-compatible by default, and nothing is sent until a model is used', () => {
    const { fetch, urls } = endpoint()
    const named = httpProvider({
      name: 'shop-inference',
      baseURL: 'https://inference.example.com/v1',
      fetch,
    })

    expect(named.chat('support-model').id).toBe('shop-inference:support-model')
    expect(named.responses('support-model').id).toBe('shop-inference:support-model')
    expect(named.messages('support-model', { maxTokens: 10 }).id).toBe(
      'shop-inference:support-model',
    )
    expect(named.embedding('embedder').id).toBe('shop-inference:embedder')
    expect(named.transcription('listener').id).toBe('shop-inference:listener')
    expect(httpProvider({ baseURL: 'https://inference.example.com/v1' }).chat('m').id).toBe(
      'openai-compatible:m',
    )
    named.chat('support-model').stream(question) // not iterated: no request
    expect(urls).toEqual([])
  })

  it('given a broken configuration, when the provider or a model is built, then it throws LugosConfigError', () => {
    const baseURL = 'https://inference.example.com/v1'
    const broken: readonly HttpProviderConfig[] = [
      { baseURL: 'inference.example.com/v1' }, // not absolute
      { baseURL: 'https://inference.example.com/v1#chat' }, // a fragment
      { baseURL, maxRetries: -1 },
      { baseURL, maxRetries: 1.5 },
      { baseURL, name: '' },
    ]
    for (const config of broken) expect(() => httpProvider(config)).toThrow(LugosConfigError)
    // @ts-expect-error the chat token field is max_tokens or max_completion_tokens.
    expect(() => httpProvider({ baseURL, maxTokensField: 'max_output_tokens' })).toThrow(
      LugosConfigError,
    )
    // @ts-expect-error there is no default URL.
    expect(() => httpProvider({})).toThrow(LugosConfigError)
    expect(() => httpProvider({ baseURL }).chat('')).toThrow(LugosConfigError)
  })
})
