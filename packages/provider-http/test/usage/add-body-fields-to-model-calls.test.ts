// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// User task: add fields of your own to the body of every model call, such as `metadata`,
// `safety_identifier`, `prompt_cache_key`, an `include` list or a Messages `output_config`. The
// `body` option, on the provider and per model, is an object or a callback resolved at every
// attempt; the model's fields win, shallowly. Fields the model sets itself are reserved and
// refused. Reference: the package README, "Body fields and caller identity".
import {
  LugosConfigError,
  type ModelPort,
  type ModelRequest,
  type ModelStreamPart,
} from '@lugos/core'
import {
  type BodyOption,
  type Fetch,
  httpProvider,
  type JsonObject,
  ProviderError,
} from '@lugos/provider-http'
import { describe, expect, it } from 'vitest'

const baseURL = 'https://inference.example.com/v1'
const sse = (events: readonly unknown[]) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })

/** An endpoint for the three wire formats that finishes every reply at once and keeps each body. */
function endpoint(statuses: readonly number[] = []) {
  const bodies: JsonObject[] = []
  const fetch: Fetch = async (input, init) => {
    const request = new Request(input, init)
    bodies.push(await request.json())
    if ((statuses[bodies.length - 1] ?? 200) !== 200) return new Response('busy', { status: 503 })
    if (request.url.endsWith('/responses')) {
      return sse([{ type: 'response.completed', response: { output: [] } }])
    }
    if (request.url.endsWith('/messages')) {
      return sse([
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ])
    }
    return sse([{ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }])
  }
  return { fetch, bodies }
}

const question: ModelRequest = {
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
}

async function drain(model: ModelPort, request = question): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(request)) parts.push(part)
  return parts
}

describe('add body fields to model calls', () => {
  it('given body fields on the provider and a body callback on the model, when chat, Open Responses and Messages model calls run, then each body holds both, the model’s fields win shallowly, and the callback is read at every attempt', async () => {
    const { fetch, bodies } = endpoint([503])
    let reads = 0
    const provider = httpProvider({
      baseURL,
      fetch,
      sleep: async () => {},
      body: { safety_identifier: 'application', metadata: { app: 'desk', team: 'support' } },
    })
    const perModel: BodyOption = () => {
      reads += 1
      return { safety_identifier: `hashed-user-${reads}`, metadata: { app: 'desk-v2' } }
    }

    await drain(provider.chat('m', { body: perModel })) // a 503, then a retry
    await drain(provider.responses('m', { body: perModel }))
    await drain(provider.messages('m', { maxTokens: 100, body: perModel }))

    expect(reads).toBe(4)
    expect(bodies.map((body) => [body.safety_identifier, body.metadata])).toEqual([
      ['hashed-user-1', { app: 'desk-v2' }],
      ['hashed-user-2', { app: 'desk-v2' }],
      ['hashed-user-3', { app: 'desk-v2' }],
      ['hashed-user-4', { app: 'desk-v2' }],
    ])
    expect(bodies[0]).toMatchObject({ model: 'm', stream: true })
  })

  it('given a body callback that throws, when a model call runs, then it fails with credentials_unavailable and sends nothing', async () => {
    const { fetch, bodies } = endpoint()
    const model = httpProvider({ baseURL, fetch }).chat('m', {
      body: () => {
        throw new Error('identity service down')
      },
    })

    const [part] = await drain(model)

    expect(part).toMatchObject({ type: 'error', requestSent: false })
    expect(part?.type === 'error' && part.error).toBeInstanceOf(ProviderError)
    expect(part).toMatchObject({ error: { code: 'credentials_unavailable', retryable: false } })
    expect(bodies).toHaveLength(0)
  })

  it('given a static body that sets a field the model sets itself, when the model is built, then it throws LugosConfigError naming the field; a callback returning one ends the model call with an error part naming the field, nothing sent', async () => {
    expect(() => httpProvider({ baseURL, body: { model: 'other' } }).chat('m')).toThrow(
      LugosConfigError,
    )
    expect(() => httpProvider({ baseURL, body: { model: 'other' } }).chat('m')).toThrow(/\bmodel\b/)
    expect(() => httpProvider({ baseURL }).responses('m', { body: { store: true } })).toThrow(
      LugosConfigError,
    )
    expect(() =>
      httpProvider({ baseURL }).messages('m', { maxTokens: 10, body: { top_k: 5 } }),
    ).toThrow(LugosConfigError)
    // @ts-expect-error a body is an object or a callback; it is checked when a model is built.
    expect(() => httpProvider({ baseURL, body: 'metadata=1' }).chat('m')).toThrow(LugosConfigError)

    const { fetch, bodies } = endpoint()
    const model = httpProvider({ baseURL, fetch }).chat('m', { body: () => ({ stream: false }) })
    const [part] = await drain(model)
    expect(part).toMatchObject({ type: 'error', requestSent: false })
    const error = part?.type === 'error' ? part.error : undefined
    expect(error).toBeInstanceOf(LugosConfigError)
    expect(error instanceof Error && error.message).toContain('stream')
    expect(bodies).toHaveLength(0)
  })

  it('given a field reserved by one wire format only, when the other format sends it, then it goes through', async () => {
    const { fetch, bodies } = endpoint()
    const provider = httpProvider({ baseURL, fetch })

    await drain(provider.chat('m', { body: { store: true } }))
    await drain(
      provider.responses('m', { body: { stream_options: { include_obfuscation: false } } }),
    )
    await drain(
      provider.messages('m', { maxTokens: 10, body: { metadata: { user_id: 'hashed-user' } } }),
    )

    expect(bodies[0]?.store).toBe(true)
    expect(bodies[1]?.stream_options).toEqual({ include_obfuscation: false })
    expect(bodies[2]?.metadata).toEqual({ user_id: 'hashed-user' })
  })

  it('given a Messages model with body output_config effort, when a model call asks for a JSON response, then the effort is kept and lugos adds the format; a body setting output_config.format is refused', async () => {
    const { fetch, bodies } = endpoint()
    const schema = { type: 'object' }
    const model = httpProvider({ baseURL, fetch }).messages('m', {
      maxTokens: 100,
      body: { output_config: { effort: 'high' } },
    })

    await drain(model, { ...question, responseFormat: { type: 'json', schema } })
    await drain(model)

    expect(bodies.map((body) => body.output_config)).toEqual([
      { effort: 'high', format: { type: 'json_schema', schema } },
      { effort: 'high' },
    ])
    expect(() =>
      httpProvider({ baseURL }).messages('m', {
        maxTokens: 100,
        body: { output_config: { format: { type: 'json_schema', schema } } },
      }),
    ).toThrow(LugosConfigError)
  })
})
