// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: give the endpoint its credentials: an application key, a short-lived token, another
// header scheme, or none. Credentials are callbacks or static headers the caller supplies,
// resolved before every attempt, retries included. A credential that cannot be resolved fails the
// model call with `credentials_unavailable`, sends nothing and is not retried. Guide:
// docs/guides/provider-http.md, "The steps" (1) and "Failure cases"; the package README,
// "Authentication".
import {
  type AgentEvent,
  defineAgent,
  LugosConfigError,
  type ModelRequest,
  type ModelStreamPart,
} from '@lugos/core'
import {
  type CredentialOptions,
  type Fetch,
  httpProvider,
  ProviderError,
  type ProviderErrorCode,
  type Resolvable,
} from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const reply = () =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  )

/** An endpoint that answers `statuses` in turn (200 streams a reply) and keeps each request's headers. */
function endpoint(...statuses: number[]) {
  const headers: Headers[] = []
  const fetch: Fetch = async (input, init) => {
    headers.push(new Request(input, init).headers)
    const status = statuses[headers.length - 1] ?? 200
    return status === 200 ? reply() : new Response('{"error":{"message":"busy"}}', { status })
  }
  return { fetch, headers }
}

const requestWith = (signal = new AbortController().signal): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Say hello.' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal,
})

async function drain<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = []
  for await (const item of stream) items.push(item)
  return items
}

describe('supply credentials at each request', () => {
  it('given an asynchronous apiKey that returns a fresh token each time, when a model call is retried after a 503, then each attempt carries its own token as a bearer token and the callback gets the request signal', async () => {
    const tokens = ['token-1', 'token-2']
    const signals: AbortSignal[] = []
    // Your token endpoint, called at each attempt; caching it is up to you.
    const freshToken: Resolvable<string> = async ({ signal }) => {
      signals.push(signal)
      return tokens.shift() ?? 'none'
    }
    const { fetch, headers } = endpoint(503, 200)
    const signal = new AbortController().signal
    const model = httpProvider({ baseURL, apiKey: freshToken, fetch, sleep: async () => {} }).chat(
      'm',
    )

    await drain(model.stream(requestWith(signal)))

    expect(headers.map((each) => each.get('authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ])
    expect(signals).toEqual([signal, signal])
  })

  it('given credentials on the provider and on a model, when a model call runs, then headers merge whatever their case in the order provider apiKey, provider headers, model apiKey, model headers, and content-type and accept stay the adapter’s', async () => {
    const authorizationFor = async (model: CredentialOptions) => {
      const { fetch, headers } = endpoint()
      const provider = httpProvider({
        baseURL,
        apiKey: () => 'application',
        headers: { Authorization: 'Token gateway', 'X-Tenant': 'shop', accept: 'text/html' },
        fetch,
      })
      await drain(provider.chat('m', model).stream(requestWith()))
      return headers[0]
    }

    const providerOnly = await authorizationFor({})
    expect(providerOnly?.get('authorization')).toBe('Token gateway')
    expect(providerOnly?.get('x-tenant')).toBe('shop')
    expect(providerOnly?.get('accept')).toBe('text/event-stream')

    const personal = await authorizationFor({ apiKey: () => 'personal' })
    expect(personal?.get('authorization')).toBe('Bearer personal')

    const overridden = await authorizationFor({
      apiKey: () => 'personal',
      headers: async () => ({
        authorization: 'Token signed',
        'x-tenant': 'desk',
        'Content-Type': 'text/plain',
      }),
    })
    expect(overridden?.get('authorization')).toBe('Token signed')
    expect(overridden?.get('x-tenant')).toBe('desk')
    expect(overridden?.get('content-type')).toBe('application/json')
  })

  it('given an api-key header scheme and a local server with no key, when a model call runs, then the first sends its header without Authorization and the second sends no credential at all', async () => {
    const scheme = endpoint()
    await drain(
      httpProvider({
        baseURL,
        headers: async () => ({ 'api-key': 'header-key' }),
        fetch: scheme.fetch,
      })
        .chat('m')
        .stream(requestWith()),
    )
    expect(scheme.headers[0]?.get('api-key')).toBe('header-key')
    expect(scheme.headers[0]?.has('authorization')).toBe(false)

    const local = endpoint()
    await drain(
      httpProvider({ baseURL: 'http://localhost:8080/v1', fetch: local.fetch })
        .chat('m')
        .stream(requestWith()),
    )
    expect(local.headers[0]?.has('authorization')).toBe(false)
  })

  it('given an apiKey that throws, rejects or returns an empty string, when an agent runs, then nothing is sent or retried, the run ends with run.error of code credentials_unavailable and no usage is charged', async () => {
    const unusable: readonly Resolvable<string>[] = [
      () => {
        throw new Error('vault sealed')
      },
      async () => {
        throw new Error('token endpoint down')
      },
      () => '',
    ]
    for (const apiKey of unusable) {
      const { fetch, headers } = endpoint()
      const sleeps: number[] = []
      const agent = defineAgent({
        name: 'assistant',
        model: httpProvider({
          baseURL,
          apiKey,
          fetch,
          sleep: async (ms) => void sleeps.push(ms),
        }).chat('m'),
        budget: { maxSteps: 2 },
      })
      const run = agent.run('Say hello.')
      const events: AgentEvent[] = await drain(run)
      const result = await run.result

      expect(headers).toHaveLength(0)
      expect(sleeps).toEqual([])
      expect(events.at(-1)).toMatchObject({
        type: 'run.error',
        error: { code: 'credentials_unavailable' },
      })
      expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    }

    // Streamed directly, the model call yields one error part, marked as never sent.
    const [part] = await drain(
      httpProvider({ baseURL, apiKey: () => '' })
        .chat('m')
        .stream(requestWith()),
    )
    expect(part).toMatchObject({ type: 'error', requestSent: false })
    const error = part?.type === 'error' ? part.error : undefined
    expect(error).toBeInstanceOf(ProviderError)
    expect(error).toMatchObject({ code: 'credentials_unavailable', status: 0, retryable: false })
    // `code` tells the two failures apart: 'provider_error' or 'credentials_unavailable'.
    const code: ProviderErrorCode | undefined =
      error instanceof ProviderError ? error.code : undefined
    expect(code).toBe('credentials_unavailable')
  })

  it('given a headers callback that fails or returns values that are not headers, when a model call runs, then the error message holds no header value and keeps the original error as cause', async () => {
    const failing: readonly (() => unknown)[] = [
      () => ({ 'x-tenant': 'secret-value\nwith a line break' }),
      () => ({ 'x-tenant': 42 }),
      async () => {
        throw new Error('secret-value is gone')
      },
      () => 'not headers',
    ]
    for (const headers of failing) {
      const sent = endpoint()
      // @ts-expect-error these callbacks return values that are not headers.
      const model = httpProvider({ baseURL, headers, fetch: sent.fetch }).chat('m')
      const [part] = await drain(model.stream(requestWith()))
      const error = part?.type === 'error' ? part.error : undefined
      expect(error).toBeInstanceOf(ProviderError)
      expect(error).toMatchObject({ code: 'credentials_unavailable' })
      expect(error instanceof Error && error.message).not.toContain('secret-value')
      expect(error instanceof Error && error.cause).toBeInstanceOf(Error)
      expect(sent.headers).toHaveLength(0)
    }
  })

  it('given a key that disappears between a 503 and its retry, when the model call runs, then it stops at once with credentials_unavailable, marked as sent because the first attempt was', async () => {
    let reads = 0
    const { fetch, headers } = endpoint(503, 200)
    const model = httpProvider({
      baseURL,
      apiKey: () => (++reads === 1 ? 'first' : ''),
      fetch,
      sleep: async () => {},
    }).chat('m')

    const parts: ModelStreamPart[] = await drain(model.stream(requestWith()))

    expect(headers).toHaveLength(1)
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({
      type: 'error',
      requestSent: true,
      error: { code: 'credentials_unavailable', retryable: false },
    })
  })

  it('given an apiKey still pending, when the request signal aborts, then the model call rejects with the reason at once and sends nothing', async () => {
    const controller = new AbortController()
    const reason = new Error('the user left')
    const { fetch, headers } = endpoint()
    const model = httpProvider({
      baseURL,
      apiKey: () => {
        setTimeout(() => controller.abort(reason), 0)
        return new Promise<string>(() => {}) // a token endpoint that never answers
      },
      fetch,
    }).chat('m')

    await expect(drain(model.stream(requestWith(controller.signal)))).rejects.toBe(reason)
    expect(headers).toHaveLength(0)
  })

  it('given credentials of the wrong type, when the provider or a model is built, then it throws LugosConfigError before any request', () => {
    // @ts-expect-error apiKey is a callback, never the key itself.
    expect(() => httpProvider({ baseURL, apiKey: 'the-key' })).toThrow(LugosConfigError)
    // @ts-expect-error headers are an object or a callback.
    expect(() => httpProvider({ baseURL, headers: 'x-api-key: k' })).toThrow(LugosConfigError)
    const provider = httpProvider({ baseURL })
    // @ts-expect-error a model's apiKey is a callback too.
    expect(() => provider.chat('m', { apiKey: 'k' })).toThrow(LugosConfigError)
    // @ts-expect-error a model's headers are an object or a callback.
    expect(() => provider.embedding('e', { headers: 1 })).toThrow(LugosConfigError)
  })
})
