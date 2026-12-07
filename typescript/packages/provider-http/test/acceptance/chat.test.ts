// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-P1 to FR-P6: chat over hand-written cassettes of the OpenAI-compatible SSE wire format.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { recordReplay } from '@lugos/testing'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'
import { type HttpProviderConfig, httpProvider, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const modelId = 'mistral-small-3.2-24b-instruct-2506'
const url = `${baseURL}/chat/completions`

type Sent = { readonly url: string; readonly body: unknown; readonly authorization: string | null }

/** A fetch over the cassettes in `test/cassettes/<name>` that also records what was sent. */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({
      url: request.url,
      body: JSON.parse(await request.clone().text()),
      authorization: request.headers.get('authorization'),
    })
    return replay(request)
  }
  return { fetch, sent }
}

function provider(overrides: Partial<HttpProviderConfig> = {}) {
  const sleeps: number[] = []
  const chat = httpProvider({
    baseURL,
    apiKey: () => 'test-key',
    sleep: async (ms) => {
      sleeps.push(ms)
    },
    random: () => 0.5,
    ...overrides,
  }).chat(modelId)
  return { chat, sleeps }
}

const textRequest = (signal = new AbortController().signal): ModelRequest => ({
  messages: [
    { role: 'system', content: 'You are terse.' },
    { role: 'user', content: [{ type: 'text', text: 'Say hello.' }] },
  ],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

async function collect(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

const textOf = (parts: readonly ModelStreamPart[]) =>
  parts.map((part) => (part.type === 'text-delta' ? part.delta : '')).join('')

describe('httpProvider chat', () => {
  it('FR-P1: given chat SSE cassettes in both usage styles, when they are streamed, then text deltas, the last reported usage and the mapped finish reason come out', async () => {
    for (const name of ['chat-text-final-usage', 'chat-text-inline-usage']) {
      const { fetch } = cassettes(name)
      const { chat } = provider({ fetch })
      const parts = await collect(chat.stream(textRequest()))

      expect(textOf(parts)).toBe('Hello, world.')
      expect(parts.filter((part) => part.type === 'text-delta').length).toBeGreaterThan(1)
      expect(parts.at(-1)).toEqual({
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: 12, outputTokens: 4 },
      })
    }
  })

  it('FR-P2: given tool-call fragments keyed by index for two calls in parallel, when they are streamed, then two complete tool-call parts come out with JSON input', async () => {
    const { fetch } = cassettes('chat-tool-calls')
    const { chat } = provider({ fetch })
    const objectOf = (key: string) => ({
      type: 'object',
      properties: { [key]: { type: 'string' } },
      required: [key],
    })
    const parts = await collect(
      chat.stream({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Weather and time in Paris?' }] },
        ],
        tools: [
          {
            name: 'get_weather',
            description: 'The current weather in a city.',
            inputSchema: objectOf('city'),
          },
          {
            name: 'get_time',
            description: 'The current time in a time zone.',
            inputSchema: objectOf('tz'),
          },
        ],
        toolChoice: 'auto',
        responseFormat: { type: 'text' },
        signal: new AbortController().signal,
      }),
    )

    expect(parts).toEqual([
      { type: 'tool-call', callId: 'call_a', name: 'get_weather', input: '{"city":"Paris"}' },
      { type: 'tool-call', callId: 'call_b', name: 'get_time', input: '{"tz":"CET"}' },
      {
        type: 'finish',
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage: { inputTokens: 80, outputTokens: 30 },
      },
    ])
  })

  it("FR-P3: given responseFormat json, when a request is sent, then its body contains response_format { type: 'json_schema', … } and stream_options.include_usage", async () => {
    const { fetch, sent } = cassettes('chat-json-format')
    const { chat } = provider({ fetch })
    const schema = {
      type: 'object',
      properties: { city: { type: 'string' }, country: { type: 'string' } },
      required: ['city', 'country'],
    }
    const parts = await collect(
      chat.stream({
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Give a city and its country.' }] },
        ],
        tools: [],
        toolChoice: 'auto',
        responseFormat: { type: 'json', schema },
        maxOutputTokens: 64,
        temperature: 0,
        seed: 7,
        signal: new AbortController().signal,
      }),
    )

    expect(sent).toHaveLength(1)
    expect(sent[0]?.body).toMatchObject({
      response_format: { type: 'json_schema', json_schema: { name: 'output', schema } },
      stream: true,
      stream_options: { include_usage: true },
    })
    expect(textOf(parts)).toBe('{"city":"Paris","country":"France"}')
  })

  it('FR-P4: given a 429 with Retry-After then a 200, a 503 three times with maxRetries 2, a 401 and an abort, when the provider calls, then it retries with the injected sleep, gives up after 2 retries with a ProviderError, and never retries the 401 or the abort, parsing both error envelopes', async () => {
    // A 429 with Retry-After, then a 200: one retry after the advertised delay.
    const rateLimited = cassettes('retry-429')
    const first = provider({ fetch: rateLimited.fetch })
    const recovered = await collect(first.chat.stream(textRequest()))
    expect(rateLimited.sent).toHaveLength(2)
    expect(first.sleeps).toEqual([2000])
    expect(textOf(recovered)).toBe('Hello, world.')
    expect(recovered.at(-1)?.type).toBe('finish')

    // A 503 three times with maxRetries 2: three requests, two sleeps, then a ProviderError
    // parsed from the legacy `{ object: 'error', … }` envelope.
    const overloaded = cassettes('retry-503')
    const second = provider({ fetch: overloaded.fetch, maxRetries: 2 })
    const failed = await collect(second.chat.stream(textRequest()))
    expect(overloaded.sent).toHaveLength(3)
    expect(second.sleeps).toHaveLength(2)
    expect(failed).toHaveLength(1)
    const exhausted = failed[0]
    expect(exhausted?.type).toBe('error')
    const legacy = exhausted?.type === 'error' ? exhausted.error : undefined
    expect(legacy).toBeInstanceOf(ProviderError)
    expect(legacy).toMatchObject({
      status: 503,
      code: 'provider_error',
      providerCode: 'service_unavailable',
      retryable: true,
      message: 'The model is overloaded.',
    })

    // A 401: no retry, and a ProviderError parsed from the `{ error: { … } }` envelope.
    const unauthorized = cassettes('error-401')
    const third = provider({ fetch: unauthorized.fetch })
    const denied = await collect(third.chat.stream(textRequest()))
    expect(unauthorized.sent).toHaveLength(1)
    expect(third.sleeps).toEqual([])
    const rejected = denied[0]?.type === 'error' ? denied[0].error : undefined
    expect(rejected).toBeInstanceOf(ProviderError)
    expect(rejected).toMatchObject({
      status: 401,
      code: 'provider_error',
      providerCode: 'invalid_api_key',
      retryable: false,
      message: 'Incorrect API key provided.',
    })

    // An abort while waiting to retry a 503: no further request, rejection with the reason.
    const waiting = cassettes('retry-503')
    const controller = new AbortController()
    const reason = new Error('stop now')
    const fourth = httpProvider({
      baseURL,
      apiKey: () => 'test-key',
      fetch: waiting.fetch,
      sleep: async () => {
        controller.abort(reason)
      },
    }).chat(modelId)
    await expect(collect(fourth.stream(textRequest(controller.signal)))).rejects.toBe(reason)
    expect(waiting.sent).toHaveLength(1)

    // A signal aborted before the call: no request at all.
    const never = cassettes('chat-text-final-usage')
    const aborted = new AbortController()
    aborted.abort()
    const fifth = provider({ fetch: never.fetch })
    await expect(collect(fifth.chat.stream(textRequest(aborted.signal)))).rejects.toBe(
      aborted.signal.reason,
    )
    expect(never.sent).toHaveLength(0)
  })

  it('FR-P5: given the provider configuration, when it is constructed and used, then it throws without baseURL, reads apiKey() at every request, uses a supplied fetch, otherwise reads globalThis.fetch at call time, and performs no I/O at construction', async () => {
    // @ts-expect-error baseURL is required.
    expect(() => httpProvider({ apiKey: () => 'test-key' })).toThrow(LugosConfigError)
    expect(() => httpProvider({ baseURL: '', apiKey: () => 'test-key' })).toThrow(LugosConfigError)

    // A supplied fetch is used, and the key is read once per request.
    let reads = 0
    const apiKey = () => `key-${++reads}`
    const one = cassettes('chat-text-final-usage')
    const two = cassettes('chat-text-final-usage')
    const first = httpProvider({ baseURL, apiKey, fetch: one.fetch }).chat(modelId)
    const second = httpProvider({ baseURL, apiKey, fetch: two.fetch }).chat(modelId)
    expect(reads).toBe(0)
    await collect(first.stream(textRequest()))
    await collect(second.stream(textRequest()))
    expect(reads).toBe(2)
    expect([...one.sent, ...two.sent].map((sent) => sent.authorization)).toEqual([
      'Bearer key-1',
      'Bearer key-2',
    ])

    // Without a fetch, globalThis.fetch is read at call time, not at construction.
    let keyReads = 0
    const lazy = httpProvider({
      baseURL,
      apiKey: () => {
        keyReads++
        return 'test-key'
      },
      maxRetries: 0,
    }).chat(modelId)
    expect(lazy.id).toBe(`openai-compatible:${modelId}`)
    const scoped = denyNetwork()
    try {
      expect(scoped.attempts).toEqual([])
      expect(keyReads).toBe(0)
      const parts = await collect(lazy.stream(textRequest()))
      expect(scoped.attempts).toEqual([{ api: 'fetch', target: url }])
      expect(parts).toHaveLength(1)
      const failure = parts[0]?.type === 'error' ? parts[0].error : undefined
      expect(failure).toBeInstanceOf(ProviderError)
    } finally {
      scoped.restore()
    }
  })

  it("FR-P6: given a stream EOF without [DONE] or a finish reason, when the stream is read, then finish { unified: 'interrupted' } comes out", async () => {
    const { fetch } = cassettes('chat-eof-interrupted')
    const { chat } = provider({ fetch })
    const parts = await collect(chat.stream(textRequest()))

    expect(textOf(parts)).toBe('Hello, wor')
    expect(parts.at(-1)).toEqual({ type: 'finish', finishReason: { unified: 'interrupted' } })
  })

  it("FR-RV3: given httpProvider over recordReplay and hand-written cassettes, a model call with maxOutputTokens: 64 and maxTokensField: 'max_completion_tokens', the same with the default, and a provider built with maxTokensField: 'max_output', when the model calls run and the provider is built, then the first request body holds max_completion_tokens: 64 and no max_tokens, the default's holds max_tokens: 64 and no max_completion_tokens, the invalid field throws LugosConfigError, and denyNetwork records 0 attempts", async () => {
    const scoped = denyNetwork()
    try {
      const request: ModelRequest = { ...textRequest(), maxOutputTokens: 64 }
      const completion = cassettes('chat-max-completion-tokens')
      const chosen = provider({ fetch: completion.fetch, maxTokensField: 'max_completion_tokens' })
      const chosenParts = await collect(chosen.chat.stream(request))
      const defaults = cassettes('chat-max-tokens')
      const fallback = provider({ fetch: defaults.fetch })
      const fallbackParts = await collect(fallback.chat.stream(request))

      expect(completion.sent[0]?.body).toHaveProperty('max_completion_tokens', 64)
      expect(completion.sent[0]?.body).not.toHaveProperty('max_tokens')
      expect(defaults.sent[0]?.body).toHaveProperty('max_tokens', 64)
      expect(defaults.sent[0]?.body).not.toHaveProperty('max_completion_tokens')
      expect([textOf(chosenParts), textOf(fallbackParts)]).toEqual([
        'Hello, world.',
        'Hello, world.',
      ])
      expect(() =>
        // @ts-expect-error 'max_output' is not a maxTokensField.
        httpProvider({ baseURL, maxTokensField: 'max_output' }),
      ).toThrow(LugosConfigError)
      expect(scoped.attempts).toEqual([])
    } finally {
      scoped.restore()
    }
  })
})

describe('FR-RES3 usage details on Chat Completions', () => {
  /**
   * The recorded `live/chat-json-schema-strict` reply is a whole `chat.completion` object, not a
   * stream: its body is served as the single event of a stream, so the chunk fold reads its usage.
   */
  async function recordedReply() {
    const path =
      '../cassettes/live/chat-json-schema-strict/001-post-00000000-0000-4000-8000-000000000000-v1-chat-completions.json'
    const cassette = JSON.parse(
      await readFile(fileURLToPath(new URL(path, import.meta.url)), 'utf8'),
    )
    const body = `data: ${cassette.response.body}\n\ndata: [DONE]\n\n`
    return async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }

  it('FR-RES3: given a Chat Completions stream whose final chunk reports the cached, cache-write and reasoning token details, the cassette chat-text-final-usage, and the recorded reply with completion_tokens_details null, when each stream is read, then the first finish holds the three detail counts, the second only the totals, and the third no reasoningTokens', async () => {
    const detailed = await collect(
      provider({ fetch: cassettes('chat-usage-details').fetch }).chat.stream(textRequest()),
    )
    expect(detailed.at(-1)).toEqual({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: 20,
        outputTokens: 9,
        cachedInputTokens: 8,
        cacheWriteInputTokens: 3,
        reasoningTokens: 5,
      },
    })
    const plain = await collect(
      provider({ fetch: cassettes('chat-text-final-usage').fetch }).chat.stream(textRequest()),
    )
    expect(plain.at(-1)).toMatchObject({ usage: { inputTokens: 12, outputTokens: 4 } })
    const plainFinish = plain.at(-1)
    expect(plainFinish?.type === 'finish' && Object.keys(plainFinish.usage ?? {})).toEqual([
      'inputTokens',
      'outputTokens',
    ])
    const recorded = await collect(
      provider({ fetch: await recordedReply() }).chat.stream(textRequest()),
    )
    const finish = recorded.at(-1)
    expect(finish).toMatchObject({ type: 'finish', usage: { inputTokens: 12, outputTokens: 15 } })
    expect(finish?.type === 'finish' && finish.usage).not.toHaveProperty('reasoningTokens')
  })
})
