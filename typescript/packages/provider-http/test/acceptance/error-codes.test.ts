// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-RES6 to FR-RES11 (ADR 0015, sections 5 and 6): the codes a provider failure gets, on the
// three wire formats, over hand-written cassettes (test/cassettes/chat-errors/ by hand,
// messages-errors/ and responses-errors/ by the cassette writers).
import { fileURLToPath } from 'node:url'
import type { AgentEvent, ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { defineAgent } from '@lugos/core'
import { fixedClock, recordReplay, sequentialIds } from '@lugos/testing'
import { describe, expect, it } from 'vitest'
import { type HttpProviderConfig, httpProvider, ProviderError } from '../../src/index.ts'

const baseURL = 'https://api.example.invalid/v1'
const CHAT_MODEL = 'mistral-small-3.2-24b-instruct-2506'

type Format = 'chat' | 'messages' | 'responses'

/** A fetch over the cassettes in `test/cassettes/<name>` that counts the requests sent. */
function cassettes(name: string) {
  const replay = recordReplay({
    dir: fileURLToPath(new URL(`../cassettes/${name}`, import.meta.url)),
    mode: 'replay',
  })
  let requests = 0
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    requests += 1
    return replay(new Request(input, init))
  }
  return { fetch, requests: () => requests }
}

/** The model of `format` over the cassettes `name`, with the provider's other options. */
function over(format: Format, name: string, config: Partial<HttpProviderConfig> = {}) {
  const { fetch, requests } = cassettes(name)
  const provider = httpProvider({
    baseURL,
    apiKey: () => 'test-key',
    fetch,
    sleep: async () => {},
    random: () => 0,
    ...config,
  })
  const model: ModelPort =
    format === 'chat'
      ? provider.chat(CHAT_MODEL)
      : format === 'messages'
        ? provider.messages('m', { maxTokens: 512 })
        : provider.responses('m')
  return { model, requests }
}

/** The request each cassette holds: with the system text, except on the Messages API. */
const requestFor = (format: Format): ModelRequest => ({
  messages: [
    ...(format === 'messages' ? [] : [{ role: 'system', content: 'You are terse.' } as const]),
    { role: 'user', content: [{ type: 'text', text: 'Say hello.' }] },
  ],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
})

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = []
  for await (const item of stream) items.push(item)
  return items
}

/** Streams one model call; returns its parts, its last error and the requests sent. */
async function call(format: Format, name: string, config: Partial<HttpProviderConfig> = {}) {
  const { model, requests } = over(format, name, config)
  const parts: ModelStreamPart[] = await collect(model.stream(requestFor(format)))
  const last = parts.at(-1)
  const error = last?.type === 'error' ? last.error : undefined
  return { parts, error, requests: requests() }
}

/** Runs an agent over the cassettes `name`; returns its last event. */
async function runOver(format: Format, name: string): Promise<AgentEvent | undefined> {
  const agent = defineAgent({
    name: 'a',
    ...(format === 'messages' ? {} : { instructions: 'You are terse.' }),
    model: over(format, name, { maxRetries: 0 }).model,
    budget: { maxSteps: 2 },
    clock: fixedClock(0),
    ids: sequentialIds(),
  })
  return (await collect(agent.run('Say hello.'))).at(-1)
}

describe('provider error codes', () => {
  it('FR-RES6: given a Chat Completions 400 with code context_length_exceeded, a Messages 400 invalid_request_error whose message is prompt is too long, and an Open Responses 400 invalid_request with no code, when each model call is made, then the first two error parts carry a ProviderError coded context_overflow, not retryable, with the raw status and provider code, after one request each, and the third stays provider_error', async () => {
    const chat = await call('chat', 'chat-errors/context-overflow')
    expect(chat.error).toBeInstanceOf(ProviderError)
    expect(chat.error).toMatchObject({
      code: 'context_overflow',
      retryable: false,
      status: 400,
      providerCode: 'context_length_exceeded',
    })
    expect(chat.requests).toBe(1)

    const messages = await call('messages', 'messages-errors/context-overflow')
    expect(messages.error).toBeInstanceOf(ProviderError)
    expect(messages.error).toMatchObject({
      code: 'context_overflow',
      retryable: false,
      status: 400,
      providerCode: 'invalid_request_error',
    })
    expect(messages.requests).toBe(1)

    const responses = await call('responses', 'responses-errors/invalid-request')
    expect(responses.error).toMatchObject({
      code: 'provider_error',
      retryable: false,
      status: 400,
      providerCode: 'invalid_request',
    })
  })

  it('FR-RES7: given 429s coded rate_limit_exceeded (Chat Completions), rate_limit_error (Messages) and too_many_requests (Open Responses), and the cassette retry-429, when each model call is made with maxRetries 0, then retry-429 with maxRetries 1, then each ProviderError is coded rate_limited and retryable, and retry-429 is retried once and ends in its 200 reply', async () => {
    for (const [format, name] of [
      ['chat', 'chat-errors/rate-limited'],
      ['messages', 'messages-errors/rate-limited'],
      ['responses', 'responses-errors/too-many-requests'],
    ] as const) {
      const { error, requests } = await call(format, name, { maxRetries: 0 })
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'rate_limited', retryable: true, status: 429 })
      expect(requests).toBe(1)
    }
    const retried = await call('chat', 'retry-429', { maxRetries: 1 })
    expect(retried.requests).toBe(2)
    expect(retried.parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'stop' },
    })
  })

  it('FR-RES8: given 429s coded insufficient_quota and monthly_spend_limit_exceeded (Chat Completions) and a Messages rate_limit_error whose details.error_code is enforced_spend_limit_reached, when each model call is made with maxRetries 2, then each ProviderError is coded quota_exceeded and not retryable, after exactly one request', async () => {
    for (const [format, name] of [
      ['chat', 'chat-errors/insufficient-quota'],
      ['chat', 'chat-errors/monthly-spend-limit'],
      ['messages', 'messages-errors/spend-limit'],
    ] as const) {
      const { error, requests } = await call(format, name, { maxRetries: 2 })
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'quota_exceeded', retryable: false, status: 429 })
      expect(requests).toBe(1)
    }
  })

  it('FR-RES9: given a Messages 529 overloaded_error then a 200, a Messages 200 whose stream holds an overloaded_error event, and a Chat Completions 503 coded server_is_overloaded, when each model call is made with maxRetries 1, the last with maxRetries 0, then the 529 is retried and the reply is the 200, the in-stream error part is coded overloaded and retryable after one request, and the 503 is coded overloaded', async () => {
    const retried = await call('messages', 'messages-errors/overloaded-then-reply', {
      maxRetries: 1,
    })
    expect(retried.requests).toBe(2)
    expect(retried.parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'end_turn' },
    })

    const inStream = await call('messages', 'messages-errors/overloaded-in-stream', {
      maxRetries: 1,
    })
    expect(inStream.error).toBeInstanceOf(ProviderError)
    expect(inStream.error).toMatchObject({ code: 'overloaded', retryable: true, status: 200 })
    expect(inStream.requests).toBe(1)

    const busy = await call('chat', 'chat-errors/server-overloaded', { maxRetries: 0 })
    expect(busy.error).toMatchObject({
      code: 'overloaded',
      retryable: true,
      status: 503,
      providerCode: 'server_is_overloaded',
    })
  })

  it('FR-RES10: given a 500 with the header x-should-retry: false, and the cassette auth-retry-503, when each model call is made with maxRetries 2, then the 500 gives provider_error, not retryable, after one request, and auth-retry-503 is retried as before', async () => {
    const refused = await call('chat', 'chat-errors/should-retry-false', { maxRetries: 2 })
    expect(refused.error).toBeInstanceOf(ProviderError)
    expect(refused.error).toMatchObject({ code: 'provider_error', retryable: false, status: 500 })
    expect(refused.requests).toBe(1)

    const keys = ['k1', 'k2']
    const retried = await call('chat', 'auth-retry-503', {
      maxRetries: 2,
      apiKey: () => keys.shift() ?? 'none',
    })
    expect(retried.requests).toBe(2)
    expect(retried.parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'stop' },
    })
  })

  it('FR-RES11: given a 401 cassette, unresolvable credentials, the cassette messages-stop/refusal, then an agent on each FR-RES6 to FR-RES9 cassette, when each runs, then the 401 stays provider_error, credentials stay credentials_unavailable, the refusal stays a content-filter finish whose run ends with model_incomplete, and each agent run.error carries the new code', async () => {
    const unauthorized = await call('chat', 'error-401')
    expect(unauthorized.error).toMatchObject({ code: 'provider_error', status: 401 })

    const locked = await call('chat', 'error-401', { apiKey: () => '' })
    expect(locked.error).toMatchObject({ code: 'credentials_unavailable', retryable: false })
    expect(locked.requests).toBe(0)

    const refusal = await call('messages', 'messages-stop/refusal')
    expect(refusal.parts.at(-1)).toMatchObject({
      type: 'finish',
      finishReason: { unified: 'content-filter', raw: 'refusal' },
    })
    expect(await runOver('messages', 'messages-stop/refusal')).toMatchObject({
      type: 'run.error',
      error: { code: 'model_incomplete' },
    })

    const coded: [Format, string, string][] = []
    for (const [format, name] of [
      ['chat', 'chat-errors/context-overflow'],
      ['messages', 'messages-errors/context-overflow'],
      ['chat', 'chat-errors/rate-limited'],
      ['messages', 'messages-errors/rate-limited'],
      ['responses', 'responses-errors/too-many-requests'],
      ['chat', 'chat-errors/insufficient-quota'],
      ['chat', 'chat-errors/monthly-spend-limit'],
      ['messages', 'messages-errors/spend-limit'],
      ['messages', 'messages-errors/overloaded-then-reply'],
      ['messages', 'messages-errors/overloaded-in-stream'],
      ['chat', 'chat-errors/server-overloaded'],
    ] as const) {
      const last = await runOver(format, name)
      coded.push([format, name, last?.type === 'run.error' ? (last.error.code ?? '') : ''])
    }
    expect(coded.map(([, , code]) => code)).toEqual([
      'context_overflow',
      'context_overflow',
      'rate_limited',
      'rate_limited',
      'rate_limited',
      'quota_exceeded',
      'quota_exceeded',
      'quota_exceeded',
      'overloaded',
      'overloaded',
      'overloaded',
    ])
  })
})
