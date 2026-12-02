// SPDX-FileCopyrightText: 2026 Jonathan Mercier and the lugos contributors
// SPDX-License-Identifier: CECILL-C
// FR-EP1, FR-ID1, FR-ID2 and FR-PD3's chat and Open Responses halves (ADR 0012, sections 1, 3b
// and 4): the base URL's query kept, the caller's `body` fields, the reserved fields refused,
// and each format sending back only its own provider data. A recording fetch answers from a
// script and keeps each request.
import type { ModelPort, ModelRequest, ModelStreamPart } from '@lugos/core'
import { LugosConfigError } from '@lugos/core'
import { describe, expect, it } from 'vitest'
import { type HttpProviderConfig, httpProvider } from '../../src/index.ts'

const CHAT_STREAM = [
  'data: {"choices":[{"index":0,"delta":{"content":"Hi."},"finish_reason":null}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
].join('')
const RESPONSES_STREAM = [
  'data: {"type":"response.output_text.delta","output_index":0,"delta":"Hi."}\n\n',
  'data: {"type":"response.completed","response":{"output":[]}}\n\n',
].join('')

/** A fetch that answers every request with a stream of its format and keeps what was sent. */
function recording() {
  const sent: { readonly url: string; readonly body: Record<string, unknown> }[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    sent.push({ url: request.url, body: JSON.parse(await request.text()) })
    const body = request.url.includes('/responses') ? RESPONSES_STREAM : CHAT_STREAM
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  return { fetch, sent }
}

function provider(config: Partial<HttpProviderConfig> & Pick<HttpProviderConfig, 'fetch'>) {
  return httpProvider({
    baseURL: 'https://h.example.invalid/v1',
    apiKey: () => 'test-key',
    name: 'p',
    sleep: async () => {},
    ...config,
  })
}

const request = (overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello?' }] }],
  tools: [],
  toolChoice: 'auto',
  responseFormat: { type: 'text' },
  signal: new AbortController().signal,
  ...overrides,
})

async function collect(model: ModelPort, req = request()): Promise<ModelStreamPart[]> {
  const parts: ModelStreamPart[] = []
  for await (const part of model.stream(req)) parts.push(part)
  return parts
}

describe('FR-EP1 a base URL with a query', () => {
  it('FR-EP1: given a baseURL with an api-version query, when a chat model call is made, then the request URL is the path joined to the base path with the query kept; a baseURL with a fragment throws LugosConfigError', async () => {
    const { fetch, sent } = recording()
    const chat = provider({ baseURL: 'https://h.example.invalid/x?api-version=2024-10-21', fetch })
    await collect(chat.chat('m'))
    expect(sent.map((each) => each.url)).toEqual([
      'https://h.example.invalid/x/chat/completions?api-version=2024-10-21',
    ])
    expect(() => provider({ baseURL: 'https://h.example.invalid/x#part', fetch })).toThrow(
      LugosConfigError,
    )
    expect(() => provider({ baseURL: 'https://h.example.invalid/x/?v=1#', fetch })).toThrow(
      LugosConfigError,
    )
  })
})

describe('FR-ID1 the caller body', () => {
  it("FR-ID1: given body { safety_identifier: 'h1', metadata } on the provider and a body callback giving safety_identifier 'h2' on the model, when a chat and an Open Responses model call are made, then each body holds safety_identifier 'h2' and the metadata beside the fields the model sets", async () => {
    const { fetch, sent } = recording()
    const shared = provider({ fetch, body: { safety_identifier: 'h1', metadata: { tenant: 't' } } })
    const own = { body: () => ({ safety_identifier: 'h2' }) }
    await collect(shared.chat('m', own))
    await collect(shared.responses('m', own))
    expect(sent).toHaveLength(2)
    for (const { body } of sent) {
      expect(body).toMatchObject({
        model: 'm',
        stream: true,
        safety_identifier: 'h2',
        metadata: { tenant: 't' },
      })
    }
    expect(sent[0]?.body).toHaveProperty('messages')
    expect(sent[1]?.body).toMatchObject({ store: false })
    expect(sent[1]?.body).toHaveProperty('input')
  })

  it('resolves a body callback at every attempt, and one that throws gives credentials_unavailable with nothing sent', async () => {
    const answers = [503, 200]
    const bodies: unknown[] = []
    let calls = 0
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const sent = new Request(input, init)
      bodies.push(JSON.parse(await sent.text()).attempt)
      const status = answers.shift() ?? 200
      return status === 200
        ? new Response(CHAT_STREAM, { headers: { 'content-type': 'text/event-stream' } })
        : new Response('{}', { status })
    }
    const counting = provider({ fetch, body: () => ({ attempt: ++calls }) })
    const parts = await collect(counting.chat('m'))
    expect(parts.at(-1)).toMatchObject({ type: 'finish' })
    expect(bodies).toEqual([1, 2])

    const { fetch: unused, sent } = recording()
    const failing = provider({
      fetch: unused,
      body: () => {
        throw new Error('no body')
      },
    })
    const [part] = await collect(failing.chat('m'))
    expect(sent).toHaveLength(0)
    expect(part).toMatchObject({
      type: 'error',
      requestSent: false,
      error: { code: 'credentials_unavailable' },
    })
    expect(part?.type === 'error' && (part.error as Error).message).toContain(
      'apiKey, headers or body failed',
    )
  })
})

describe('FR-ID2 reserved fields', () => {
  it("FR-ID2: given a provider with a static body { model: 'other' }, and a model whose body callback returns { stream: false }, when the first is built and the other makes a model call, then the first throws LugosConfigError naming model; the call ends with one error part carrying a LugosConfigError naming stream, requestSent false, and nothing is sent", async () => {
    const { fetch, sent } = recording()
    const wrong = provider({ fetch, body: { model: 'other' } })
    expect(() => wrong.chat('m')).toThrow(LugosConfigError)
    expect(() => wrong.chat('m')).toThrow(/\bmodel\b/)
    expect(() => wrong.responses('m')).toThrow(/\bmodel\b/)
    expect(() => provider({ fetch }).responses('m', { body: { store: true } })).toThrow(/\bstore\b/)

    for (const model of [
      provider({ fetch }).chat('m', { body: () => ({ stream: false }) }),
      provider({ fetch }).responses('m', { body: () => ({ stream: false }) }),
    ]) {
      const parts = await collect(model)
      expect(parts).toHaveLength(1)
      const [part] = parts
      expect(part).toMatchObject({ type: 'error', requestSent: false })
      const error = part?.type === 'error' ? (part.error as Error) : undefined
      expect(error).toBeInstanceOf(LugosConfigError)
      expect(error?.message).toMatch(/\bstream\b/)
    }
    expect(sent).toHaveLength(0)
  })

  it('a field reserved by one format only is free in the other: stream_options in Open Responses, store in chat', async () => {
    const { fetch, sent } = recording()
    await collect(provider({ fetch }).responses('m', { body: { stream_options: { a: 1 } } }))
    await collect(provider({ fetch }).chat('m', { body: { store: true } }))
    expect(sent[0]?.body).toMatchObject({ stream_options: { a: 1 } })
    expect(sent[1]?.body).toMatchObject({ store: true })
  })

  it('refuses a body that is neither an object nor a function', () => {
    const { fetch } = recording()
    // @ts-expect-error body must be an object or a function.
    expect(() => provider({ fetch, body: 'x' }).chat('m')).toThrow(LugosConfigError)
  })
})

describe('FR-PD3 provider data goes back only to its own format (chat and Open Responses)', () => {
  const reasoning = {
    item: { type: 'reasoning', summary: [], encrypted_content: 'enc-1' },
    text: false,
    calls: 0,
  }
  const history = request({
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Weather?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'provider-data', source: 'open-responses/p', data: reasoning },
          { type: 'provider-data', source: 'messages/p', data: { block: 'thinking' } },
          { type: 'provider-data', source: 'other/p', data: { secret: 'x' } },
          // Well-formed reasoning items from another endpoint and another format: only their
          // source keeps them out.
          {
            type: 'provider-data',
            source: 'open-responses/q',
            data: { ...reasoning, item: { ...reasoning.item, encrypted_content: 'enc-q' } },
          },
          {
            type: 'provider-data',
            source: 'other/p',
            data: { ...reasoning, item: { ...reasoning.item, encrypted_content: 'enc-other' } },
          },
          { type: 'text', text: 'Checking.' },
          { type: 'tool-call', callId: 'c1', name: 'get_weather', input: '{"city":"Paris"}' },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            callId: 'c1',
            name: 'get_weather',
            kind: 'value',
            output: 'sunny',
          },
        ],
      },
    ],
  })

  it('FR-PD3: given an assistant message with provider data from open-responses/p, messages/p and other/p, then text and a tool call, when the chat and Open Responses models of provider p build their body, then the Open Responses body holds only the open-responses/p item, not the well-formed ones of open-responses/q and other/p, and the chat body none; the text and the tool call are in both', async () => {
    const { fetch, sent } = recording()
    const p = provider({ fetch })
    await collect(p.chat('m'), history)
    await collect(p.responses('m'), history)
    const [chat, responses] = sent.map((each) => JSON.stringify(each.body))
    expect(chat).not.toContain('enc-1')
    expect(chat).not.toContain('thinking')
    expect(chat).not.toContain('secret')
    expect(chat).toContain('Checking.')
    expect(chat).toContain('get_weather')
    expect(responses).not.toContain('thinking')
    expect(responses).not.toContain('secret')
    expect(sent[1]?.body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Weather?' }] },
      { type: 'reasoning', summary: [], encrypted_content: 'enc-1' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Checking.' }] },
      { type: 'function_call', call_id: 'c1', name: 'get_weather', arguments: '{"city":"Paris"}' },
      { type: 'function_call_output', call_id: 'c1', output: 'sunny' },
    ])
  })

  it("a provider named otherwise does not send p's provider data back", async () => {
    const { fetch, sent } = recording()
    await collect(provider({ fetch, name: 'q' }).responses('m'), history)
    expect(JSON.stringify(sent[0]?.body)).not.toContain('enc-1')
  })
})
