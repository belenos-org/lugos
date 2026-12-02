// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: know what happens when the endpoint fails, and tune the retries. A failed exchange
// is a value, an `error` part holding a `ProviderError`, never a throw. Network errors, 408, 409,
// 429 and 5xx are retried up to `maxRetries` times (default 2), after `Retry-After` or an
// exponential backoff with jitter. Guide: docs/guides/provider-http.md, "Failure cases".
import type { ModelRequest, ModelStreamPart } from '@lugos/core'
import { type Fetch, httpProvider, ProviderError } from '@lugos/provider-http'
import { denyNetwork } from '@lugos/testing/deny-network'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const reply = () =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  )
const failure = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })

/** An endpoint giving each response of `answers` in turn, then the last one again. */
function scripted(answers: readonly (() => Response)[]) {
  let requests = 0
  const fetch: Fetch = async () => {
    const answer = answers[Math.min(requests, answers.length - 1)]
    requests += 1
    return answer === undefined ? reply() : answer()
  }
  return { fetch, requests: () => requests }
}

const request: ModelRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello?' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
}

async function drain(stream: AsyncIterable<ModelStreamPart>): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('handle endpoint failures and retries', () => {
  it('given a 429 with Retry-After then a 200, when a model call runs, then it waits what the server asked, through the injected sleep, and streams the reply', async () => {
    const endpoint = scripted([
      () =>
        failure(
          429,
          { error: { message: 'slow down', code: 'rate_limit' } },
          { 'retry-after': '2' },
        ),
      reply,
    ])
    const sleeps: number[] = []
    const model = httpProvider({
      baseURL,
      fetch: endpoint.fetch,
      // A test or a scheduler can take over the wait; by default it is a timer.
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }).chat('m')

    const parts = await drain(model.stream(request))

    expect(endpoint.requests()).toBe(2)
    expect(sleeps).toEqual([2_000])
    expect(parts.at(-1)).toMatchObject({ type: 'finish', finishReason: { unified: 'stop' } })
  })

  it('given a server that keeps answering 503, when a model call runs with maxRetries 2, then it makes 3 attempts with an exponential backoff and ends with an error part holding the last ProviderError', async () => {
    const endpoint = scripted([() => failure(503, { error: { message: 'busy', code: 'busy' } })])
    const sleeps: number[] = []
    const model = httpProvider({
      baseURL,
      fetch: endpoint.fetch,
      maxRetries: 2,
      random: () => 0, // no jitter: 0.5 s, then doubled
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }).chat('m')

    const parts = await drain(model.stream(request))

    expect(endpoint.requests()).toBe(3)
    expect(sleeps).toEqual([500, 1_000])
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({ type: 'error', requestSent: true })
    const error = parts[0]?.type === 'error' ? parts[0].error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({
      code: 'provider_error',
      status: 503,
      providerCode: 'busy',
      message: 'busy',
      retryable: true,
    })
  })

  it('given a server that stays down and maxRetries raised to 6, when a model call runs, then the backoff doubles from 0.5 s and stops growing at 8 s', async () => {
    const endpoint = scripted([() => failure(503, { error: { message: 'busy' } })])
    const sleeps: number[] = []
    const model = httpProvider({
      baseURL,
      fetch: endpoint.fetch,
      maxRetries: 6,
      random: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }).chat('m')

    await drain(model.stream(request))

    expect(endpoint.requests()).toBe(7)
    expect(sleeps).toEqual([500, 1_000, 2_000, 4_000, 8_000, 8_000])
  })

  it('given each Retry-After form, when the model call is retried, then seconds up to 60 are honoured and a date or a longer wait falls back to the backoff, less up to 25 % of jitter', async () => {
    const waits: number[] = []
    for (const [retryAfter, random] of [
      ['0.5', 0.9],
      ['Wed, 21 Oct 2026 07:28:00 GMT', 0],
      ['3600', 0],
      [undefined, 1 - Number.EPSILON],
    ] as const) {
      const headers: Record<string, string> =
        retryAfter === undefined ? {} : { 'retry-after': retryAfter }
      const endpoint = scripted([() => failure(503, 'busy', headers), reply])
      await drain(
        httpProvider({
          baseURL,
          fetch: endpoint.fetch,
          random: () => random,
          sleep: async (ms) => {
            waits.push(Math.round(ms))
          },
        })
          .chat('m')
          .stream(request),
      )
    }
    expect(waits).toEqual([500, 500, 500, 375])
  })

  it('given each failing status, when a model call runs with maxRetries 1, then only 408, 409, 429 and 5xx are retried, and the error says whether it was worth retrying', async () => {
    const seen: [number, number, boolean][] = []
    for (const status of [400, 401, 404, 408, 409, 422, 429, 500, 503]) {
      const endpoint = scripted([() => failure(status, { error: { message: 'no' } })])
      const [part] = await drain(
        httpProvider({ baseURL, fetch: endpoint.fetch, maxRetries: 1, sleep: async () => {} })
          .chat('m')
          .stream(request),
      )
      const error = part?.type === 'error' ? part.error : undefined
      seen.push([status, endpoint.requests(), error instanceof ProviderError && error.retryable])
    }
    expect(seen).toEqual([
      [400, 1, false],
      [401, 1, false],
      [404, 1, false],
      [408, 2, true],
      [409, 2, true],
      [422, 1, false],
      [429, 2, true],
      [500, 2, true],
      [503, 2, true],
    ])
  })

  it('given the legacy error envelope and a body that is not JSON, when the model call fails, then the provider code is read from the legacy envelope, and the plain body gives the HTTP status as message', async () => {
    const legacy = { object: 'error', message: 'bad request', type: 'BadRequest', code: 400 }
    const first = await drain(
      httpProvider({ baseURL, fetch: scripted([() => failure(400, legacy)]).fetch })
        .chat('m')
        .stream(request),
    )
    expect(first[0]?.type === 'error' && first[0].error).toMatchObject({
      status: 400,
      providerCode: 'BadRequest',
      message: 'bad request',
      retryable: false,
    })

    const second = await drain(
      httpProvider({
        baseURL,
        fetch: scripted([() => failure(502, '<html>Bad gateway</html>')]).fetch,
        maxRetries: 0,
      })
        .chat('m')
        .stream(request),
    )
    const plain = second[0]?.type === 'error' ? second[0].error : undefined
    expect(plain).toBeInstanceOf(ProviderError)
    expect(plain).toMatchObject({ status: 502, message: 'HTTP 502', retryable: true })
    expect(plain instanceof ProviderError && plain.providerCode).toBeUndefined()
  })

  it('given no fetch option and a network that refuses every connection, when a model call runs, then the global fetch is read at each request, the network error is retried, and the error has status 0', async () => {
    const sleeps: number[] = []
    // Built before the network goes down: the global fetch is read at each request, not here.
    const model = httpProvider({
      baseURL,
      maxRetries: 1,
      random: () => 0,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    }).chat('m')
    const offline = denyNetwork()
    let parts: ModelStreamPart[]
    try {
      parts = await drain(model.stream(request))
      expect(offline.attempts.map(({ target }) => target)).toEqual([
        `${baseURL}/chat/completions`,
        `${baseURL}/chat/completions`,
      ])
    } finally {
      offline.restore()
    }

    expect(sleeps).toEqual([500])
    const error = parts[0]?.type === 'error' ? parts[0].error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ status: 0, retryable: true })
  })
})
